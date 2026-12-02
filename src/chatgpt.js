import { randomUUID } from 'node:crypto';
import { decodeClaims } from './session.js';
import { buildPayload, imageExtension, validateDownloadUrl } from './protocol.js';

const origin = 'https://chatgpt.com';
// Protocol identifiers observed in ilab-conjure's Codex Images client.
const userAgent = 'codex-tui/0.118.0 (Mac OS 26.3.1; arm64) Codex Desktop';

export function checkStatus(status, operation, responseText = '') {
  if (status >= 200 && status < 300) return;
  let code;
  try {
    const data = JSON.parse(responseText);
    const candidate = data?.detail?.code ?? data?.error?.code ?? data?.error?.type ?? data?.code;
    if (typeof candidate === 'string' && /^[a-z][a-z0-9_.-]{0,79}$/i.test(candidate)) code = candidate;
  } catch {}
  const message = status === 401 ? 'Phiên ChatGPT hết hạn hoặc không hợp lệ. Hãy nhập Session JSON mới.'
    : status === 429 ? 'ChatGPT đang giới hạn lượt hoặc tần suất. Hãy thử lại sau.'
    : status === 403 ? 'ChatGPT từ chối quyền truy cập của phiên này.'
    : `ChatGPT trả HTTP ${status}.`;
  const error = new Error(`${operation}: ${message}${code ? ` (HTTP ${status}, ${code})` : ` (HTTP ${status})`}`);
  error.status = status;
  error.upstreamCode = code;
  throw error;
}

async function readLimited(response, maximum) {
  if (Number(response.headers.get('content-length')) > maximum) {
    await response.body?.cancel();
    throw new Error('Phản hồi ChatGPT vượt giới hạn dung lượng.');
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body ?? []) {
    length += chunk.length;
    if (length > maximum) throw new Error('Phản hồi ChatGPT vượt giới hạn dung lượng.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function codexHeaders(token, explicitAccountId) {
  const claims = decodeClaims(token), accountId = explicitAccountId ?? claims['https://api.openai.com/auth']?.chatgpt_account_id;
  return {
    Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json',
    Originator: 'codex-tui', 'User-Agent': userAgent,
    Session_id: randomUUID(), 'X-Client-Request-Id': randomUUID(),
    ...(typeof accountId === 'string' && accountId ? { 'Chatgpt-Account-Id': accountId } : {}),
  };
}

export async function withChatGPT(token, signal, run, request = fetch) {
  signal.throwIfAborted();
  const claims = decodeClaims(token), auth = claims['https://api.openai.com/auth'];
  const email = claims.email ?? claims['https://api.openai.com/profile']?.email;
  const identity = {
    ...(typeof email === 'string' ? { email } : {}),
    ...(typeof auth?.chatgpt_plan_type === 'string' ? { plan: auth.chatgpt_plan_type } : {}),
  };
  const headers = codexHeaders(token);
  return run({
    identity,
    async request(pathname, options = {}) {
      signal.throwIfAborted();
      const url = new URL(pathname, origin);
      if (url.origin !== origin || !url.pathname.startsWith('/backend-api/codex/')) throw new Error('Đường dẫn Codex không hợp lệ.');
      const response = await request(url.href, {
        method: options.method ?? 'GET', headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(900_000)]), redirect: 'error',
      });
      const bytes = await readLimited(response, response.ok ? 45 * 1024 * 1024 : 64 * 1024);
      checkStatus(response.status, options.operation ?? 'Gọi ChatGPT', bytes.toString('utf8'));
      try { return JSON.parse(bytes.toString('utf8')); }
      catch { throw new Error('ChatGPT trả dữ liệu không phải JSON.'); }
    },
    download: value => downloadImage(value, token, signal, request, headers['Chatgpt-Account-Id']),
  });
}

export async function downloadImage(value, token, signal, request = fetch, accountId) {
  let url = validateDownloadUrl(value);
  for (let redirects = 0; redirects <= 5; redirects++) {
    signal.throwIfAborted();
    const headers = { 'User-Agent': userAgent, Accept: 'image/*,*/*' };
    // Recompute credentials after each redirect; CDN requests never receive the session token.
    if (url.hostname === 'chatgpt.com' && /^\/backend-(api|anon)\//.test(url.pathname)) {
      headers.Authorization = `Bearer ${token}`;
      if (accountId) headers['Chatgpt-Account-Id'] = accountId;
    }
    const response = await request(url.href, { headers, redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]) });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new Error('Địa chỉ tải ảnh chuyển hướng không hợp lệ.');
      url = validateDownloadUrl(new URL(location, url).href);
      continue;
    }
    checkStatus(response.status, 'Tải ảnh');
    return readLimited(response, 30 * 1024 * 1024);
  }
  throw new Error('Địa chỉ tải ảnh chuyển hướng quá nhiều lần.');
}

export async function verifySession(transport) {
  const data = await transport.request('/backend-api/codex/models?client_version=0.118.0', { operation: 'Kiểm tra phiên' });
  if (!Array.isArray(data?.models)) throw new Error('ChatGPT không trả danh sách model hợp lệ.');
  return transport.identity;
}

export async function generateImage(transport, input, signal, update) {
  signal.throwIfAborted();
  update('ChatGPT đang tạo ảnh');
  // Do not retry a generation POST: a disconnected request may still consume an image allowance.
  const response = await transport.request('/backend-api/codex/images/' + (input.references?.length ? 'edits' : 'generations'), {
    method: 'POST', body: buildPayload(input), operation: `Tạo ảnh với ${input.model}`,
  });
  signal.throwIfAborted();
  const item = response?.data?.[0];
  if (!item) throw new Error('ChatGPT chưa trả ảnh. Yêu cầu không được tự gửi lại.');
  update('Đang lưu ảnh về máy');
  let bytes;
  if (typeof item.b64_json === 'string') {
    if (!item.b64_json || item.b64_json.length > 40 * 1024 * 1024 || !/^[a-z0-9+/]+={0,2}$/i.test(item.b64_json)) {
      throw new Error('Ảnh ChatGPT sai định dạng hoặc vượt giới hạn 30 MB.');
    }
    bytes = Buffer.from(item.b64_json, 'base64');
  } else if (typeof item.url === 'string') bytes = await transport.download(validateDownloadUrl(item.url).href);
  else throw new Error('ChatGPT không trả dữ liệu ảnh hợp lệ.');
  if (bytes.length > 30 * 1024 * 1024) throw new Error('Ảnh vượt giới hạn 30 MB.');
  imageExtension(bytes);
  signal.throwIfAborted();
  return { bytes };
}
