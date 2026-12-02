import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const credit = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const CREDIT_RESET_WAIT = 'Chờ Flow làm mới credit';
const LEGACY_COOLDOWN_REASONS = new Set(['Không đủ credit', 'Chạm hạn mức Flow']);
export function parseFlowCredits(value) {
  const data = value?.data ?? value;
  if (!data || typeof data !== 'object') return null;
  const total = credit(data.credits), topUp = credit(data.topUpCredits), subscription = credit(data.subscriptionCredits);
  return total ?? (topUp !== null || subscription !== null ? (topUp ?? 0) + (subscription ?? 0) : null);
}
export function parseFlowCreditText(value) {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^(\d[\d.,\s]*)\s*(?:(?:google\s+flow|ai)\s+)?(?:credits?|tín dụng)\b/i);
  if (!match) return null;
  const text = match[1].trim().replace(/\s/g, ''), comma = text.lastIndexOf(','), dot = text.lastIndexOf('.');
  const decimal = comma >= 0 && dot >= 0 ? (comma > dot ? ',' : '.') : /[,.]\d{1,2}$/.test(text) ? text.includes(',') ? ',' : '.' : null;
  const normalized = decimal ? text.replace(decimal === ',' ? /\./g : /,/g, '').replace(decimal, '.') : text.replace(/[,.]/g, '');
  return credit(Number(normalized));
}
function name(input) {
  if (typeof input !== 'string' || !input.trim() || input.length > 80) throw new Error('Tên tài khoản Flow từ 1 đến 80 ký tự.');
  return input.trim();
}
export function salesFlowImageAccounts(accounts) {
  const assigned = accounts.filter(account => account.salesImageProfile);
  return assigned.length ? assigned : accounts.filter(account => account.name === '1');
}
export class FlowAccounts {
  constructor(directory) { this.root = path.join(directory, '.data', 'flow'); this.file = path.join(this.root, 'accounts.json'); this.pending = Promise.resolve(); }
  queue(run) { const result = this.pending.then(run); this.pending = result.catch(() => {}); return result; }
  async list() { return JSON.parse(await readFile(this.file, 'utf8').catch(error => { if (error.code === 'ENOENT') return '[]'; throw error; })); }
  async get(id) { if (typeof id !== 'string' || !uuid.test(id)) throw new Error('Mã tài khoản Flow không hợp lệ.'); const account = (await this.list()).find(item => item.id === id); if (!account) throw Object.assign(new Error('Không tìm thấy tài khoản Flow.'), { code: 'ENOENT' }); return account; }
  async save(accounts) {
    await mkdir(this.root, { recursive: true }); const temporary = this.file + '.' + randomUUID() + '.tmp';
    try { await writeFile(temporary, JSON.stringify(accounts, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); await rename(temporary, this.file); }
    finally { await rm(temporary, { force: true }); }
  }
  create(input) { return this.queue(async () => {
    const label = name(input?.name), accounts = await this.list();
    const account = { id: randomUUID(), name: label, enabled: true, status: 'unchecked', credits: null, createdAt: new Date().toISOString() };
    accounts.push(account); await this.save(accounts); return account;
  }); }
  update(id, input) { return this.queue(async () => {
    await this.get(id);
    if (!input || Object.keys(input).some(key => !['name', 'enabled'].includes(key))) throw new Error('Chỉ được sửa tên và trạng thái dùng tài khoản.');
    const accounts = await this.list(), account = accounts.find(item => item.id === id);
    if (input.name !== undefined) {
      const label = name(input.name);
      if (account.name === '1' && label !== '1') {
        const candidates = salesFlowImageAccounts(accounts);
        if (candidates.length === 1 && candidates[0] === account) account.salesImageProfile = true;
      }
      account.name = label;
    }
    if (input.enabled !== undefined) { if (typeof input.enabled !== 'boolean') throw new Error('Trạng thái tài khoản không hợp lệ.'); account.enabled = input.enabled; }
    await this.save(accounts); return account;
  }); }
  checked(id, result, { preserveExhaustion = false } = {}) { return this.queue(async () => {
    await this.get(id); const accounts = await this.list(), account = accounts.find(item => item.id === id);
    const credits = credit(result.credits);
    const previousResetAt = Date.parse(account.creditRefreshAt);
    if (LEGACY_COOLDOWN_REASONS.has(account.cooldownReason)) {
      const now = Date.now();
      if (Date.parse(account.cooldownUntil) > now && Date.parse(account.creditRefreshAt) > now) {
        account.cooldownUntil = account.creditRefreshAt;
        account.cooldownReason = CREDIT_RESET_WAIT;
      } else {
        delete account.cooldownUntil;
        delete account.cooldownReason;
      }
    }
    account.status = result.verificationRequired ? 'verification_required' : result.loggedIn ? credits === null ? 'unknown_credits' : credits === 0 ? 'empty' : 'ready' : 'signed_out';
    account.credits = credits; account.checkedAt = new Date().toISOString();
    account.creditStale = false;
    const email = typeof result.email === 'string' && /^[^\s@]{1,100}@[^\s@]{1,150}$/.test(result.email) ? result.email : null;
    const epoch = result.creditRefreshEpoch;
    if (result.loggedIn && Number.isSafeInteger(epoch) && epoch > 0 && epoch <= 8.64e12) {
      account.creditRefreshAt = new Date(epoch * 1000).toISOString();
    } else if (!result.loggedIn || epoch !== undefined || email?.toLowerCase() !== account.email?.toLowerCase()) {
      delete account.creditRefreshAt;
    }
    account.email = email;
    account.creditError = result.loggedIn && credits === null ? 'Chưa đọc được credit từ Flow. Hãy mở Flow, mở bảng tài khoản rồi kiểm tra lại.' : null;
    if (account.creditExhaustedAt) {
      const resetPassed = [previousResetAt, Date.parse(account.creditRefreshAt)].some(time => time > Date.parse(account.creditExhaustedAt) && time <= Date.now());
      if (!preserveExhaustion && result.loggedIn && credits > 0 && resetPassed) {
        for (const entry of accounts) if (entry.id === id || email && entry.email?.toLowerCase() === email.toLowerCase()) {
          delete entry.creditExhaustedAt;
          delete entry.creditExhaustedBalance;
          delete entry.cooldownUntil;
          delete entry.cooldownReason;
        }
      } else {
        delete account.creditExhaustedBalance;
        if (Date.parse(account.creditRefreshAt) > Date.parse(account.creditExhaustedAt)) {
          account.cooldownUntil = account.creditRefreshAt;
          account.cooldownReason = CREDIT_RESET_WAIT;
        } else {
          delete account.creditRefreshAt;
          delete account.cooldownUntil;
          delete account.cooldownReason;
        }
        account.creditError = 'Flow đã báo không đủ credit. Đang chờ tới mốc làm mới do Flow cung cấp.';
      }
    }
    await this.save(accounts); return account;
  }); }
  invalidateCredits(id) { return this.queue(async () => { await this.get(id); const accounts = await this.list(); accounts.find(account => account.id === id).creditStale = true; await this.save(accounts); }); }
  cooldown(id, kind = 'InsufficientCreditsError') { return this.queue(async () => {
    const selected = await this.get(id), accounts = await this.list();
    const resetIsAhead = Date.parse(selected.creditRefreshAt) > Date.now();
    for (const account of accounts) if (account.id === id || selected.email && account.email?.toLowerCase() === selected.email.toLowerCase()) {
      if (resetIsAhead) {
        account.cooldownUntil = selected.creditRefreshAt;
        account.cooldownReason = CREDIT_RESET_WAIT;
      } else {
        delete account.cooldownUntil;
        delete account.cooldownReason;
      }
      account.creditStale = true;
      if (kind === 'InsufficientCreditsError') {
        account.creditExhaustedAt = new Date().toISOString();
        delete account.creditExhaustedBalance;
        account.status = 'empty';
        account.credits = null;
        account.creditError = 'Flow vừa báo không đủ credit. Đang cập nhật mốc làm mới tiếp theo.';
        if (!resetIsAhead) delete account.creditRefreshAt;
      }
    }
    await this.save(accounts);
  }); }
  async profile(id) {
    await this.get(id); const profiles = path.join(this.root, 'profiles'); await mkdir(profiles, { recursive: true });
    if (path.relative(path.resolve(this.root), await realpath(profiles)) !== 'profiles') throw new Error('Thư mục hồ sơ Flow không hợp lệ.');
    const target = path.resolve(profiles, id); if (path.dirname(target) !== path.resolve(profiles)) throw new Error('Đường dẫn hồ sơ Flow không hợp lệ.');
    try { const info = await lstat(target); if (!info.isDirectory() || info.isSymbolicLink() || path.relative(await realpath(profiles), await realpath(target)) !== id) throw new Error('Hồ sơ Flow không hợp lệ.'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; await mkdir(target); }
    return target;
  }
  remove(id) { return this.queue(async () => {
    await this.get(id); const profiles = path.resolve(this.root, 'profiles'), target = path.resolve(profiles, id);
    try {
      const info = await lstat(target);
      if (path.dirname(target) !== profiles || path.relative(path.resolve(this.root), await realpath(profiles)) !== 'profiles' || !info.isDirectory() || info.isSymbolicLink() || path.relative(await realpath(profiles), await realpath(target)) !== id) throw new Error('Đường dẫn hồ sơ Flow không hợp lệ; chưa xóa tài khoản.');
      // Chrome can release its profile lock just after Browser.close resolves.
      await rm(target, { recursive: true, maxRetries: 5, retryDelay: 200 });
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    await this.save((await this.list()).filter(account => account.id !== id));
  }); }
}

export function flowAccountSummary(accounts, browserOpen = () => false) {
  const identities = new Map(); let knownCredits = 0, readyAccounts = 0;
  const now = Date.now();
  for (const account of [...accounts].filter(item => item.enabled && item.email).sort((a, b) => String(b.checkedAt ?? '').localeCompare(String(a.checkedAt ?? '')))) if (!identities.has(account.email.toLowerCase())) identities.set(account.email.toLowerCase(), account.id);
  const items = accounts.map(account => {
    const identity = account.email?.toLowerCase(), duplicate = !!identity && identities.has(identity) && identities.get(identity) !== account.id;
    const fresh = !account.creditStale && Number.isFinite(Date.parse(account.checkedAt));
    const refreshAt = Date.parse(account.creditRefreshAt);
    const legacyCreditWait = LEGACY_COOLDOWN_REASONS.has(account.cooldownReason);
    const cooldownUntil = legacyCreditWait && Date.parse(account.cooldownUntil) > now ? account.creditRefreshAt : account.cooldownUntil;
    const cooldownReason = legacyCreditWait ? CREDIT_RESET_WAIT : account.cooldownReason;
    const cooling = Date.parse(cooldownUntil) > now;
    const exhausted = !!account.creditExhaustedAt && !(refreshAt > Date.parse(account.creditExhaustedAt) && refreshAt <= now);
    const ready = !!(account.enabled && !duplicate && !cooling && !exhausted && identity && fresh && account.status === 'ready' && credit(account.credits) !== null);
    const eligible = !!(account.enabled && !duplicate && ['ready', 'unknown_credits', 'empty'].includes(account.status));
    const recentlyEmpty = fresh && account.credits === 0 && !(refreshAt <= now);
    const autoReady = eligible && !cooling && !recentlyEmpty && !exhausted;
    const autoWaitingForCredit = eligible && cooling && cooldownReason === CREDIT_RESET_WAIT;
    if (ready) { knownCredits += account.credits; readyAccounts++; }
    const creditError = exhausted ? 'Flow đã báo không đủ credit. Đang chờ tới mốc làm mới do Flow cung cấp.' : account.creditError;
    return { ...account, creditError, cooldownUntil, cooldownReason, browserOpen: browserOpen(account.id), duplicate, ready, autoReady, autoWaitingForCredit, cooling, exhausted, stale: !fresh };
  });
  return { accounts: items, knownCredits, readyAccounts };
}
