import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export function decodeClaims(token) {
  try {
    const value = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

export function parseSession(input, now = Date.now()) {
  if (typeof input !== 'string' || !input.trim() || input.length > 100_000) {
    throw new Error('Hãy nhập Session JSON hoặc access token, tối đa 100 KB.');
  }
  let token = input.trim(), email;
  if (token === 'null' || token === 'undefined' || token.startsWith('[')) {
    throw new Error('Trang phiên chưa có tài khoản đăng nhập hợp lệ.');
  }
  if (token.startsWith('{')) {
    let session;
    try { session = JSON.parse(token); } catch { throw new Error('Session JSON không hợp lệ.'); }
    token = session?.accessToken ?? session?.access_token;
    email = typeof session?.user?.email === 'string' ? session.user.email : undefined;
  }
  if (typeof token !== 'string') throw new Error('Session thiếu accessToken.');
  token = token.replace(/^Bearer\s+/i, '').trim();
  if (!token || /\s/.test(token)) throw new Error('Access token không hợp lệ.');
  if (token.startsWith('sk-')) throw new Error('Cần phiên ChatGPT, không phải OpenAI API key.');
  let expiresAt;
  const claims = decodeClaims(token);
  if (typeof claims.exp === 'number' && Number.isFinite(claims.exp)) expiresAt = claims.exp * 1000;
  if (expiresAt !== undefined && expiresAt <= now) {
    throw new Error('Phiên đã hết hạn. Hãy lấy Session JSON mới từ ChatGPT.');
  }
  return { token, email, expiresAt };
}

function dpapi(input, decrypt) {
  if (process.platform !== 'win32') throw new Error('Bản này dùng Windows DPAPI để bảo vệ phiên.');
  const operation = decrypt ? 'Unprotect' : 'Protect';
  const script = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; ` +
    `$b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); ` +
    `$r=[Security.Cryptography.ProtectedData]::${operation}($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); ` +
    `[Console]::Out.Write([Convert]::ToBase64String($r))`;
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', value => { output += value; });
    child.stderr.resume();
    const timer = setTimeout(() => child.kill(), 15_000);
    child.once('error', () => { clearTimeout(timer); reject(new Error('Không mở được Windows DPAPI.')); });
    child.once('close', code => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error('Không mã hóa/giải mã được phiên bằng tài khoản Windows này.'));
      resolve(Buffer.from(output.trim(), 'base64'));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input.toString('base64'));
  });
}

export class SessionStore {
  constructor(directory, filename = 'session.dpapi') { this.file = path.join(directory, filename); }
  async read() {
    let data;
    try { data = await readFile(this.file); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    return JSON.parse((await dpapi(data, true)).toString('utf8'));
  }
  async save(session) {
    const encrypted = await dpapi(Buffer.from(JSON.stringify(session)), false);
    await mkdir(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, encrypted, { flag: 'wx', mode: 0o600 });
      await rename(temporary, this.file);
    } finally { await rm(temporary, { force: true }); }
  }
  async remove() { await rm(this.file, { force: true }); }
}

export function parseCodexSession(input, now = Date.now()) {
  if (typeof input !== 'string' || input.length > 100000) throw new Error('Tệp phiên Codex tối đa 100 KB.');
  let value;
  try { value = JSON.parse(input); } catch { throw new Error('Hãy chọn tệp auth.json của Codex hoặc dán JSON của tệp đó.'); }
  const tokens = value?.tokens ?? value;
  if (typeof tokens?.access_token !== 'string') throw new Error('Thiếu access_token của Codex. Session JSON trên web và API key không phải phiên Codex OAuth.');
  const session = parseSession(JSON.stringify({ access_token: tokens.access_token }), now);
  const claims = decodeClaims(session.token);
  const accountId = tokens.account_id ?? claims['https://api.openai.com/auth']?.chatgpt_account_id;
  if (typeof accountId !== 'string' || !/^[a-z0-9_-]{1,160}$/i.test(accountId)) throw new Error('Phiên Codex thiếu account_id hợp lệ.');
  const email = claims.email ?? claims['https://api.openai.com/profile']?.email;
  // Copy only the access token: refreshing a copied refresh token can invalidate the CLI's login.
  return { ...session, accountId, ...(typeof email === 'string' ? { email } : {}), name: 'Codex OAuth' };
}

export function publicSession(session) {
  if (!session) return { connected: false };
  return {
    connected: true, name: session.name, email: session.email, plan: session.plan,
    expiresAt: session.expiresAt, verifiedAt: session.verifiedAt,
    expired: session.expiresAt !== undefined && session.expiresAt <= Date.now(),
  };
}
