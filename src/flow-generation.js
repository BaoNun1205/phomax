import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { generationArgs } from './flow-media.js';
import { flowFailureAction } from './gflow.js';

export class FlowGeneration {
  constructor(accounts, engine, media, pool, automatic) {
    this.accounts = accounts; this.engine = engine; this.media = media; this.pool = pool; this.automatic = automatic; this.index = 0; this.touched = new Set(); this.updatedCredits = new Set();
    this.skipped = new Set();
  }

  async updateCredits(signal) {
    for (const id of this.touched) {
      if (this.updatedCredits.has(id)) continue;
      try {
        await this.accounts.invalidateCredits(id);
        if (signal.aborted) continue;
        const balance = await this.engine.check(id);
        await this.accounts.checked(id, balance);
        this.updatedCredits.add(id);
      } catch {}
    }
  }

  async generate(input, context, item, signal, onUpdate = () => {}) {
    const { job, work } = context; item.attempts = [];
    const files = context.itemFiles?.[item.index] ?? context.files;
    let lastFailure;
    for (let checked = 0; checked < this.pool.length; checked++) {
      signal.throwIfAborted();
      const account = this.pool[this.index];
      if (this.automatic) {
        this.index = (this.index + 1) % this.pool.length;
        if (this.skipped.has(account.id) || Date.parse(account.cooldownUntil) > Date.now()) continue;
      }
      if (lastFailure) {
        job.stage = `Chuyển từ ${item.accountName} sang ${account.name} cho prompt ${item.index + 1}…`;
        await this.media.saveJob(job);
      }
      item.accountId = account.id; item.accountName = account.name;
      item.percent = null;
      const accountEmail = account.email && account.email !== account.name ? account.email : undefined;
      const attempt = { accountId: account.id, accountName: account.name, accountEmail, status: 'running', startedAt: new Date().toISOString() };
      item.attempts.push(attempt);
      job.stage = `Đang tạo ${input.kind === 'image' ? 'ảnh' : 'video'} ${item.index + 1}/${job.items.length} · ${account.name}`;
      await this.media.saveJob(job);
      const output = path.join(work, String(item.index), 'attempt-' + item.attempts.length, 'output'); await mkdir(output, { recursive: true });
      signal.throwIfAborted();
      if (this.automatic) await this.media.saveAutoAccountCursor(account);
      this.touched.add(account.id);
      this.updatedCredits.delete(account.id);
      try {
        signal.throwIfAborted();
        const result = await this.engine.generate(account.id, generationArgs(input, item.prompt, account.id, output, files), signal, stage => {
          if (signal.aborted) return;
          if (stage && typeof stage === 'object') {
            const percent = stage.percent;
            if (input.kind !== 'video' || percent !== null && (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100)) return;
            item.percent = percent;
            job.stage = `${account.name} · Đang tạo video ${item.index + 1}/${job.items.length}${percent === null ? ' · Đang chờ Flow xử lý…' : ` · Flow ${percent}%`}`;
          } else {
            item.percent = null;
            job.stage = `${account.name} · ${stage}`;
          }
          onUpdate(item, job.stage);
        });
        item.percent = null;
        attempt.status = 'success'; attempt.finishedAt = new Date().toISOString();
        return { result, output };
      } catch (error) {
        const message = this.automatic && error.kind === 'UnexpectedError' && error.charged === 'maybe'
          ? 'Flow gặp lỗi chưa xác định (UnexpectedError). Trạng thái gửi yêu cầu và tính credit chưa rõ nên đợt này đã dừng.'
          : String(error.message ?? 'Flow chưa hoàn tất.');
        Object.assign(attempt, { status: signal.aborted ? 'cancelled' : 'error', finishedAt: new Date().toISOString(), error: message.slice(0, 700), kind: error.kind ?? 'GFlowError', charged: error.charged ?? 'maybe', ...(error.operationId ? { operationId: error.operationId } : {}) });
        if (signal.aborted) throw error;
        const action = flowFailureAction(error);
        error.message = `Tài khoản Flow “${account.name}”${accountEmail ? ` (${accountEmail})` : ''}. ${message}`;
        if (action === 'cooldown') {
          await this.accounts.cooldown(account.id, error.kind);
          if (error.kind === 'InsufficientCreditsError') {
            try {
              const balance = await this.engine.check(account.id);
              signal.throwIfAborted();
              await this.accounts.checked(account.id, balance, { preserveExhaustion: true });
              this.updatedCredits.add(account.id);
            } catch {
              signal.throwIfAborted();
            }
          }
        }
        if (action === 'signed_out') {
          await this.accounts.checked(account.id, { loggedIn: false, credits: null });
          this.updatedCredits.add(account.id);
        }
        if (action === 'disable') {
          await this.accounts.update(account.id, { enabled: false });
          const notice = ' Phomax đã tắt tài khoản trong hàng đợi.';
          attempt.error = (message + notice).slice(0, 700);
          error.message += notice;
        }
        if (!this.automatic || !action) throw error;
        lastFailure = error;
        this.skipped.add(account.id);
      }
    }
    if (lastFailure) {
      lastFailure.message += ' Đã thử hết tài khoản có thể dùng trong đợt này.';
      throw lastFailure;
    }
    throw Object.assign(new Error('Không còn tài khoản dùng được trong đợt này. Những tài khoản chờ credit sẽ được thử lại sau giờ Flow làm mới.'), { charged: 'no' });
  }
}
