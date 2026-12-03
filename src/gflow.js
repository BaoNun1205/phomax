import { spawn } from 'node:child_process';
import { lstat, realpath, symlink, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FlowBrowser } from './flow-browser.js';

const appRoot = fileURLToPath(new URL('../', import.meta.url));
const toolsRoot = path.resolve(appRoot, '../tools');
const python = path.join(toolsRoot, 'gflow-runtime-0.110.0', 'Scripts', 'python.exe');
const worker = path.join(appRoot, 'scripts', 'gflow-worker.py');
function creditSnapshot(result) {
  return { loggedIn: result.authenticated === true, email: result.email, credits: result.credits, creditRefreshEpoch: result.refresh_epoch_seconds };
}

function failure(result, exitCode, login) {
  const source = result?.error ?? {};
  const loginErrors = { 8: 'AuthMissingError', 12: 'AuthLoginTimeoutError', 14: 'AuthBrowserRejectedError' };
  const kind = typeof source.class === 'string' && /^[a-z0-9_]{1,100}$/i.test(source.class) ? source.class : (login && loginErrors[exitCode]) || 'GFlowError';
  const message = /Auth|SignedOut|Session/.test(kind) ? 'Phiên Flow chưa hợp lệ hoặc đã hết hạn. Hãy đăng nhập lại tài khoản đã chọn.'
    : /Credit|Quota/.test(kind) ? 'Tài khoản đã chọn không đủ credit hoặc đã chạm hạn mức của Flow.'
    : /ProfileLocked/.test(kind) ? 'Hồ sơ Google đang được dùng. Hãy đóng cửa sổ Flow của tài khoản đó rồi thử lại.'
    : kind === 'ProfileEngineDowngradeError' ? 'Bản trình duyệt dùng để kiểm tra cũ hơn hồ sơ. Hãy cập nhật Google Chrome tại vị trí cài đặt mặc định rồi thử lại.'
    : /Waf|Captcha|AccountChooser|Identity/.test(kind) ? 'Flow yêu cầu xác minh tài khoản hoặc trình duyệt. Hãy mở đăng nhập để kiểm tra.'
    : kind === 'VideoPreparationTimeoutError' ? 'Tài khoản này hết thời gian chuẩn bị video trước khi gửi yêu cầu tạo.'
    : kind === 'UiSelectorDriftError' ? 'Flow chưa hiển thị đúng các nút điều khiển cần thiết cho thao tác tạo video hoặc ảnh.'
    : kind === 'FlowAppError' ? 'Google Flow gặp lỗi khi tải giao diện tác vụ.'
    : kind === 'MediaDownloadError' ? 'Phomax chưa tải được clip từ Flow. Hãy lấy clip trong dự án Flow rồi dùng nút Tải video lên.'
    : /Timeout/.test(kind) ? 'Chưa nhận được kết quả hoàn tất từ Flow. Yêu cầu có thể vẫn đang xử lý; ứng dụng không tự gửi lại.'
    : 'Flow chưa hoàn tất tác vụ. Kiểm tra model, chế độ và phiên tài khoản đã chọn.';
  const error = new Error(`${message} (${kind}, mã ${exitCode})`);
  error.kind = kind; error.exitCode = exitCode;
  error.charged = ['no', 'yes', 'maybe'].includes(source.charged ?? result?.charged) ? source.charged ?? result.charged : 'maybe';
  const operation = source.operation_id ?? result?.operation_id ?? result?.media_id;
  if (typeof operation === 'string' && /^[a-z0-9_/-]{1,160}$/i.test(operation)) error.operationId = operation;
  error.hasOutput = !!(result?.images?.length || result?.local_path || result?.succeeded === true);
  return error;
}
export function flowFailureAction(error) {
  if (error.charged !== 'no' || error.operationId || error.hasOutput) return null;
  if (error.kind === 'FlowAppError') return 'disable';
  if (['InsufficientCreditsError', 'RateLimitError'].includes(error.kind)) return 'cooldown';
  if (['AuthExpiredError', 'AuthMissingError'].includes(error.kind)) return 'signed_out';
  if (['VideoPreparationTimeoutError', 'UiSelectorDriftError', 'WafRejectionError'].includes(error.kind)) return 'skip';
  return null;
}
export function runGflow(args, { directory = appRoot, signal, json = true, timeout = 900000, update = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const child = spawn(python, [worker], { cwd: appRoot, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: {
      ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8',
      GFLOW_CLI_HOME: path.join(directory, '.data', 'flow'), GFLOW_CLI_OUTPUT_DIR: path.join(directory, 'output', 'flow'),
      GFLOW_CLI_TELEMETRY: '0', GFLOW_CLI_UPDATE_CHECK: '0', GFLOW_CLI_WIRE_READS: '0', GFLOW_CLI_DEBUG_TRACEBACK: '0',
      PLAYWRIGHT_BROWSERS_PATH: path.join(toolsRoot, 'playwright-browsers'),
    } });
    let stdout = '', stderr = '', overflow = false, stopping = false, forceTimer;
    function stop() {
      if (stopping) return; stopping = true; child.stdin.write('cancel\n', () => {});
      forceTimer = setTimeout(() => {
        if (child.exitCode !== null || !child.pid) return;
        if (process.platform === 'win32') spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
        else child.kill('SIGKILL');
      }, 20000); forceTimer.unref();
    }
    const timer = setTimeout(stop, timeout); timer.unref(); signal?.addEventListener('abort', stop, { once: true });
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8').on('data', chunk => { if (stdout.length + chunk.length > 8 * 1024 * 1024) { overflow = true; stop(); } else stdout += chunk; });
    function stderrLine(line) {
      if (line.startsWith('STUDIO_FLOW_PROGRESS ')) {
        let event;
        try { event = JSON.parse(line.slice('STUDIO_FLOW_PROGRESS '.length)); } catch { return; }
        if (event?.percent === null || typeof event?.percent === 'number' && Number.isFinite(event.percent) && event.percent >= 0 && event.percent <= 100) update({ percent: event.percent });
        return;
      }
      const lower = line.toLowerCase();
      if (lower.includes('download')) update('Đang tải kết quả từ Flow…');
      else if (lower.includes('poll') || lower.includes('running')) update('Đang chờ Flow xử lý…');
      else if (lower.includes('submit')) update('Đang gửi yêu cầu tới Flow…');
      else if (lower.includes('upload') || lower.includes('attach')) update('Đang đưa ảnh tham chiếu lên Flow…');
    }
    child.stderr.setEncoding('utf8').on('data', chunk => {
      stderr += chunk;
      let end;
      while ((end = stderr.indexOf('\n')) !== -1) { stderrLine(stderr.slice(0, end)); stderr = stderr.slice(end + 1); }
      if (stderr.length > 65536) stderr = '';
    });
    function cleanup() { clearTimeout(timer); clearTimeout(forceTimer); signal?.removeEventListener('abort', stop); }
    child.once('error', () => { cleanup(); reject(new Error('Không khởi chạy được gflow-cli. Hãy kiểm tra runtime trong thư mục tools.')); });
    child.once('close', code => {
      cleanup();
      if (stderr) stderrLine(stderr);
      if (signal?.aborted) return reject(signal.reason);
      if (stopping || overflow) return reject(new Error('Đã dừng chờ Flow trên máy. Tác vụ đã gửi có thể vẫn xử lý; ứng dụng không tự gửi lại.'));
      let result;
      if (json) { try { result = JSON.parse(stdout.trim()); } catch {} }
      if (code !== 0 || json && (!result || result.status === 'fail')) return reject(failure(result, code, args[0] === 'auth' && args[1] === 'login'));
      resolve(json ? result : { completed: true });
    });
    child.stdin.write(JSON.stringify({ args }) + '\n');
  });
}

export class GFlow {
  constructor(accounts, directory, request = runGflow) {
    this.accounts = accounts; this.directory = directory; this.request = request;
    this.legacyBrowser = new FlowBrowser(accounts); this.running = new Map(); this.states = new Map(); this.catalogPromise = null;
  }
  async catalog() {
    this.catalogPromise ??= this.request(['models', 'list', '--json'], { directory: this.directory, timeout: 30000 }).catch(error => { this.catalogPromise = null; throw error; });
    return this.catalogPromise;
  }
  isOpen(id) { return this.running.has(id) || this.legacyBrowser.isOpen(id); }
  state(id) { return this.states.get(id) ?? null; }
  async prepare(id) {
    await this.accounts.get(id);
    const target = await this.accounts.profile(id), alias = path.join(this.accounts.root, 'profile_' + id);
    await this.legacyBrowser.close(id);
    try {
      const info = await lstat(alias);
      if (!info.isSymbolicLink() || await realpath(alias) !== await realpath(target)) throw new Error('Hồ sơ gflow-cli không trỏ đúng tài khoản; dữ liệu được giữ nguyên.');
    } catch (error) { if (error.code !== 'ENOENT') throw error; await symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir'); }
    // Studio creates these profiles with system Chrome. gflow otherwise falls back to bundled Chromium
    // when its login verification did not leave a browser marker.
    await writeFile(path.join(target, '.gflow_browser_strategy'), 'chrome', { flag: 'wx' }).catch(error => { if (error.code !== 'EEXIST') throw error; });
    return alias;
  }
  async removeAlias(id) {
    const alias = path.join(this.accounts.root, 'profile_' + id);
    try { const info = await lstat(alias); if (!info.isSymbolicLink()) throw new Error('Liên kết hồ sơ Flow không hợp lệ.'); await unlink(alias); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  async open(id) {
    if (this.running.has(id)) throw new Error('Tài khoản này đang có tác vụ Flow.');
    await this.prepare(id); const controller = new AbortController();
    const entry = { controller, done: null }; this.running.set(id, entry); this.states.set(id, { state: 'logging_in', message: 'Đăng nhập Google trong cửa sổ Chrome vừa mở.' });
    entry.done = this.request(['auth', 'login', '--profile', id, '--browser', 'chrome'], { directory: this.directory, signal: controller.signal, json: false, timeout: 86400000 }).then(async () => {
      controller.signal.throwIfAborted();
      let result;
      try { result = await this.request(['credits', 'user', '--profile', id, '--json'], { directory: this.directory, signal: controller.signal, timeout: 180000 }); }
      catch { controller.signal.throwIfAborted(); result = { authenticated: true, credits: null }; }
      await this.accounts.checked(id, creditSnapshot(result));
      this.states.set(id, { state: 'idle', message: 'Đã lưu phiên Google Flow.' });
    }).catch(async error => {
      if (controller.signal.aborted) {
        try {
          const result = await this.request(['credits', 'user', '--profile', id, '--json'], { directory: this.directory, timeout: 60000 });
          if (result?.authenticated) {
            await this.accounts.checked(id, creditSnapshot(result));
            this.states.set(id, { state: 'idle', message: 'Đã lưu phiên Google Flow.' });
            return;
          }
        } catch {}
      }
      this.states.set(id, { state: 'error', message: controller.signal.aborted ? 'Đã đóng cửa sổ Flow; phiên đã lưu vẫn được giữ lại.' : error.message });
    }).finally(() => this.running.delete(id));
    return { started: true };
  }
  async check(id) {
    if (this.legacyBrowser.isOpen(id)) {
      const result = await this.legacyBrowser.check(id);
      await this.accounts.checked(id, result);
      return result;
    }
    if (this.running.has(id)) throw new Error('Tài khoản này đang có tác vụ Flow.');
    await this.prepare(id); const controller = new AbortController(), entry = { controller, done: null }; this.running.set(id, entry);
    entry.done = this.request(['credits', 'user', '--profile', id, '--json'], { directory: this.directory, signal: controller.signal, timeout: 180000 });
    try { return creditSnapshot(await entry.done); }
    catch (error) { if (/AuthExpired|SignedOut/.test(error.kind ?? '')) await this.accounts.checked(id, { loggedIn: false, credits: null }); throw error; }
    finally { this.running.delete(id); }
  }
  async generate(id, args, signal, update) {
    if (this.running.has(id)) throw new Error('Tài khoản này đang có tác vụ Flow.');
    await this.prepare(id); const entry = { controller: null, done: null }; this.running.set(id, entry);
    entry.done = this.request(args, { directory: this.directory, signal, update, timeout: 1200000 });
    try { return await entry.done; } finally { this.running.delete(id); }
  }
  async close(id) { const entry = this.running.get(id); entry?.controller?.abort(); await entry?.done?.catch(() => {}); await this.legacyBrowser.close(id); }
  async closeAll() { await Promise.allSettled([...new Set([...this.running.keys(), ...this.legacyBrowser.sessions.keys()])].map(id => this.close(id))); }
}
