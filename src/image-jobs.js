import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { generateImage } from './chatgpt.js';
import { imageExtension } from './protocol.js';

export async function runImageBatch({ inputs, job, project, session, connect, signal, save = async () => {} }) {
  let release;
  try {
    signal.throwIfAborted();
    release = session.reserve?.();
    for (const [index, input] of inputs.entries()) {
      signal.throwIfAborted();
      const item = job.items[index];
      if (item.status === 'success') continue;
      item.status = 'running';
      job.stage = `Đang tạo ảnh ${index + 1}/${job.total}`;
      await save();
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(900_000)]);
      const update = stage => { job.stage = `${index + 1}/${job.total} · ${stage}`; };
      const result = session.generate
        ? await session.generate(input, requestSignal, update)
        : await connect(session.token, requestSignal, transport => generateImage(transport, input, requestSignal, update));
      requestSignal.throwIfAborted();
      const filename = `${item.id}.${imageExtension(result.bytes)}`;
      await mkdir(project.directory, { recursive: true });
      await writeFile(path.join(project.directory, filename), result.bytes, { flag: 'wx', mode: 0o600 });
      Object.assign(item, { status: 'success', filename });
      if (result.warning) item.warning = result.warning;
      else delete item.warning;
      job.completed++; job.filename = filename;
      await save();
    }
    Object.assign(job, { status: 'success', stage: `Đã lưu ${job.completed}/${job.total} ảnh` });
  } catch (error) {
    Object.assign(job, {
      status: signal.aborted ? 'cancelled' : 'error',
      stage: signal.aborted ? 'Đã dừng chờ kết quả' : 'Không hoàn tất',
      error: signal.aborted ? `Đã dừng chờ trên máy. ${session.generate ? 'Google Flow' : 'ChatGPT'} có thể vẫn tiếp tục tạo ảnh.`
        : 'Tạo ảnh chưa hoàn tất. ' + (session.token && String(error.message).includes(session.token) ? 'Lỗi kết nối ChatGPT.' : String(error.message).slice(0, 500))
    });
    for (const item of job.items) {
      if (item.status === 'running') Object.assign(item, { status: job.status, error: job.error });
      else if (item.status === 'pending') Object.assign(item, { status: 'skipped', error: 'Chưa gửi vì đợt tạo ảnh đã dừng.' });
    }
  } finally {
    release?.();
    await save();
  }
  return job;
}
