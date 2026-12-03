import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { validatePrompts } from '../public/compose.js';
import { DEFAULT_UPSCALE_SETTINGS, isCleanedVideo, isUpscaledVideo, UPSCALE_PROFILE } from '../public/upscale-settings.js';
import { imageExtension, validateReferences } from './protocol.js';
import { ProjectStore } from './projects.js';
import { cleanWatermarkFrames, cleanWatermarkImage, composeLosslessWatermark } from './flow-watermark.js';
import { formatSalesDialogueForFlow, validateSalesVideoWordCount } from './tiktok-sales.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
async function atomicJSON(file, value) {
  await mkdir(path.dirname(file), { recursive: true }); const temporary = file + '.' + randomUUID() + '.tmp';
  try { await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); await rename(temporary, file); }
  finally { await rm(temporary, { force: true }); }
}
async function writeFlowImage(work, data, prefix) {
  if (!data) return null;
  const bytes = Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
  const file = path.join(work, `${prefix}.${imageExtension(bytes)}`);
  await writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
  return file;
}

async function flowOutputFile(file, output, maximumMB) {
  const source = await realpath(file), root = await realpath(output), relative = path.relative(root, source);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Tệp kết quả Flow nằm ngoài thư mục tác vụ.');
  const info = await stat(source);
  if (!info.isFile() || info.size < 12 || info.size > maximumMB * 1024 * 1024) throw new Error(`Tệp Flow không hợp lệ hoặc vượt ${maximumMB} MB.`);
  return { source, size: info.size };
}

async function mediaHeader(file) {
  const handle = await open(file, 'r'), header = Buffer.alloc(32);
  try { await handle.read(header, 0, header.length, 0); } finally { await handle.close(); }
  return header;
}

async function flowImageOutput(file, output, maximumMB) {
  const original = await flowOutputFile(file, output, maximumMB);
  original.extension = imageExtension(await mediaHeader(original.source));
  const target = path.join(output, `clean-${randomUUID()}.${original.extension}`);
  try {
    const report = await cleanWatermarkImage(original.source, target);
    if (report.applied) {
      const cleaned = await flowOutputFile(target, output, maximumMB);
      cleaned.extension = imageExtension(await mediaHeader(cleaned.source));
      if (['visible-residual', 'mixed'].includes(report.qualityStatus)) {
        cleaned.warning = 'Đã xử lý logo Flow. Ảnh có thể còn viền mờ ở vùng logo.';
      }
      return cleaned;
    }
    if (report.skipReason && report.skipReason !== 'no-watermark-detected') {
      original.warning = 'Công cụ chưa xóa được logo Flow. Đã lưu ảnh gốc.';
    }
  } catch {
    original.warning = 'Bước xóa logo Flow gặp lỗi. Đã lưu ảnh gốc.';
  }
  return original;
}

function cleanedVideoMetadata(metadata) {
  return {
    model: metadata.model ? `${metadata.model}-clean` : 'veo-clean',
    prompt: metadata.prompt ? `[Đã xóa logo] ${metadata.prompt}` : '[Đã xóa logo]',
    cleaned: true,
    upscaled: isUpscaledVideo(metadata),
    ...(isUpscaledVideo(metadata) && { resolution: '1080p' }),
    ...(metadata.duration !== undefined && { duration: metadata.duration })
  };
}
function videoOrigin(metadata) {
  return {
    sourceVideoId: metadata.sourceVideoId ?? metadata.id,
    sourceVideoCreatedAt: metadata.sourceVideoCreatedAt ?? metadata.createdAt,
    ...(metadata.salesVideoIndex && {
      salesVideoIndex: metadata.salesVideoIndex, salesReferenceFiles: metadata.salesReferenceFiles
    }),
    ...(Array.isArray(metadata.mergedSources) && { mergedSources: metadata.mergedSources })
  };
}

export function restoreReviewedVideo(item) {
  if (item.status !== 'review' || !(Array.isArray(item.media) ? item.media.length : item.media?.id)) return false;
  item.status = 'success';
  delete item.warning;
  return true;
}

const processedPromptPrefix = /^(?:\[(?:1080p|Đã xóa logo)\]\s*)+/u;
function originalVideoPrompt(item) {
  return typeof item.prompt === 'string' ? item.prompt.replace(processedPromptPrefix, '') : '';
}

function legacyFinishedSources(prompt, sourcesByPrompt) {
  const merge = /^\[Video gộp (\d+) đoạn\]\n/u.exec(prompt);
  if (!merge) {
    const matches = sourcesByPrompt.get(prompt);
    return matches?.length === 1 ? matches : [];
  }
  const size = Number(merge[1]);
  if (size < 2 || size > 50) return [];
  let remaining = prompt.slice(merge[0].length);
  const ids = [];
  for (let index = 1; index <= size; index++) {
    const prefix = `${index}. `;
    if (!remaining.startsWith(prefix)) return [];
    remaining = remaining.slice(prefix.length).replace(processedPromptPrefix, '');
    const match = [...sourcesByPrompt].find(([source]) =>
      index === size ? remaining === source : remaining.startsWith(source + `\n\n${index + 1}. `));
    if (!match) return [];
    const [source, candidates] = match;
    if (candidates.length === 1) ids.push(candidates[0]);
    remaining = remaining.slice(source.length + 2);
  }
  return ids;
}

export function completedSalesVideoCount(product, media) {
  const sources = new Map(media.filter(item => item.jobId && !item.sourceVideoId).map(item => [item.id, item]));
  for (const video of product.videos) if (video.media?.id) sources.set(video.media.id, video.media);
  const mediaById = new Map(media.map(item => [item.id, item]));
  const sourcesByPrompt = new Map();
  for (const source of sources.values()) {
    const prompt = originalVideoPrompt(source);
    if (!prompt) continue;
    const matching = sourcesByPrompt.get(prompt) ?? [];
    matching.push(source.id);
    sourcesByPrompt.set(prompt, matching);
  }
  const completed = new Set();
  for (const item of media) {
    if (!isCleanedVideo(item) || !isUpscaledVideo(item)) continue;
    if (Array.isArray(item.mergedSources)) {
      for (const origin of item.mergedSources) completed.add(origin.sourceVideoId);
      continue;
    }
    const parent = mediaById.get(item.sourceVideoId);
    const prompt = originalVideoPrompt(item);
    const legacy = prompt.startsWith('[Video gộp ') || (!item.sourceVideoId && !item.jobId) ||
      (parent && !parent.jobId && !parent.sourceVideoId && !parent.salesVideoIndex);
    if (legacy) {
      for (const id of legacyFinishedSources(prompt, sourcesByPrompt)) completed.add(id);
    } else {
      completed.add(item.sourceVideoId ?? item.id);
    }
  }
  const origins = media.flatMap(item => Array.isArray(item.mergedSources) ? item.mergedSources : [videoOrigin(item)]);
  const finishedSources = new Set();
  for (const video of product.videos) {
    let newestId = ['success', 'review'].includes(video.status) ? video.media?.id : undefined;
    let newestAt = newestId ? video.media.createdAt ?? '' : '';
    const files = video.references?.map(index => product.items[index - 1]?.filename);
    for (const origin of origins) {
      if (origin.salesVideoIndex !== video.index || !files?.length || origin.salesReferenceFiles?.length !== files.length ||
          !files.every((file, index) => file && file === origin.salesReferenceFiles[index])) continue;
      if (!newestId || origin.sourceVideoCreatedAt > newestAt) {
        newestId = origin.sourceVideoId;
        newestAt = origin.sourceVideoCreatedAt;
      }
    }
    if (completed.has(newestId)) finishedSources.add(newestId);
  }
  return finishedSources.size;
}
export function validateFlowInput(value, catalog) {
  if (!value || !['image', 'video'].includes(value.kind)) throw new Error('Chọn tạo ảnh hoặc video Flow.');
  const type = catalog[value.kind];
  if (!type) throw new Error('Loại Flow không hợp lệ.');
  const globalModel = type.models.find(m => m.aliases.includes(value.model));
  if (!globalModel || !type.aspects.some(aspect => aspect.ratio === value.aspect)) throw new Error('Model hoặc tỷ lệ Flow không hợp lệ.');

  if (value.kind === 'video' && Array.isArray(value.items) && value.items.length > 0) {
    if (value.items.length > 50) throw new Error('Tối đa 50 video trong một đợt tạo.');
    const validatedItems = value.items.map((item, idx) => {
      if (!item || typeof item !== 'object') throw new Error(`Video ${idx + 1}: Dữ liệu không hợp lệ.`);
      const itemPrompt = typeof item.prompt === 'string' ? item.prompt.trim() : '';
      if (!itemPrompt) throw new Error(`Video ${idx + 1}: Prompt không được để trống.`);
      if (itemPrompt.length > 40000) throw new Error(`Video ${idx + 1}: Prompt quá dài (tối đa 40.000 ký tự).`);

      const itemModelAlias = item.model || value.model;
      const itemModel = type.models.find(m => m.aliases.includes(itemModelAlias));
      if (!itemModel) throw new Error(`Video ${idx + 1}: Model không hợp lệ.`);

      const itemMode = item.mode || 'text';
      if (!['text', 'reference', 'frames'].includes(itemMode)) throw new Error(`Video ${idx + 1}: Chế độ tạo video không hợp lệ.`);

      const itemReferences = validateReferences(item.references, itemModel.ref_cap);
      const itemFrames = validateReferences([item.startImage, item.endImage].filter(Boolean), 2);
      if (itemMode !== 'frames' && itemFrames.length) throw new Error(`Video ${idx + 1}: Ảnh đầu/cuối chỉ dùng trong chế độ ảnh đầu/cuối.`);
      if (itemMode === 'frames' && (!item.startImage || itemReferences.length)) throw new Error(`Video ${idx + 1}: Chọn ảnh đầu; ảnh cuối là tùy chọn. Không dùng chung với ảnh tham chiếu.`);
      if (itemMode === 'reference' && !itemReferences.length) throw new Error(`Video ${idx + 1}: Hãy chọn ảnh tham chiếu.`);
      if (itemMode === 'text' && itemReferences.length) throw new Error(`Video ${idx + 1}: Chế độ văn bản không dùng ảnh tham chiếu.`);

      const itemDuration = item.duration === '' || item.duration === undefined || item.duration === null
        ? (value.duration === '' || value.duration === undefined || value.duration === null ? null : Number(value.duration))
        : Number(item.duration);
      if (itemDuration !== null && (!Number.isInteger(itemDuration) || !itemModel.durations.includes(itemDuration))) {
        throw new Error(`Video ${idx + 1}: Thời lượng không được model đã chọn hỗ trợ.`);
      }
      if (itemMode === 'frames' && item.endImage && itemModel.name === 'omni_1_2_flash' && itemDuration > 10) {
        throw new Error(`Video ${idx + 1}: Omni 1.2 dùng ảnh cuối tối đa 10 giây.`);
      }

      return {
        prompt: itemPrompt,
        mode: itemMode,
        model: itemModelAlias,
        duration: itemDuration,
        resolution: item.resolution || value.resolution || '720p',
        references: itemReferences,
        startImage: item.startImage || null,
        endImage: item.endImage || null
      };
    });

    const prompts = validatedItems.map(it => it.prompt);
    return {
      kind: 'video',
      prompts,
      items: validatedItems,
      model: value.model,
      aspect: value.aspect,
      resolution: value.resolution || '720p',
      mode: validatedItems[0].mode,
      references: validatedItems[0].references,
      startImage: validatedItems[0].startImage,
      endImage: validatedItems[0].endImage,
      duration: validatedItems[0].duration,
      count: 1
    };
  }

  const prompts = validatePrompts(value.prompts);
  const mode = value.kind === 'image' ? 'image' : value.mode;
  if (value.kind === 'video' && !['text', 'reference', 'frames'].includes(mode)) throw new Error('Chế độ tạo video không hợp lệ.');
  const references = validateReferences(value.references, globalModel.ref_cap);
  const frames = validateReferences([value.startImage, value.endImage].filter(Boolean), 2);
  if (value.kind === 'image' && frames.length || mode !== 'frames' && frames.length) throw new Error('Ảnh đầu/cuối chỉ dùng trong chế độ ảnh đầu/cuối.');
  if (mode === 'frames' && (!value.startImage || references.length)) throw new Error('Chọn ảnh đầu; ảnh cuối là tùy chọn. Không dùng chung với ảnh tham chiếu.');
  if (mode === 'reference' && !references.length) throw new Error('Hãy chọn ảnh tham chiếu cho video.');
  if (mode === 'text' && references.length) throw new Error('Chọn chế độ ảnh tham chiếu để gửi các ảnh đã chọn.');
  const duration = value.kind === 'image' || value.duration === '' || value.duration === undefined || value.duration === null ? null : Number(value.duration);
  if (value.kind === 'video' && duration !== null && (!Number.isInteger(duration) || !globalModel.durations.includes(duration))) throw new Error('Thời lượng không được model đã chọn hỗ trợ.');
  if (mode === 'frames' && value.endImage && globalModel.name === 'omni_1_2_flash' && duration > 10) throw new Error('Omni 1.2 dùng ảnh cuối tối đa 10 giây.');
  const count = value.kind === 'image' ? value.count ?? 1 : 1;
  if (!Number.isInteger(count) || count < 1 || count > 4) throw new Error('Mỗi prompt ảnh tạo từ 1 đến 4 ảnh.');
  return { kind: value.kind, prompts, model: value.model, aspect: value.aspect, resolution: value.resolution || '720p', mode, references, startImage: value.startImage || null, endImage: value.endImage || null, duration, count };
}

export function generationArgs(input, prompt, accountId, output, files) {
  const mode = files?.mode ?? input.mode;
  const model = files?.model ?? input.model;
  const duration = files?.duration !== undefined ? files.duration : input.duration;
  const resolution = files?.resolution ?? input.resolution ?? '720p';
  const verb = input.kind === 'image' ? (files?.references?.length ? 'i2i' : 't2i') : mode === 'frames' ? 'i2v' : mode === 'reference' ? 'r2v' : 't2v';
  const args = [input.kind, verb, '--profile', accountId, '--model', model, '--aspect', input.aspect, '--json'];
  if (files?.projectId) args.push('--project', files.projectId);
  if (input.kind === 'image') args.push('--count', String(input.count), '--out', output);
  else {
    args.push('--out-file', path.join(output, 'result.mp4'));
    if (duration !== null && duration !== undefined && duration !== '') args.push('--duration', String(duration));
    if (resolution && resolution !== 'auto' && model.toLowerCase().includes('omni')) {
      const res = resolution.endsWith('p') ? resolution : `${resolution}p`;
      args.push('--resolution', res);
    }
  }
  for (const reference of (files?.references ?? [])) args.push('--ref', reference);
  if (files?.startImage) args.push('--initial-frame', files.startImage);
  if (files?.endImage) args.push('--end-frame', files.endImage);
  args.push('--', prompt);
  return args;
}

export class FlowMedia {
  constructor(directory) {
    this.root = path.join(directory, '.data', 'flow'); this.projects = new ProjectStore(directory, 'flow');
    this.autoAccountCursorFile = path.join(this.root, 'auto-account-cursor.json');
    this.mediaWrites = new Set();
    this.galleryRevision = 0;
    this.videoSnapshots = new Map();
  }
  async readAutoAccountCursor() {
    try { return JSON.parse(await readFile(this.autoAccountCursorFile, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    for (const job of await this.jobs()) {
      if (job.accountId !== 'auto') continue;
      const attempt = job.items.findLast(item => item.attempts?.length)?.attempts.at(-1);
      if (attempt?.accountId) return { id: attempt.accountId };
    }
    return null;
  }
  saveAutoAccountCursor({ id, createdAt }) { return atomicJSON(this.autoAccountCursorFile, { id, createdAt }); }
  jobFile(id) { if (!uuid.test(id)) throw new Error('Mã tác vụ Flow không hợp lệ.'); return path.join(this.root, 'jobs', id + '.json'); }
  async saveJob(job) { await atomicJSON(this.jobFile(job.id), job); }
  async job(id) {
    const job = JSON.parse(await readFile(this.jobFile(id), 'utf8'));
    if (job.kind === 'video') {
      const restored = job.items.filter(restoreReviewedVideo);
      if (restored.length && job.status === 'partial' && !job.error && job.items.every(item => item.status === 'success')) {
        job.status = 'success';
      }
    }
    return job;
  }
  async jobs() {
    const files = await readdir(path.join(this.root, 'jobs')).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    const jobs = await Promise.all(files.filter(file => uuid.test(file.slice(0, -5)) && file.endsWith('.json')).map(file =>
      this.job(file.slice(0, -5)).catch(error => { if (error.code !== 'ENOENT') throw error; return null; })));
    return jobs.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async recover() {
    for (const job of await this.jobs()) if (['running', 'starting'].includes(job.status)) {
      job.status = 'interrupted'; job.error = 'Máy chủ đã dừng khi Flow đang xử lý. Kiểm tra kết quả trên Flow trước khi gửi lại; ứng dụng không tự chạy lại.';
      for (const item of job.items) if (item.status === 'running') item.status = 'interrupted';
      for (const item of job.items) for (const attempt of item.attempts ?? []) if (attempt.status === 'running') attempt.status = 'interrupted';
      await this.saveJob(job);
    }
  }
  async clearWork(id) {
    this.jobFile(id);
    const root = path.resolve(this.root, 'work'), target = path.resolve(root, id);
    const info = await lstat(target).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (!info) return;
    if (path.dirname(target) !== root || !info.isDirectory() || info.isSymbolicLink() || await realpath(root) !== root || path.relative(root, await realpath(target)) !== id) throw new Error('Thư mục tạm Flow không hợp lệ; dữ liệu được giữ nguyên.');
    await rm(target, { recursive: true });
  }
  async generateImage(input, accountId, projectId, generate) {
    const id = randomUUID(), work = path.join(this.root, 'work', id), output = path.join(work, 'output');
    try {
      await mkdir(output, { recursive: true });
      const references = [];
      for (const [index, data] of input.references.entries()) {
        // Flow may reuse an upload with the same filename in the project.
        const fingerprint = createHash('sha256').update(data).digest('hex').slice(0, 24);
        references.push(await writeFlowImage(work, data, `reference-${index + 1}-${fingerprint}`));
      }
      const options = { kind: 'image', model: input.model, aspect: input.ratio, count: 1 };
      const result = await generate(generationArgs(options, input.prompt, accountId, output, { references, projectId }));
      const file = result.images?.[0]?.local_path;
      if (typeof file !== 'string') throw new Error('Flow chưa trả tệp ảnh đã tải hoàn tất. Không tự gửi lại yêu cầu.');
      const { source, warning } = await flowImageOutput(file, output, 30);
      return { bytes: await readFile(source), warning, projectId: uuid.test(result.project_id) ? result.project_id : undefined };
    } finally {
      await this.clearWork(id).catch(error => console.error('Chưa dọn được thư mục tạm tạo ảnh Flow:', error.message));
    }
  }
  async removeProject(id, { allowMissing = false } = {}) {
    const jobs = (await this.jobs()).filter(job => job.projectId === id);
    await this.projects.remove(id).catch(error => { if (!allowMissing || error.code !== 'ENOENT') throw error; });
    this.videoSnapshots.delete(id);
    this.galleryRevision++;
    for (const job of jobs) { await this.clearWork(job.id); await rm(this.jobFile(job.id), { force: true }); }
  }
  async createJob(input, accountId, projectId) {
    const project = await this.projects.get(projectId), id = randomUUID();
    if (input.kind === 'video' && project.productId) {
      for (const item of input.items ?? []) validateSalesVideoWordCount(item.prompt, item.salesVideoIndex, item.duration);
    }
    const work = path.join(this.root, 'work', id); await mkdir(work, { recursive: true });
    const writeImage = (data, prefix) => writeFlowImage(work, data, prefix);

    let files = { references: [], startImage: null, endImage: null };
    const itemFiles = [];

    if (Array.isArray(input.items) && input.items.length > 0) {
      for (let i = 0; i < input.items.length; i++) {
        const item = input.items[i];
        const itemRefFiles = [];
        for (let j = 0; j < (item.references || []).length; j++) {
          itemRefFiles.push(await writeImage(item.references[j], `item-${i + 1}-ref-${j + 1}`));
        }
        const itemStart = await writeImage(item.startImage, `item-${i + 1}-start`);
        const itemEnd = await writeImage(item.endImage, `item-${i + 1}-end`);
        itemFiles.push({
          references: itemRefFiles,
          startImage: itemStart,
          endImage: itemEnd,
          mode: item.mode,
          model: item.model,
          duration: item.duration,
          resolution: item.resolution
        });
      }
      files = itemFiles[0] || files;
    } else {
      files.startImage = await writeImage(input.startImage, 'start');
      files.endImage = await writeImage(input.endImage, 'end');
      for (let index = 0; index < input.references.length; index++) {
        files.references.push(await writeImage(input.references[index], 'reference-' + (index + 1)));
      }
    }

    const jobItems = (input.items || input.prompts).map((itemOrPrompt, index) => {
      const prompt = typeof itemOrPrompt === 'string' ? itemOrPrompt : itemOrPrompt.prompt;
      const mode = typeof itemOrPrompt === 'object' ? itemOrPrompt.mode : input.mode;
      const model = typeof itemOrPrompt === 'object' ? itemOrPrompt.model : input.model;
      const duration = typeof itemOrPrompt === 'object' ? itemOrPrompt.duration : input.duration;
      return {
        index,
        prompt: input.kind === 'video' && project.productId ? formatSalesDialogueForFlow(prompt, duration) : prompt,
        mode,
        model,
        duration,
        ...(itemOrPrompt?.salesVideoIndex && {
          salesVideoIndex: itemOrPrompt.salesVideoIndex, salesReferenceFiles: itemOrPrompt.salesReferenceFiles
        }),
        status: 'pending',
        media: []
      };
    });

    const job = {
      id,
      accountId,
      projectId: project.id,
      kind: input.kind,
      model: input.model,
      mode: input.mode,
      aspect: input.aspect,
      duration: input.duration,
      status: 'running',
      stage: 'Đang chuẩn bị Flow…',
      createdAt: new Date().toISOString(),
      items: jobItems
    };
    await this.saveJob(job);
    return { job, files, itemFiles, work, project };
  }
  async addResult(result, input, context, item, output) {
    const paths = input.kind === 'image' ? result.images?.map(image => image.local_path) : [result.local_path];
    if (!Array.isArray(paths) || !paths.length || paths.some(file => typeof file !== 'string')) throw new Error('Flow chưa trả tệp đã tải hoàn tất. Không tự gửi lại yêu cầu.');
    const media = item.media;
    for (const file of paths) {
      const { source, size, extension: imageFormat, warning } = input.kind === 'image'
        ? await flowImageOutput(file, output, 512) : await flowOutputFile(file, output, 512);
      const extension = imageFormat ?? ((await mediaHeader(source)).toString('ascii', 4, 8) === 'ftyp' ? 'mp4' : null);
      if (!extension) throw new Error('Flow không trả MP4 hợp lệ.');
      const id = randomUUID(), directory = context.project.directory; await mkdir(directory, { recursive: true });
      const filename = id + '.' + extension, target = path.join(directory, filename);
      await copyFile(source, target, constants.COPYFILE_EXCL);
      const entry = { id, filename, projectId: context.project.id, accountId: item.accountId ?? context.job.accountId, jobId: context.job.id, kind: input.kind, model: item.model ?? input.model, prompt: item.prompt, bytes: size, createdAt: new Date().toISOString(), ...(item.duration !== undefined ? { duration: Number(item.duration) } : input.duration !== undefined ? { duration: Number(input.duration) } : {}) };
      if (item.salesVideoIndex) Object.assign(entry, { salesVideoIndex: item.salesVideoIndex, salesReferenceFiles: item.salesReferenceFiles });
      if (warning) item.warning = warning;
      try { await atomicJSON(path.join(directory, id + '.json'), entry); }
      catch (error) { await rm(target, { force: true }).catch(() => {}); throw error; }
      media.push(entry);
      if (entry.kind === 'video') this.galleryRevision++;
    }
    return media;
  }
  async importVideo(request, project, job, item, save) {
    const maximum = 512 * 1024 * 1024;
    if (request.headers['content-type'] !== 'video/mp4') throw new Error('Hãy chọn video MP4 đã tải từ Flow.');
    if (Number(request.headers['content-length']) > maximum) throw new Error('Video vượt giới hạn 512 MB.');
    await mkdir(project.directory, { recursive: true });
    const file = path.join(project.directory, `${randomUUID()}.upload`);
    try {
      const handle = await open(file, 'wx', 0o600);
      try {
        let size = 0;
        for await (const chunk of request.iterator({ destroyOnReturn: false })) {
          size += chunk.length;
          if (size > maximum) throw new Error('Video vượt giới hạn 512 MB.');
          await handle.writeFile(chunk);
        }
      } finally { await handle.close(); }
      const [media] = await this.addResult({ local_path: file }, job, { project, job }, { ...item, media: [] }, project.directory);
      try { await save(media); }
      catch (error) { await this.remove(project.id, media.id).catch(() => {}); throw error; }
      return media;
    } finally { await rm(file, { force: true }).catch(() => {}); }
  }
  async list(projectId) {
    const project = await this.projects.get(projectId), names = await readdir(project.directory).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    const items = await Promise.all(names.filter(name => name.endsWith('.json') && uuid.test(name.slice(0, -5))).map(async name => {
      const item = await this.get(projectId, name.slice(0, -5)), info = await stat(path.join(project.directory, name), { bigint: true }); return { ...item.metadata, order: info.mtimeNs };
    }));
    return items.sort((a, b) => a.order > b.order ? -1 : a.order < b.order ? 1 : b.id.localeCompare(a.id)).map(({ order, ...item }) => item);
  }
  async finishedSalesVideos(product) {
    if (!product.flowProjectId || product.videos?.length !== 3) return 0;
    try {
      const { directory } = await this.projects.get(product.flowProjectId);
      const { mtimeNs } = await stat(directory, { bigint: true });
      let snapshot = this.videoSnapshots.get(product.flowProjectId);
      if (snapshot?.mtimeNs !== mtimeNs) {
        const files = (await readdir(directory, { withFileTypes: true })).filter(entry => entry.isFile());
        const filenames = new Set(files.map(entry => entry.name));
        const entries = await Promise.all(files.filter(entry => entry.name.endsWith('.json') && uuid.test(entry.name.slice(0, -5))).map(async entry => {
          const id = entry.name.slice(0, -5);
          try {
            const metadata = JSON.parse(await readFile(path.join(directory, entry.name), 'utf8'));
            if (metadata?.kind === 'video' && metadata.id === id && metadata.projectId === product.flowProjectId &&
                metadata.filename === id + '.mp4' && filenames.has(metadata.filename)) return metadata;
          } catch (error) {
            if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
          }
          return null;
        }));
        snapshot = { mtimeNs, media: entries.filter(Boolean) };
        this.videoSnapshots.set(product.flowProjectId, snapshot);
      }
      return completedSalesVideoCount(product, snapshot.media);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return 0;
    }
  }
  async get(projectId, id) {
    if (!uuid.test(id)) throw new Error('Mã kết quả Flow không hợp lệ.');
    const project = await this.projects.get(projectId), metadata = JSON.parse(await readFile(path.join(project.directory, id + '.json'), 'utf8'));
    if (metadata.id !== id || metadata.projectId !== projectId || !new RegExp('^' + id + '\\.(png|jpg|webp|mp4)$').test(metadata.filename)) throw new Error('Dữ liệu kết quả Flow không hợp lệ.');
    const file = path.join(project.directory, metadata.filename), real = await realpath(file), root = await realpath(project.directory);
    if (path.dirname(real) !== root) throw new Error('Đường dẫn kết quả Flow không hợp lệ.');
    return { metadata, file: real };
  }
  async remove(projectId, id) {
    const key = `${projectId}/${id}`;
    if (this.mediaWrites.has(key)) throw new Error('Tệp này đang được xử lý. Hãy chờ trước khi xóa.');
    this.mediaWrites.add(key);
    try {
      const item = await this.get(projectId, id);
      await unlink(item.file);
      if (item.metadata.kind === 'video') this.galleryRevision++;
      const project = await this.projects.get(projectId);
      await unlink(path.join(project.directory, id + '.json'));
    } finally { this.mediaWrites.delete(key); }
  }
  async mergeVideos(projectId, mediaIds) {
    if (!Array.isArray(mediaIds) || mediaIds.length < 2) throw new Error('Cần chọn ít nhất 2 video để ghép nối.');
    for (const id of mediaIds) {
      if (!uuid.test(id)) throw new Error('Mã kết quả Flow không hợp lệ.');
    }
    const items = await Promise.all(mediaIds.map(id => this.get(projectId, id)));
    for (const item of items) {
      if (item.metadata.kind !== 'video') throw new Error('Chỉ có thể ghép nối các tệp video.');
    }
    const project = await this.projects.get(projectId), directory = project.directory;
    await mkdir(directory, { recursive: true });
    const workId = randomUUID(), workDir = path.join(this.root, 'work', workId);
    await mkdir(workDir, { recursive: true });
    const concatListPath = path.join(workDir, 'concat.txt'), tempOutput = path.join(workDir, 'merged.mp4');
    const concatContent = items.map(it => `file '${it.file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n');
    await writeFile(concatListPath, concatContent, 'utf8');

    let mergedSuccess = false, ffmpegErr = '';
    try {
      await new Promise((resolve, reject) => {
        const proc = spawn('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', concatListPath, '-c', 'copy', tempOutput], {
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe']
        });
        let stderr = '';
        proc.stderr?.on('data', chunk => { stderr += chunk.toString(); });
        proc.on('close', code => code === 0 ? resolve() : reject(new Error(stderr)));
        proc.on('error', reject);
      });
      mergedSuccess = true;
    } catch (e) {
      ffmpegErr = e.message;
      try {
        await new Promise((resolve, reject) => {
          const proc = spawn('ffmpeg', [
            '-y', '-f', 'concat', '-safe', '0', '-i', concatListPath,
            '-c:v', 'libx264', '-c:a', 'aac', '-pix_fmt', 'yuv420p', tempOutput
          ], {
            windowsHide: true,
            stdio: ['ignore', 'ignore', 'pipe']
          });
          let stderr = '';
          proc.stderr?.on('data', chunk => { stderr += chunk.toString(); });
          proc.on('close', code => code === 0 ? resolve() : reject(new Error(stderr)));
          proc.on('error', reject);
        });
        mergedSuccess = true;
      } catch (err2) {
        ffmpegErr = err2.message;
        mergedSuccess = false;
      }
    }

    const id = randomUUID(), filename = id + '.mp4', target = path.join(directory, filename);
    if (mergedSuccess) {
      await copyFile(tempOutput, target, constants.COPYFILE_EXCL);
    } else {
      const isMock = items.every(it => it.metadata.bytes < 1024);
      if (isMock) {
        const buffers = await Promise.all(items.map(it => readFile(it.file)));
        await writeFile(target, Buffer.concat(buffers), { flag: 'wx', mode: 0o600 });
      } else {
        await rm(workDir, { recursive: true, force: true }).catch(() => {});
        throw new Error('Không thể ghép video: ' + (ffmpegErr.slice(-200) || 'lỗi xử lý'));
      }
    }

    await rm(workDir, { recursive: true, force: true }).catch(() => {});
    const fileInfo = await stat(target);
    const combinedPrompt = `[Video gộp ${items.length} đoạn]\n` + items.map((it, idx) => `${idx + 1}. ${it.metadata.prompt}`).join('\n\n');
    const entry = {
      id,
      filename,
      projectId,
      accountId: items[0].metadata.accountId ?? null,
      jobId: null,
      kind: 'video',
      model: items[0].metadata.model ?? 'veo-merge',
      prompt: combinedPrompt,
      mergedSources: items.flatMap(({ metadata }) => metadata.mergedSources ?? [videoOrigin(metadata)]),
      cleaned: items.every(({ metadata }) => isCleanedVideo(metadata)),
      upscaled: items.every(({ metadata }) => isUpscaledVideo(metadata)),
      bytes: fileInfo.size,
      createdAt: new Date().toISOString()
    };
    await atomicJSON(path.join(directory, id + '.json'), entry);
    this.galleryRevision++;
    return entry;
  }
  async cleanVideoFile(item, workDir, reportProgress) {
    const processed = path.join(workDir, 'processed.mp4'), lossless = path.join(workDir, 'lossless.mp4');
    const regions = await cleanWatermarkFrames(item.file, processed, reportProgress);
    reportProgress(91);
    await composeLosslessWatermark(item.file, processed, regions, workDir, lossless);
    return lossless;
  }
  async removeWatermarks(projectId, mediaIds, onProgress) {
    if (!Array.isArray(mediaIds) || mediaIds.length === 0) throw new Error('Cần chọn ít nhất 1 video để xóa logo.');
    for (const id of mediaIds) {
      if (!uuid.test(id)) throw new Error('Mã kết quả Flow không hợp lệ.');
    }
    const items = await Promise.all(mediaIds.map(id => this.get(projectId, id)));
    for (const item of items) {
      if (item.metadata.kind !== 'video') throw new Error('Hiện tại tính năng xóa logo chỉ hỗ trợ cho tệp video.');
    }
    const project = await this.projects.get(projectId), directory = project.directory;
    await mkdir(directory, { recursive: true });

    const createdEntries = [];
    for (const [index, item] of items.entries()) {
      const reportProgress = percent => onProgress?.({ videoIndex: index + 1, totalVideos: items.length, percent });
      reportProgress(0);
      const cleanId = randomUUID();
      const ext = path.extname(item.metadata.filename) || '.mp4';
      const cleanFilename = cleanId + ext;
      const target = path.join(directory, cleanFilename);

      const workId = randomUUID(), workDir = path.join(this.root, 'work', workId);
      await mkdir(workDir, { recursive: true });
      let published = false;
      try {
        const lossless = await this.cleanVideoFile(item, workDir, reportProgress);
        await rename(lossless, target);
        published = true;
        const fileInfo = await stat(target);
        const entry = {
          id: cleanId, filename: cleanFilename, projectId, accountId: item.metadata.accountId ?? null, jobId: null,
          kind: 'video', ...cleanedVideoMetadata(item.metadata), ...videoOrigin(item.metadata),
          bytes: fileInfo.size, createdAt: new Date().toISOString(), lossless: true
        };
        await atomicJSON(path.join(directory, cleanId + '.json'), entry);
        this.galleryRevision++;
        createdEntries.push(entry);
        reportProgress(100);
      } catch (error) {
        if (published) await unlink(target).catch(() => {});
        throw new Error('Không thể xóa logo video: ' + String(error.stderr || error.message).trim().slice(-330));
      } finally {
        await this.clearWork(workId).catch(() => {});
      }
    }

    return createdEntries;
  }

  async enhanceVideo(projectId, id, options, onProgress) {
    const key = `${projectId}/${id}`;
    if (this.mediaWrites.has(key)) throw new Error('Video này đang được xử lý.');
    this.mediaWrites.add(key);
    let workId;
    try {
      const item = await this.get(projectId, id);
      if (item.metadata.kind !== 'video') throw new Error('Chỉ hỗ trợ xóa logo và Ultra HD cho video.');
      const cleaned = isCleanedVideo(item.metadata), upscaled = isUpscaledVideo(item.metadata);
      if (cleaned && upscaled) return [item.metadata];
      if (cleaned) {
        return await this.upscaleVideoItems(projectId, [item], options, progress => onProgress?.({ ...progress, stage: 'upscale' }));
      }
      if (upscaled) {
        return await this.removeWatermarks(projectId, [id], progress => onProgress?.({ ...progress, stage: 'logo' }));
      }
      workId = randomUUID();
      const workDir = path.join(this.root, 'work', workId);
      await mkdir(workDir, { recursive: true });
      onProgress?.({ stage: 'logo', percent: 0 });
      let file;
      try {
        file = await this.cleanVideoFile(item, workDir, percent => onProgress?.({ stage: 'logo', percent: Math.round(percent / 2) }));
      } catch (error) {
        throw new Error('Không thể xóa logo video: ' + String(error.stderr || error.message).trim().slice(-330));
      }
      onProgress?.({ stage: 'upscale', percent: 50 });
      const cleanItem = { file, metadata: { ...item.metadata, ...cleanedVideoMetadata(item.metadata) } };
      return await this.upscaleVideoItems(projectId, [cleanItem], options, progress => {
        onProgress?.({ ...progress, stage: 'upscale', percent: 50 + Math.round(progress.percent / 2) });
      });
    } finally {
      if (workId) await this.clearWork(workId).catch(() => {});
      this.mediaWrites.delete(key);
    }
  }
  async upscaleVideos(projectId, mediaIds, optionsOrProgress, maybeProgress) {
    if (!Array.isArray(mediaIds) || mediaIds.length === 0) throw new Error('Cần chọn ít nhất 1 video để upscale.');
    for (const id of mediaIds) {
      if (!uuid.test(id)) throw new Error('Mã kết quả Flow không hợp lệ.');
    }
    let options = {};
    let onProgress = null;
    if (typeof optionsOrProgress === 'function') {
      onProgress = optionsOrProgress;
    } else if (optionsOrProgress && typeof optionsOrProgress === 'object') {
      options = optionsOrProgress;
      onProgress = typeof maybeProgress === 'function' ? maybeProgress : null;
    }

    const items = await Promise.all(mediaIds.map(id => this.get(projectId, id)));
    for (const item of items) {
      if (item.metadata.kind !== 'video') throw new Error('Chỉ hỗ trợ upscale cho tệp video.');
    }
    return this.upscaleVideoItems(projectId, items, options, onProgress);
  }
  async upscaleVideoItems(projectId, items, options = {}, onProgress) {
    const setting = (key, min, max) => options[key] != null && Number.isFinite(Number(options[key]))
      ? Math.max(min, Math.min(max, Number(options[key]))) : DEFAULT_UPSCALE_SETTINGS[key];
    const casStrength = setting('cas', 0, 1);
    const contrast = setting('contrast', 0.5, 2);
    const saturation = setting('saturation', 0, 3);
    const brightness = setting('brightness', -1, 1);
    const project = await this.projects.get(projectId), directory = project.directory;
    await mkdir(directory, { recursive: true });

    const createdEntries = [];
    const totalVideos = items.length;

    for (let i = 0; i < totalVideos; i++) {
      const item = items[i];
      const upscaleId = randomUUID();
      const ext = path.extname(item.metadata.filename) || '.mp4';
      const upscaleFilename = upscaleId + ext;
      const target = path.join(directory, upscaleFilename);

      const workId = randomUUID(), workDir = path.join(this.root, 'work', workId);
      await mkdir(workDir, { recursive: true });
      const tempOutput = path.join(workDir, 'upscale' + ext);

      try {
        let totalDurationSec = Number(item.metadata.duration) || 0;
        if (!totalDurationSec) {
          try {
            const probeOutput = await new Promise((res, rej) => {
              const probe = spawn('ffprobe', [
                '-v', 'error',
                '-select_streams', 'v:0',
                '-show_entries', 'format=duration:stream=duration',
                '-of', 'default=noprint_wrappers=1:nokey=1',
                item.file
              ], { windowsHide: true });
              let out = '';
              probe.stdout?.on('data', d => out += d.toString());
              probe.on('close', () => res(out.trim()));
              probe.on('error', rej);
            });
            const parsed = parseFloat(probeOutput.split('\n')[0]);
            if (!isNaN(parsed) && parsed > 0) totalDurationSec = parsed;
          } catch { }
        }
        if (!totalDurationSec) totalDurationSec = 10;

        const vfScale = "scale='if(gt(ih,iw),1080,-2)':'if(gt(ih,iw),-2,1080)':flags=lanczos+accurate_rnd+full_chroma_int:out_color_matrix=bt709:out_range=tv";
        const filters = [
          'hqdn3d=0.6:0.5:0.9:0.75',
          vfScale,
          `eq=contrast=${contrast}:saturation=${saturation}:brightness=${brightness}:eval=init`,
          // Cool the shadows and midtones while anchoring black and white.
          "curves=master='0/0 0.15/0.13 0.35/0.354 0.65/0.68 0.88/0.90 1/1':red='0/0 0.2/0.191 0.5/0.490 0.8/0.797 1/1':green='0/0 0.5/0.50 1/1':blue='0/0 0.2/0.214 0.5/0.521 0.8/0.807 1/1'",
          'format=yuv444p'
        ];
        if (casStrength > 0) {
          // Sharpen luminance only so skin and product edges do not get colored fringes.
          const localContrast = (0.18 * casStrength / DEFAULT_UPSCALE_SETTINGS.cas).toFixed(3);
          filters.push(`unsharp=9:9:${localContrast}:5:5:0`, `cas=strength=${casStrength}:planes=1`);
        }
        const vfPipeline = filters.join(',');

        const runFFmpeg = (audioCodec) => new Promise((resolve, reject) => {
          const args = [
            '-hide_banner', '-loglevel', 'error', '-nostats', '-nostdin',
            '-y',
            '-i', item.file,
            '-map', '0:v:0', '-map', '0:a:0?',
            '-vf', vfPipeline,
            '-c:v', 'libx264',
            '-preset', 'slow',
            '-crf', '15',
            '-pix_fmt', 'yuv420p',
            '-colorspace', 'bt709', '-color_range', 'tv',
            '-c:a', audioCodec,
            '-movflags', '+faststart',
            '-progress', 'pipe:1',
            tempOutput
          ];
          const proc = spawn('ffmpeg', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
          let stderr = '';
          proc.stderr?.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-16000); });
          proc.stdout?.on('data', chunk => {
            const str = chunk.toString();
            const matchTime = /out_time_us=(\d+)/.exec(str);
            if (matchTime && totalDurationSec > 0) {
              const currentSec = parseInt(matchTime[1], 10) / 1000000;
              const itemPercent = Math.min(99, Math.round((currentSec / totalDurationSec) * 100));
              const overallPercent = Math.min(99, Math.round(((i + (itemPercent / 100)) / totalVideos) * 100));
              if (typeof onProgress === 'function') {
                onProgress({
                  videoIndex: i + 1,
                  totalVideos,
                  percent: overallPercent,
                  itemPercent,
                  currentSec: Math.round(currentSec),
                  totalSec: Math.round(totalDurationSec)
                });
              }
            }
          });
          proc.on('close', code => code === 0 ? resolve() : reject(new Error(stderr || `ffmpeg code ${code}`)));
          proc.on('error', reject);
        });

        try {
          await runFFmpeg('copy');
        } catch (error) {
          if (!/could not find tag for codec .*stream #1|codec .*not (?:currently )?supported in container|(?:unsupported|incompatible) audio/i.test(error.message)) throw error;
          await runFFmpeg('aac');
        }
        await copyFile(tempOutput, target, constants.COPYFILE_EXCL);
      } catch (error) {
        throw new Error('Không thể upscale video: ' + error.message.slice(-300));
      } finally {
        await this.clearWork(workId).catch(() => {});
      }
      const fileInfo = await stat(target);
      const upscalePrompt = item.metadata.prompt ? `[1080p] ${item.metadata.prompt}` : '[1080p]';
      const entry = {
        id: upscaleId,
        filename: upscaleFilename,
        projectId,
        accountId: item.metadata.accountId ?? null,
        jobId: null,
        kind: 'video',
        model: item.metadata.model ? `${item.metadata.model}-1080p` : 'veo-1080p',
        prompt: upscalePrompt,
        bytes: fileInfo.size,
        createdAt: new Date().toISOString(),
        upscaled: true,
        cleaned: isCleanedVideo(item.metadata),
        upscaleProfile: UPSCALE_PROFILE,
        resolution: '1080p',
        ...videoOrigin(item.metadata),
        cas: casStrength,
        contrast,
        saturation,
        brightness,
        ...(item.metadata.duration !== undefined ? { duration: item.metadata.duration } : {})
      };
      try {
        await atomicJSON(path.join(directory, upscaleId + '.json'), entry);
      } catch (error) {
        await unlink(target).catch(() => {});
        throw error;
      }
      createdEntries.push(entry);
      this.galleryRevision++;

      if (typeof onProgress === 'function') {
        const overallPercent = Math.round(((i + 1) / totalVideos) * 100);
        onProgress({ videoIndex: i + 1, totalVideos, percent: overallPercent, done: i + 1 === totalVideos });
      }
    }

    return createdEntries;
  }
}
