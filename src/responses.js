import { codexHeaders, checkStatus } from './chatgpt.js';

export const CODEX_MODELS = {
  'gpt-6.2-sol': 'GPT-6.2 Sol',
  'gpt-6.2-astra': 'GPT-6.2 Astra',
  'gpt-6.1-terra': 'GPT-6.1 Terra',
  'gpt-6.1-sol': 'GPT-6.1 Sol',
  'gpt-6-astra': 'GPT-6 Astra',
  'gpt-6-sol': 'GPT-6 Sol',
  'gpt-6-luna': 'GPT-6 Luna',
  'gpt-5.6-sol': 'GPT-5.6 Sol',
  'gpt-5.6-terra': 'GPT-5.6 Terra',
  'gpt-5.6-luna': 'GPT-5.6 Luna',
};

export function isCodexModel(model) {
  return typeof model === 'string' && Object.hasOwn(CODEX_MODELS, model);
}

function outputText(response) {
  if (!Array.isArray(response?.output)) return '';
  const parts = [];
  for (const item of response.output) if (item?.type === 'message' && Array.isArray(item.content)) for (const part of item.content) {
    if (!['output_text', 'refusal'].includes(part?.type)) continue;
    const text = part.type === 'output_text' ? part.text : part.refusal;
    if (typeof text !== 'string') throw new Error('Nội dung trả lời Codex không hợp lệ.');
    parts.push(text);
  }
  return parts.join('\n');
}
function responseFailure(code) {
  const suffix = typeof code === 'string' && /^[a-z0-9_.-]{1,80}$/i.test(code) ? ` (${code})` : '';
  return new Error('Codex không hoàn tất câu trả lời' + suffix + '. Yêu cầu không được tự gửi lại.');
}
export async function askGPT6(token, payload, signal, update, request = fetch, accountId) {
  if (!isCodexModel(payload.model)) throw new Error('Model Codex không được hỗ trợ.');
  signal.throwIfAborted();
  const response = await request('https://chatgpt.com/backend-api/codex/responses', {
    method: 'POST', headers: { ...codexHeaders(token, accountId), Accept: 'text/event-stream' }, body: JSON.stringify(payload),
    signal: AbortSignal.any([signal, AbortSignal.timeout(300000)]), redirect: 'error',
  });
  if (!response.ok) {
    let bytes = 0, body = '';
    for await (const chunk of response.body ?? []) { bytes += chunk.length; if (bytes > 65536) break; body += Buffer.from(chunk).toString('utf8'); }
    if (response.status === 401) throw new Error('Codex Responses từ chối xác thực (HTTP 401). Nhập phiên OAuth mới trong Tài khoản → Codex.');
    let code;
    try { const value = JSON.parse(body); code = value.error?.code ?? value.detail?.code ?? value.code; } catch {}
    if (code === 'model_not_found') throw new Error(`Codex không tìm thấy hoặc không cho tài khoản này dùng model ${payload.model} (HTTP ${response.status}, model_not_found).`);
    checkStatus(response.status, 'Codex', body);
  }
  let text = '', completed = null, buffer = '', size = 0;
  const decoder = new TextDecoder();
  function event(value) {
    if (['error', 'response.failed', 'response.incomplete'].includes(value.type)) throw responseFailure(value.error?.code ?? value.response?.error?.code);
    if (value.type === 'response.output_text.delta' || value.type === 'response.refusal.delta') {
      if (typeof value.delta !== 'string') throw new Error('Đoạn trả lời Codex không hợp lệ.');
      text += value.delta;
      if (text.length > 200000) throw new Error('Phản hồi Codex vượt 200.000 ký tự.');
      update(text);
    }
    if (value.type === 'response.completed') {
      completed = value.response;
      text = outputText(completed) || text;
      if (text.length > 200000) throw new Error('Phản hồi Codex vượt 200.000 ký tự.');
      update(text);
    }
  }
  function consume(block) {
    const data = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    if (!data || data === '[DONE]') return;
    let value; try { value = JSON.parse(data); } catch { throw new Error('Luồng trả lời Codex sai định dạng.'); }
    event(value);
  }
  const isJSON = response.headers.get('content-type')?.includes('application/json');
  for await (const chunk of response.body ?? []) {
    signal.throwIfAborted(); size += chunk.length;
    if (size > 8 * 1024 * 1024) throw new Error('Phản hồi Codex vượt giới hạn dung lượng.');
    buffer += decoder.decode(chunk, { stream: true });
    if (!isJSON) {
      for (;;) {
        const boundary = /\r?\n\r?\n/.exec(buffer); if (!boundary) break;
        consume(buffer.slice(0, boundary.index)); buffer = buffer.slice(boundary.index + boundary[0].length);
      }
    }
  }
  buffer += decoder.decode();
  if (isJSON) {
    let value; try { value = JSON.parse(buffer); } catch { throw new Error('Codex trả JSON không hợp lệ.'); }
    if (value.error || (value.status && value.status !== 'completed')) throw responseFailure(value.error?.code);
    event({ type: 'response.completed', response: value });
  } else if (buffer.trim()) consume(buffer);
  if (!completed || !text.trim()) throw new Error('Chưa nhận được câu trả lời hoàn tất từ Codex. Yêu cầu không được tự gửi lại.');
  return { text, model: completed.model ?? payload.model, responseId: completed.id };
}
