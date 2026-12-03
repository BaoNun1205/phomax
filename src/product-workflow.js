import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { buildBotPayload, decodeMessageImages } from './bots.js';
import { imageExtension, validateImageInput } from './protocol.js';
import { isFlowVideoDownloadError, validatePrompts } from '../public/compose.js';
import { runImageBatch } from './image-jobs.js';
import { defaultSalesChannel, salesChannels } from '../public/sales-channels.js';
import { bindImagePrompt, completeSalesVideoScript, kolBackgroundGuidance, kolOutfitGuidance, priceVoice, readSalesVideoItems, refreshSalesVideoShots, refreshSavedSalesVideoPrompts, salesPayload, validateSalesKolImageId, validateSalesVideoPrompt, videoReferences, withKolAppearance, withKolBackground, withProductScale, withSalesVideoScale, withSalesVideoTexture, withSalesVideoTimecodes } from './tiktok-sales.js';
import { restoreReviewedVideo, validateFlowInput } from './flow-media.js';
import { FlowGeneration } from './flow-generation.js';
import { readVisualFilter, visualFilterPayload } from './sales-visual-filter.js';
import { textureDescription, textureReviewNotice } from './sales-texture.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function checkId(id) { if (typeof id !== 'string' || !uuid.test(id)) throw new Error('Mã bộ sản phẩm không hợp lệ.'); return id; }
const timestamp = () => new Date().toISOString();
export const queuedSalesPreparation = product => ['queuedPreparation', 'queuedImages', 'queuedVideoPrompts'].includes(product.status);
export const runningProduct = product => queuedSalesPreparation(product) || ['writing', 'generating', 'writingVideos', 'queuedVideos', 'generatingVideos'].includes(product.status);
export const needsSalesImages = product => product.completed < 7 || product.items.some(item => item.revision);
export const needsSalesImagePrompts = product => !product.items.length || product.items.some(item => item.revision && !item.revision.rewritten);
const imageReviewStage = 'Đã lưu đủ 7 ảnh. Xem và chỉnh ảnh, sau đó bấm Tiếp theo để viết 3 prompt video.';

function selectedSalesVideos(product, index) {
  return index === undefined ? product.videos.filter(video => video.status !== 'success') : [product.videos[index]].filter(Boolean);
}

function retryVideoIndex(product, index) {
  return index ?? (product.videos.every(video => video.status === 'success') ? product.videoQueue?.index : undefined);
}

function videoReferenceFiles(product, video) {
  return video.references.map(index => product.items[index - 1]?.filename);
}

function changedVideoReferences(product, video) {
  return videoReferenceFiles(product, video).flatMap((file, index) => file === video.referenceFiles?.[index] ? [] : [index + 1]);
}

function needsImageReferenceCheck(product, videos) {
  return videos.some(video => video.references.some(index => {
    const item = product.items[index - 1];
    return item?.filename && (item.textureCheck?.filename !== item.filename || item.handScaleCheck?.filename !== item.filename);
  }));
}

function checkSalesImageReferences(product, videos) {
  const reasons = [...new Set(videos.flatMap(video => video.references))].flatMap(index => {
    const item = product.items[index - 1];
    if (!item?.filename) return [];
    const texture = item.textureCheck;
    const scale = item.handScaleCheck;
    const issues = [
      texture?.filename === item.filename && texture.status === 'mismatch' && textureReviewNotice(texture),
      scale?.filename === item.filename && scale.warning
    ].filter(Boolean);
    return issues.length ? [`Ảnh ${index}: ${issues.join(' · ')}`] : [];
  });
  if (reasons.length) {
    throw new Error(`${reasons.join('. ')}. Hãy chỉnh ảnh trước khi tạo video tương ứng.`);
  }
}

export function needsSalesVideoScript(product, index) {
  const videos = selectedSalesVideos(product, retryVideoIndex(product, index));
  return !product.videos.length || needsImageReferenceCheck(product, videos) || videos.some(video => changedVideoReferences(product, video).length);
}

export function parseProductPrice(value) {
  let text = String(value ?? '').trim().replace(/(?:vnd|đ|₫)$/iu, '').trim(), price;
  if (/^\d+(?:[.,]\d+)?\s*k$/iu.test(text)) price = Number(text.replace(/k$/iu, '').trim().replace(',', '.')) * 1000;
  else if (/^\d{1,3}(?:[.,]\d{3})+$/u.test(text)) price = Number(text.replace(/[.,]/g, ''));
  else if (/^\d+$/u.test(text)) price = Number(text);
  if (!Number.isSafeInteger(price) || price <= 0 || price > 1_000_000_000_000) throw new Error('Nhập giá bán hợp lệ, ví dụ 50000, 50.000đ hoặc 50k.');
  return price;
}

function productDescription(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 20000) throw new Error('Mô tả sản phẩm từ 1 đến 20.000 ký tự.');
  return value.trim();
}

function nameFromDescription(description) {
  return description.split(/\r?\n/u, 1)[0].slice(0, 80).trim();
}

function productBackground(value) {
  if (value === undefined) return 'default';
  if (!['default', 'product', 'factory'].includes(value)) throw new Error('Chọn nền livestream, nền theo sản phẩm hoặc kho xưởng sản xuất cho KOL.');
  return value;
}

function productTemplateIndex(value) {
  if (!Number.isInteger(value) || value < 1 || value > 15) throw new Error('Chọn một mẫu video từ 1 đến 15.');
  return value;
}

function productChannel(value = defaultSalesChannel) {
  if (!salesChannels.some(channel => channel.id === value)) throw new Error('Chọn kênh KOL Review hợp lệ.');
  return value;
}

export function validateProductInput(value) {
  checkId(value?.requestId);
  if (value.settings === undefined) checkId(value.botId);
  else productTemplateIndex(value.templateIndex);
  const background = productBackground(value.background);
  const description = productDescription(value.description);
  const name = value.name === undefined ? nameFromDescription(description) : value.name;
  if (typeof name !== 'string' || !name.trim() || name.length > 80) throw new Error('Tên sản phẩm từ 1 đến 80 ký tự.');
  if (!Array.isArray(value.images) || !value.images.length) throw new Error('Thêm ít nhất một ảnh sản phẩm.');
  decodeMessageImages(value.images, 7);
  const tet = typeof value.tet === 'boolean' ? value.tet : /(?:^|\s)Tết[.!]?\s*$/iu.test(value.description);
  const input = { requestId: value.requestId, botId: value.botId, name: name.trim(), description, price: parseProductPrice(value.price), tet, images: value.images };
  if (value.channelId !== undefined) input.channelId = productChannel(value.channelId);
  if (background !== 'default') input.background = background;
  return value.settings === undefined ? input : { ...input, settings: value.settings, templateIndex: value.templateIndex, kolImageId: validateSalesKolImageId(value.kolImageId) };
}

export function parseProductPlan(text, references, referenceLock = '', templates) {
  let data;
  try { data = JSON.parse(text.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```\s*$/iu, '$1')); }
  catch { throw new Error('Kịch bản chưa đúng định dạng dữ liệu. Chưa gửi yêu cầu tạo ảnh; câu trả lời đã được lưu.'); }
  if (!Array.isArray(data?.imagePrompts) || data.imagePrompts.length !== 7) throw new Error('Kịch bản phải có đúng 7 prompt ảnh. Chưa tạo ảnh.');
  const imagePrompts = data.imagePrompts.map((item, index) => {
    if (item?.index !== index + 1 || typeof item.title !== 'string' || !item.title.trim() || item.title.length > 150) throw new Error('Thứ tự hoặc tên của 7 prompt ảnh không hợp lệ.');
    const prompt = validatePrompts([item.prompt])[0];
    const { referenceIds } = bindImagePrompt(prompt, references, `Cảnh ${index + 1}`, referenceLock);
    return { index: index + 1, title: item.title.trim(), prompt, referenceIds };
  });
  validatePrompts(imagePrompts.map(item => item.prompt));
  const videoTemplates = templates ?? data.videoTemplates;
  if (!Array.isArray(videoTemplates) || videoTemplates.length !== 15 || videoTemplates.some((item, index) => item?.index !== index + 1 || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 250)) throw new Error('Kịch bản thiếu danh sách 15 tên mẫu video theo hướng dẫn hiện tại.');
  return { imagePrompts, videoTemplates: videoTemplates.map(({ index, name }) => ({ index, name: name.trim() })) };
}

function checkVisualReferences(product, ids, scene) {
  if (ids.length !== scene.references.length ||
      ids.some((id, index) => id !== product.references[scene.references[index] - 1].id)) {
    throw new Error(`Cảnh ${scene.index} chưa dùng đúng ảnh nguồn đã chọn cho biến thể. Hãy bấm Tiếp tục để viết lại.`);
  }
}

const automationInstructions = `LUỒNG TỰ ĐỘNG — LƯỢT 1, CHỈ SOẠN KỊCH BẢN ẢNH.
Đọc và tuân thủ toàn bộ hướng dẫn bot và các file nguồn hiện tại. Giá trong tin nhắn là giá lưu cho lượt 2, không phải yêu cầu viết video. Không trực tiếp gọi công cụ tạo ảnh/video.
Chỉ thay lớp đóng gói kết quả để ứng dụng tiếp nhận: trả một đối tượng JSON thuần, không khối mã, không lời dẫn, theo cấu trúc {"imagePrompts":[{"index":1,"title":"KOL cầm sản phẩm","prompt":"Toàn bộ nội dung prompt, đủ A–F"}],"videoTemplates":[{"index":1,"name":"Tên mẫu nguyên văn"}]}.
imagePrompts có đúng 7 mục index 1–7 theo đúng thứ tự bảy cảnh trong Master. Mỗi prompt là chuỗi độc lập đủ A. đến F., giữ nguyên văn khóa tham chiếu của Master trong B. Viết danh sách số ảnh sản phẩm ngay sau “Ảnh tham chiếu bắt buộc:”, kết thúc bằng dấu chấm rồi mới mô tả vai trò. Mọi lời gọi ẢNH kèm số trong prompt phải thuộc danh sách này và dùng số theo thứ tự ảnh sản phẩm đầu vào. Không rút gọn, dùng dấu ba chấm hoặc bỏ mục.
videoTemplates có đúng 15 mục index 1–15, chỉ chứa tên nguyên văn từ file danh sách mới; không viết prompt video. Tuân thủ lựa chọn nền thường/Tết trong tin nhắn. Quy tắc nội dung và nguồn giữ nguyên; JSON chỉ thay cho khung Copy, ứng dụng sẽ hiển thị lại thành khung riêng.`;

export class ProductWorkflow {
  constructor(directory, { bots, projects, botReply, connect, flowMedia, flowAccounts, flowBrowser, enqueueVideos, getScriptSession }) {
    this.root = path.join(directory, '.data', 'products');
    Object.assign(this, { bots, projects, botReply, connect, flowMedia, flowAccounts, flowBrowser, enqueueVideos, getScriptSession });
    this.active = null;
    this.promptActive = null;
    this.pendingPrompt = Promise.resolve();
    this.pendingTemplates = Promise.resolve();
  }
  channelTemplates(product) {
    const result = this.pendingTemplates.then(async () => {
      const file = path.join(this.root, '..', 'sales-channel-templates.json');
      let channels;
      let changed = false;
      try { channels = JSON.parse(await readFile(file, 'utf8')); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        channels = {};
        changed = true;
        for (const saved of await this.list()) {
          if (!saved.template?.index) continue;
          const channelId = productChannel(saved.channelId);
          const selectedAt = saved.templateSelectedAt ?? saved.createdAt;
          if (!channels[channelId] || channels[channelId].selectedAt < selectedAt) channels[channelId] = {
            templateIndex: saved.template.index, productId: saved.id,
            selectedAt
          };
        }
      }
      if (product?.template?.index) {
        const channelId = productChannel(product.channelId);
        const selectedAt = product.templateSelectedAt ?? product.createdAt;
        if (!channels[channelId] || channels[channelId].selectedAt < selectedAt ||
            channels[channelId].selectedAt === selectedAt && channels[channelId].productId !== product.id) {
          channels[channelId] = { templateIndex: product.template.index, productId: product.id, selectedAt };
          changed = true;
        }
      }
      if (!changed) return channels;
      await mkdir(path.dirname(file), { recursive: true });
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify(channels, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        await rename(temporary, file);
      } finally { await rm(temporary, { force: true }); }
      return channels;
    });
    this.pendingTemplates = result.catch(() => {});
    return result;
  }
  folder(id) { return path.join(this.root, checkId(id)); }
  async get(id) {
    const product = JSON.parse(await readFile(path.join(this.folder(id), 'product.json'), 'utf8'));
    if (product.id !== id || !Array.isArray(product.items)) throw new Error('Dữ liệu bộ sản phẩm không hợp lệ.');
    if (product.settings) {
      refreshSavedSalesVideoPrompts(product);
      const restored = product.videos?.filter(restoreReviewedVideo);
      if (restored?.length && product.status === 'partial' && !product.error) {
        const completed = product.videos.filter(video => video.status === 'success').length;
        if (completed === 3 && !needsSalesImages(product)) {
          product.status = 'success';
          product.stage = 'Đã hoàn tất 7 ảnh và 3 video.';
          delete product.videoQueue;
        } else {
          product.stage = `Đã lưu ${completed}/3 video.`;
        }
      }
    }
    product.channelId = productChannel(product.channelId);
    return product;
  }
  async save(product) {
    product.updatedAt = timestamp();
    const file = path.join(this.folder(product.id), 'product.json'), temporary = file + '.' + randomUUID() + '.tmp';
    await mkdir(path.dirname(file), { recursive: true });
    try {
      await writeFile(temporary, JSON.stringify(product, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      for (let attempt = 0; ; attempt++) {
        try { await rename(temporary, file); break; }
        catch (error) {
          if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 4) throw error;
          await delay(50 * (attempt + 1));
        }
      }
    }
    finally { await rm(temporary, { force: true }); }
  }
  async saveWithReferences(product, images, replaced = []) {
    const folder = this.folder(product.id);
    const obsolete = replaced.map(file => path.join(folder, checkId(file.id)));
    const written = [];
    await mkdir(folder, { recursive: true });
    try {
      for (const { file, bytes } of images) {
        const filename = path.join(folder, checkId(file.id));
        await writeFile(filename, bytes, { flag: 'wx', mode: 0o600 });
        written.push(filename);
      }
      await this.save(product);
    } catch (error) {
      await Promise.allSettled(written.map(filename => rm(filename, { force: true })));
      throw error;
    }
    await Promise.allSettled(obsolete.map(filename => rm(filename, { force: true })));
  }
  async saveDraft(id, value) {
    const description = productDescription(value?.description);
    const background = productBackground(value.background);
    const templateIndex = productTemplateIndex(value.templateIndex ?? 1);
    const kolImageId = validateSalesKolImageId(value.kolImageId);
    const price = value.price ?? '';
    if (typeof price !== 'string' || price.length > 30) throw new Error('Giá bán tối đa 30 ký tự.');
    const old = await this.get(id).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (old && old.status !== 'draft') throw new Error('Bộ này đã bắt đầu tạo nội dung.');
    const images = decodeMessageImages(value.images, 7);
    const previousReferences = old?.references ?? [];
    const product = {
      id, name: nameFromDescription(description), description, price, templateIndex, background, tet: value.tet === true,
      channelId: productChannel(value.channelId ?? old?.channelId),
      kolImageId: kolImageId === undefined ? old?.kolImageId : kolImageId,
      createdAt: old?.createdAt ?? timestamp(), status: 'draft', stage: 'Đã lưu bản nháp.',
      references: value.images === undefined ? previousReferences : images.map(image => image.file), items: [], videos: [], total: 7, completed: 0
    };
    await this.saveWithReferences(product, images, value.images === undefined ? [] : previousReferences);
    return product;
  }
  async list(botId) {
    const names = await readdir(this.root).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    const records = await Promise.all(names.filter(name => uuid.test(name)).map(async id => {
      try { return await this.get(id); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    }));
    return records.filter(product => product && (!botId || product.botId === botId)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async existing(input) {
    const product = await this.get(input.requestId).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (product && product.status !== 'draft' && product.inputHash !== createHash('sha256').update(JSON.stringify(input)).digest('hex')) throw new Error('Yêu cầu này đã được dùng cho sản phẩm khác. Hãy bắt đầu bộ mới.');
    return product;
  }
  async references(product) {
    return Promise.all(product.references.map(image => this.readReference(product, image)));
  }
  async readReference(product, image) {
    const bytes = await readFile(path.join(this.folder(product.id), checkId(image.id)));
    return { name: image.name, dataUrl: `data:${image.mime};base64,${bytes.toString('base64')}` };
  }
  async kolImage(product) {
    return product.kolReference ? this.readReference(product, product.kolReference) : null;
  }
  async readGeneratedImage(product, directory, index) {
    const filename = product.items[index - 1]?.filename;
    if (!/^[0-9a-f-]{36}\.(png|jpg|webp)$/.test(filename ?? '')) throw new Error(`Cần ảnh kết quả số ${index} để tạo video.`);
    const bytes = await readFile(path.join(directory, filename));
    const extension = imageExtension(bytes);
    return `data:image/${extension === 'jpg' ? 'jpeg' : extension};base64,${bytes.toString('base64')}`;
  }
  async remove(product) {
    if (runningProduct(product)) throw new Error('Chờ hoặc dừng tác vụ trước khi xóa bộ sản phẩm.');
    const root = path.resolve(this.root), target = path.resolve(this.folder(product.id));
    const info = await lstat(target);
    if (path.dirname(target) !== root || path.basename(target) !== product.id || !info.isDirectory() ||
        info.isSymbolicLink() || path.relative(root, await realpath(target)) !== product.id) {
      throw new Error('Thư mục bộ sản phẩm không hợp lệ hoặc là liên kết.');
    }
    const others = (await this.list()).filter(entry => entry.id !== product.id);
    for (const [store, field] of [[this.projects, 'projectId'], [this.flowMedia.projects, 'flowProjectId']]) {
      const id = product[field];
      if (id == null) continue;
      checkId(id);
      const project = await store.get(id).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
      if ((project?.productId && project.productId !== product.id) || others.some(entry => entry[field] === id)) {
        throw new Error('Dự án ảnh hoặc video đang thuộc một bộ sản phẩm khác.');
      }
    }
    if (product.flowProjectId) await this.flowMedia.removeProject(product.flowProjectId, { allowMissing: true });
    if (product.projectId) {
      await this.projects.remove(product.projectId).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
    await rm(target, { recursive: true, maxRetries: 3 });
  }
  async recover(products) {
    for (const product of products) {
      if (!runningProduct(product) || queuedSalesPreparation(product) || product.status === 'queuedVideos') continue;
      product.status = 'interrupted'; product.stage = 'Tác vụ bị gián đoạn khi máy chủ khởi động lại.';
      product.error = 'Ảnh và video đã lưu vẫn có trong bộ. Hãy kiểm tra kết quả của mục bị gián đoạn trước khi tiếp tục.';
      for (const item of product.items) {
        if (item.status === 'running') {
          const project = await this.projects.get(product.projectId).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
          const filenames = project ? await readdir(project.directory).catch(error => { if (error.code === 'ENOENT') return []; throw error; }) : [];
          const filename = filenames.find(name => ['png', 'jpg', 'webp'].some(extension => name === `${item.id}.${extension}`));
          Object.assign(item, filename ? { status: 'success', filename } : { status: 'interrupted', error: product.error });
          if (filename && item.revision?.rewritten) {
            item.appliedRevision = item.revision.request;
            delete item.revision;
          }
        } else if (item.status === 'pending') item.status = 'skipped';
      }
      product.completed = product.items.filter(item => item.status === 'success').length;
      if (product.flowJobId) {
        const job = await this.flowMedia.job(product.flowJobId).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
        for (const item of product.videos ?? []) {
          if (item.status !== 'running' && item.status !== 'pending') continue;
          const result = job?.items.find(candidate => candidate.index === item.flowIndex);
          if (result?.media?.[0]) {
            item.media = result.media[0];
            item.status = 'success';
          }
          else item.status = item.status === 'running' ? 'interrupted' : 'skipped';
        }
      }
      await this.save(product);
      if (product.turnId) await this.bots.finishTurn(product.botId, product.turnId, { status: product.script ? 'success' : 'error', ...(product.script ? {} : { error: product.error }) }).catch(() => {});
    }
  }
  launch(product, run, { promptPreparation = false } = {}) {
    const controller = new AbortController(), handle = { product, controller, done: null };
    const slot = promptPreparation ? 'promptActive' : 'active';
    this[slot] = handle;
    handle.done = Promise.resolve().then(() => run(controller.signal)).catch(async error => {
      product.status = controller.signal.aborted ? 'cancelled' : 'error';
      product.error = String(error.message ?? 'Chưa hoàn tất bộ sản phẩm.').slice(0, 700); product.stage = 'Đã dừng quy trình.';
      await this.save(product);
    }).finally(() => {
      if (this[slot] === handle) this[slot] = null;
    });
    return product;
  }
  async create(input, sessions) {
    const existing = await this.existing(input); if (existing) return existing;
    const bot = await this.bots.get(input.botId);
    if (!bot.instructions.trim() || !bot.files.length) throw new Error('Bot cần hướng dẫn và các file nguồn hiện tại trước khi tự động viết kịch bản.');
    const conversation = await this.bots.createConversation(bot.id);
    const message = `LƯỢT 1 — SẢN PHẨM MỚI\nTên sản phẩm: ${input.name}\nMô tả: ${input.description}\nCó ${input.images.length} ảnh sản phẩm đầu vào theo thứ tự đính kèm. Chỉ viết 7 prompt ảnh và liệt kê 15 tên mẫu; lưu giá để dùng lượt 2.\nGiá bán:\n${input.price}đ${input.tet ? '\nTết' : ''}`;
    const payload = await buildBotPayload(this.bots, bot.id, message, input.images, conversation.id);
    payload.instructions += '\n\n' + automationInstructions;
    if (input.background) payload.instructions += kolBackgroundGuidance(input);
    payload.instructions += kolOutfitGuidance;
    const documents = payload.input[0].content.filter(part => part.type === 'input_text').slice(0, -1).map(part => part.text);
    const referenceLock = documents.join('\n').match(/["“](Sử dụng ảnh sản phẩm tham chiếu[^"”]+)["”]/u)?.[1] ?? '';
    const project = await this.projects.create(input.name, input.requestId);
    const product = { id: input.requestId, inputHash: createHash('sha256').update(JSON.stringify(input)).digest('hex'), botId: bot.id, conversationId: conversation.id, projectId: project.id, name: input.name, description: input.description, price: input.price, tet: input.tet, background: input.background, createdAt: timestamp(), status: 'writing', stage: 'Đang viết 7 prompt bằng hướng dẫn hiện tại…', references: [], items: [], total: 7, completed: 0, source: { botName: bot.name, instructions: bot.instructions, files: bot.files, documents }, referenceLock };
    await mkdir(this.folder(product.id), { recursive: true });
    for (const image of decodeMessageImages(input.images, 7)) {
      await writeFile(path.join(this.folder(product.id), image.file.id), image.bytes, { flag: 'wx', mode: 0o600 });
      product.references.push(image.file);
    }
    const turn = await this.bots.startTurn(bot.id, message, input.images, conversation.id); product.turnId = turn.id;
    await this.save(product);
    return this.launch(product, async signal => {
      let answer;
      try {
        const result = await this.botReply(sessions.codex.token, payload, signal, () => {}, undefined, sessions.codex.accountId);
        signal.throwIfAborted(); product.rawScript = result.text;
        await this.save(product);
        const plan = parseProductPlan(result.text, product.references, referenceLock);
        if (product.background) plan.imagePrompts[0].prompt = withKolBackground(plan.imagePrompts[0].prompt, product);
        answer = plan.imagePrompts.map(item => '```\n' + item.prompt + '\n```').join('\n\n') + '\n\n' + plan.videoTemplates.map(item => `${item.index}. ${item.name}`).join('\n') + '\n\nChọn mẫu X để tiếp tục viết 3 prompt video; giá đã được lưu.';
        await this.bots.finishTurn(bot.id, turn.id, { assistant: answer, status: 'success', model: result.model, responseId: result.responseId });
        product.script = answer; product.videoTemplates = plan.videoTemplates;
        product.items = plan.imagePrompts.map(item => ({ ...item, id: randomUUID(), referenceCount: item.referenceIds.length, status: 'pending' }));
        await this.generate(product, sessions.image, signal);
      } catch (error) {
        if (!answer) await this.bots.finishTurn(bot.id, turn.id, { assistant: product.rawScript ?? '', status: signal.aborted ? 'cancelled' : 'error', error: String(error.message).includes(sessions.codex.token) ? 'Lỗi kết nối ChatGPT.' : String(error.message).slice(0, 500) });
        if (String(error.message).includes(sessions.codex.token) || String(error.message).includes(sessions.image.token)) throw new Error('Lỗi kết nối ChatGPT. Yêu cầu không tự gửi lại.');
        throw error;
      }
    });
  }
  async createSales(input, guide, settings, kolImage, preparationOrder) {
    const existing = await this.existing(input);
    if (existing && existing.status !== 'draft') { await this.channelTemplates(existing); return existing; }
    const { instructions, master, templateFile, referenceLock, templates } = guide;
    const [kol] = kolImage ? decodeMessageImages([kolImage]) : [];
    const images = decodeMessageImages(input.images, 7);
    const voice = priceVoice(master, templateFile, input.price);
    const project = await this.projects.create(input.name, input.requestId);
    const product = {
      id: input.requestId, inputHash: createHash('sha256').update(JSON.stringify(input)).digest('hex'),
      projectId: project.id, name: input.name, description: input.description, price: input.price, tet: input.tet, background: input.background ?? 'default',
      channelId: productChannel(input.channelId ?? existing?.channelId),
      createdAt: existing?.createdAt ?? timestamp(), settings, template: templates[input.templateIndex - 1], priceVoice: voice,
      templateSelectedAt: timestamp(),
      source: { instructions, master, templateFile }, referenceLock, videoTemplates: templates.map(({ index, name }) => ({ index, name })),
      preparationOrder, kolImageId: kolImage?.id ?? null, status: 'queuedPreparation', stage: 'Đang chờ lượt viết prompt ảnh.',
      references: images.map(image => image.file), items: [], videos: [], total: 7, completed: 0
    };
    if (kol) product.kolReference = kol.file;
    try { await this.saveWithReferences(product, kol ? [...images, kol] : images, existing?.references); }
    catch (error) { await this.projects.remove(project.id).catch(() => {}); throw error; }
    await this.channelTemplates(product);
    return product;
  }

  startSalesImagePrompts(product, getSession) {
    product.status = 'writing'; product.stage = 'Đang chuẩn bị viết prompt ảnh…';
    return this.launch(product, async signal => {
      const session = await getSession();
      await this.writeSalesImagePrompts(product, session, signal);
      signal.throwIfAborted();
      product.status = 'queuedImages'; product.stage = 'Đã viết prompt ảnh. Đang chờ lượt tạo ảnh.';
      await this.save(product);
      signal.throwIfAborted();
    }, { promptPreparation: true });
  }

  askSales(product, session, stage, signal, revisions, reportProgress = true, onlyIndex) {
    return this.queueSalesAnalysis(() => this.writeSalesPrompt(product, session, stage, signal, revisions, reportProgress, onlyIndex));
  }

  queueSalesAnalysis(work) {
    const result = this.pendingPrompt.then(work);
    this.pendingPrompt = result.catch(() => {});
    return result;
  }

  async salesScriptReply(session, signal, payload) {
    signal.throwIfAborted();
    const request = session.codexModel ? { ...payload, model: session.codexModel } : payload;
    try {
      const result = await this.botReply(session.token, request, signal, () => {}, undefined, session.accountId);
      signal.throwIfAborted();
      return result.text;
    } catch (error) {
      if (session.token && String(error.message).includes(session.token)) throw new Error('Không kết nối được dịch vụ phân tích sản phẩm.');
      throw error;
    }
  }

  async readSalesVideoProfile(product, session, signal, originals, generated) {
    originals ??= await this.references(product);
    if (!generated) {
      const { directory } = await this.projects.get(product.projectId);
      generated = await Promise.all(product.items.map(({ index }) => this.readGeneratedImage(product, directory, index)));
    }
    const response = await this.salesScriptReply(session, signal, visualFilterPayload(product, originals, generated));
    const profile = readVisualFilter(response, product, product.items.map(item => item.index), true);
    for (const scene of profile.scenes) {
      const item = product.items[scene.index - 1];
      item.textureCheck = { ...scene.textureCheck, filename: item.filename };
      item.handScaleCheck = { ...scene.handScaleCheck, filename: item.filename };
    }
    return profile;
  }

  async writeSalesPrompt(product, session, stage, signal, revisions, reportProgress, onlyIndex) {
    signal.throwIfAborted();
    const video = stage === 'video';
    if (reportProgress) {
      product.stage = video ? 'Đang phân tích ảnh tham chiếu trước khi viết prompt video…'
        : 'Đang phân tích biến thể và kích thước từ ảnh nguồn…';
      await this.save(product);
    }
    try {
      const ask = input => this.salesScriptReply(session, signal, input);
      const originals = await this.references(product);
      let generated;
      if (video) {
        const { directory } = await this.projects.get(product.projectId);
        generated = await Promise.all(product.items.map(({ index }) => this.readGeneratedImage(product, directory, index)));
      }
      const indices = revisions ? revisions.map(({ index }) => index) : [1, 2, 3, 4, 5, 6, 7];
      const filterRevisions = revisions?.map(({ index, request }) => ({
        index, request,
        references: product.items[index - 1].referenceIds?.map(id => product.references.findIndex(source => source.id === id) + 1)
      }));
      const profile = video ? await this.readSalesVideoProfile(product, session, signal, originals, generated)
        : readVisualFilter(await ask(visualFilterPayload(product, originals, undefined, filterRevisions)), product, indices, false);
      if (reportProgress) {
        const videoLabel = onlyIndex === undefined ? '3 prompt video theo mẫu' : `prompt Video ${onlyIndex}`;
        product.stage = video ? `Đang viết ${videoLabel}…`
          : revisions ? `Đang viết lại prompt cho ${revisions.length} ảnh…` : 'Đang viết 7 prompt ảnh…';
        await this.save(product);
      }
      const text = await ask(salesPayload(product, generated ?? originals, stage, revisions, profile, onlyIndex));
      return video ? await completeSalesVideoScript(text, product, ask, profile, onlyIndex) : { text, profile };
    } catch (error) {
      if (String(error.message).includes(session.token)) throw new Error('Không kết nối được dịch vụ viết kịch bản.');
      throw error;
    }
  }

  async saveImageRevision(product, index, request) {
    const item = product.items[index];
    if (!product.settings || runningProduct(product) || !item?.filename) throw new Error('Dừng quy trình và chọn ảnh đã tạo để chỉnh sửa.');
    if (typeof request !== 'string' || request.length > 2000) throw new Error('Yêu cầu chỉnh ảnh tối đa 2.000 ký tự.');
    request = request.trim();
    if (request) {
      if (item.revision?.request !== request) item.revision = { request };
    } else if (item.revision?.rewritten) {
      throw new Error('Prompt đã được viết lại. Hãy nhập yêu cầu mới hoặc tiếp tục tạo ảnh.');
    } else delete item.revision;
    await this.save(product);
  }

  async rewriteSalesImages(product, session, signal, selected) {
    product.status = 'writing';
    const requests = selected.map(item => ({ index: item.index, prompt: item.prompt, request: item.revision.request }));
    const { text, profile } = await this.askSales(product, session, 'image', signal, requests);
    let revised;
    try { revised = JSON.parse(text.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```\s*$/iu, '$1')).imagePrompts; }
    catch { throw new Error('Kết quả viết lại prompt ảnh chưa đúng định dạng.'); }
    if (!Array.isArray(revised) || revised.length !== selected.length || revised.some((item, index) => item?.index !== selected[index].index)) {
      throw new Error('Kết quả viết lại cần khớp đúng các ảnh đã chọn.');
    }
    const prompts = validatePrompts(revised.map(item => item.prompt));
    const locked = validatePrompts(prompts.map((prompt, index) => withProductScale(prompt, profile.scenes[index].scale)));
    const bindings = locked.map((prompt, index) => bindImagePrompt(prompt, product.references, `Cảnh ${selected[index].index}`, product.referenceLock));
    for (const [index, binding] of bindings.entries()) checkVisualReferences(product, binding.referenceIds, profile.scenes[index]);
    for (const [index, item] of selected.entries()) {
      if (item.filename && !item.previousFilenames?.includes(item.filename)) (item.previousFilenames ??= []).push(item.filename);
      item.prompt = locked[index];
      item.visualScale = profile.scenes[index].scale;
      item.visualPlan = profile.scenes[index];
      item.referenceIds = bindings[index].referenceIds;
      item.referenceCount = item.referenceIds.length + Number(item.index === 1 && Boolean(product.kolReference));
      item.revision.rewritten = true;
      item.status = 'pending';
    }
    product.completed = product.items.filter(item => item.status === 'success').length;
    if (!product.videos.length) delete product.rawVideoScript;
    await this.save(product);
  }

  async writeSalesImagePrompts(product, session, signal) {
    delete product.error;
    if (!product.items.length) {
      product.status = 'writing';
      const { text, profile } = await this.askSales(product, session, 'image', signal);
      product.rawScript = text;
      const plan = parseProductPlan(text, product.references, product.referenceLock, product.videoTemplates);
      for (const [index, item] of plan.imagePrompts.entries()) checkVisualReferences(product, item.referenceIds, profile.scenes[index]);
      const prompts = validatePrompts(plan.imagePrompts.map((item, index) => withProductScale(
        item.index === 1 ? withKolBackground(item.prompt, product) : item.prompt, profile.scenes[index].scale
      )));
      product.items = plan.imagePrompts.map((item, index) => ({
        ...item, prompt: prompts[index], visualScale: profile.scenes[index].scale, visualPlan: profile.scenes[index], id: randomUUID(),
        referenceCount: item.referenceIds.length + Number(item.index === 1 && Boolean(product.kolReference)), status: 'pending'
      }));
      await this.save(product);
    }
    const revisions = product.items.filter(item => item.revision && !item.revision.rewritten);
    if (revisions.length) await this.rewriteSalesImages(product, session, signal, revisions);
  }

  startSalesImages(product, getSession) {
    delete product.preparationOrder;
    delete product.pauseAfterImages;
    product.status = 'generating'; product.stage = 'Đang chuẩn bị lượt tạo ảnh…';
    return this.launch(product, async signal => {
      await this.generateSalesImages(product, getSession(), signal);
    });
  }

  async generateSalesImages(product, session, signal) {
    if (product.completed < 7) {
      for (const item of product.items) if (item.status !== 'success') {
        item.status = 'pending'; item.id = randomUUID(); delete item.error;
      }
      await this.generate(product, session, signal);
      return;
    }
    signal.throwIfAborted();
    product.status = 'paused'; product.stage = imageReviewStage;
    await this.save(product);
  }

  startSalesVideoPrompts(product, getSession) {
    const preparation = product.videoPreparation;
    delete product.videoPreparation;
    delete product.preparationOrder;
    product.status = 'writingVideos';
    product.stage = 'Đang chuẩn bị viết prompt video…';
    return this.launch(product, async signal => {
      const { index, rewrite } = preparation;
      await this.save(product);
      const session = await getSession();
      if (rewrite) await this.rewriteSalesVideoPrompts(product, session, signal, index);
      else await this.prepareVideos(product, session, signal, index);
    }, { promptPreparation: true });
  }

  async prepareVideos(product, session, signal, onlyIndex) {
    signal.throwIfAborted();
    if (!product.videos.length) {
      const { text, prompts } = await this.askSales(product, session, 'video', signal);
      product.rawVideoScript = text;
      product.videos = prompts.map((prompt, index) => {
        const video = { index: index + 1, prompt, references: videoReferences[index], status: 'pending' };
        return { ...video, referenceFiles: videoReferenceFiles(product, video) };
      });
    } else {
      const selected = selectedSalesVideos(product, onlyIndex);
      const stale = selected.map(video => ({ video, changed: changedVideoReferences(product, video) }))
        .filter(({ changed }) => changed.length);
      if (stale.length) {
        const { prompts } = await this.askSales(product, session, 'video', signal);
        for (const { video, changed } of stale) {
          video.prompt = withSalesVideoScale(refreshSalesVideoShots(video.prompt, prompts[video.index - 1], changed), product, video.references);
          video.referenceFiles = videoReferenceFiles(product, video);
        }
      } else if (needsImageReferenceCheck(product, selected)) {
        await this.queueSalesAnalysis(() => this.readSalesVideoProfile(product, session, signal));
      }
    }
    const selected = selectedSalesVideos(product, onlyIndex);
    for (const video of selected) {
      video.prompt = withSalesVideoTexture(withSalesVideoScale(video.prompt, product, video.references), product, video.references);
    }
    checkSalesImageReferences(product, selected);
    signal.throwIfAborted();
    product.flowProjectId ??= (await this.flowMedia.projects.create(product.name, product.id)).id;
    await this.enqueueVideos(product, signal, onlyIndex);
  }

  async refreshSalesFlowInput(product, items, cardIndices, getScriptSession, signal) {
    const { directory } = await this.projects.get(product.projectId);
    const originals = new Map();
    const stale = [];
    const selected = [];
    for (const [position, index] of cardIndices.entries()) {
      if (index === undefined) continue;
      const item = items[position], video = product.videos[index];
      if (!Number.isInteger(index) || !video || item.mode !== 'reference' || item.references.length !== video.references.length) {
        throw new Error('Ảnh tham chiếu KOL Review đã thay đổi. Hãy tải lại dự án trước khi tạo video.');
      }
      for (const [refPosition, source] of video.references.entries()) {
        if (!originals.has(source)) originals.set(source, await this.readGeneratedImage(product, directory, source));
        if (originals.get(source) !== item.references[refPosition]) {
          throw new Error('Ảnh tham chiếu KOL Review đã thay đổi. Hãy tải lại dự án trước khi tạo video.');
        }
      }
      item.salesVideoIndex = video.index;
      item.salesReferenceFiles = videoReferenceFiles(product, video);
      selected.push({ item, video });
      const changed = changedVideoReferences(product, video);
      if (changed.length) stale.push({ item, video, changed });
    }
    const videos = selected.map(({ video }) => video);
    const missingReferenceCheck = needsImageReferenceCheck(product, videos);
    if (stale.length) {
      const { prompts } = await this.askSales(product, await getScriptSession(), 'video', signal, undefined, false);
      for (const { item, video, changed } of stale) {
        item.prompt = withSalesVideoTimecodes(refreshSalesVideoShots(item.prompt, prompts[video.index - 1], changed), item.duration);
      }
    } else if (missingReferenceCheck) {
      const session = await getScriptSession();
      await this.queueSalesAnalysis(() => this.readSalesVideoProfile(product, session, signal));
    }
    signal.throwIfAborted();
    if (selected.length) {
      if (stale.length || missingReferenceCheck) await this.save(product);
      checkSalesImageReferences(product, videos);
      for (const { item, video } of selected) {
        item.prompt = withSalesVideoTexture(withSalesVideoScale(item.prompt, product, video.references), product, video.references);
      }
    }
  }

  salesVideoRewriteTargets(product, onlyIndex) {
    if (!product.settings || needsSalesImages(product) || product.videos.length !== 3) {
      throw new Error('Cần đủ 7 ảnh đã duyệt và 3 prompt hiện có để viết lại.');
    }
    const videos = onlyIndex === undefined ? product.videos : product.videos.filter(video => video.index === onlyIndex);
    if (!videos.length) throw new Error('Video được chọn không có prompt để viết lại.');
    return videos;
  }

  async rewriteSalesVideoPrompts(product, session, signal, onlyIndex) {
    const videos = this.salesVideoRewriteTargets(product, onlyIndex);
    const label = onlyIndex === undefined ? '3 prompt video' : `prompt Video ${onlyIndex}`;
    product.stage = `Đang viết lại ${label}…`;
    const { text, prompts } = await this.askSales(product, session, 'video', signal, undefined, true, onlyIndex);
    if (onlyIndex === undefined) product.rawVideoScript = text;
    else {
      let previous = [];
      try { previous = readSalesVideoItems(product.rawVideoScript) ?? []; } catch {}
      const videoPrompts = Array.isArray(previous) ? previous.filter(item => item?.index !== onlyIndex) : [];
      videoPrompts.push(...readSalesVideoItems(text));
      product.rawVideoScript = JSON.stringify({ videoPrompts });
    }
    videos.forEach((video, index) => {
      video.prompt = prompts[index];
      video.referenceFiles = videoReferenceFiles(product, video);
    });
    product.status = product.videos.every(video => video.status === 'success') ? 'success' : 'partial';
    product.stage = `Đã viết lại ${label}.`;
    await this.save(product);
  }

  async generateVideos(product, flow, signal, onlyIndex) {
    signal.throwIfAborted();
    const selected = selectedSalesVideos(product, onlyIndex);
    if (!selected.length) return;
    if (selected.some(video => changedVideoReferences(product, video).length)) {
      throw new Error('Ảnh tham chiếu đã đổi. Hãy bấm Tiếp tục để cập nhật prompt trước khi tạo video.');
    }
    if (needsImageReferenceCheck(product, selected)) {
      const session = await this.getScriptSession();
      await this.queueSalesAnalysis(() => this.readSalesVideoProfile(product, session, signal));
      await this.save(product);
    }
    checkSalesImageReferences(product, selected);
    const project = await this.projects.get(product.projectId);
    const refs = new Map();
    const items = [];
    for (const item of selected) {
      const references = [];
      for (const index of item.references) {
        if (!refs.has(index)) refs.set(index, await this.readGeneratedImage(product, project.directory, index));
        references.push(refs.get(index));
      }
      let prompt = withSalesVideoScale(item.prompt, product, item.references);
      if (prompt.startsWith('### 1. ')) {
        if (product.background === 'factory') prompt += '\n\nTrong cảnh KOL, công nhân và dây chuyền có sẵn chỉ chuyển động nhẹ đúng công đoạn trong ảnh.';
        if (item.references.some(index => product.items[index - 1].appliedRevision)) prompt += '\n\nNếu mô tả khác ảnh đã cập nhật, dùng hình ảnh của ảnh đã gán và giữ nguyên lời thoại.';
      }
      items.push({ prompt: withSalesVideoTexture(prompt, product, item.references), mode: 'reference', references });
    }
    const settings = product.settings;
    const input = validateFlowInput({ ...settings, kind: 'video', items }, flow.catalog);
    for (const [index, video] of selected.entries()) {
      input.items[index].salesVideoIndex = video.index;
      input.items[index].salesReferenceFiles = videoReferenceFiles(product, video);
    }
    signal.throwIfAborted();
    const context = await this.flowMedia.createJob(input, settings.accountId, product.flowProjectId);
    const { job } = context;
    const generation = new FlowGeneration(this.flowAccounts, this.flowBrowser, this.flowMedia, flow.pool, settings.accountId === 'auto');
    product.flowJobId = job.id; product.status = 'generatingVideos'; product.videoQueue.started = true; delete product.error;
    for (const [index, item] of selected.entries()) { item.flowJobId = job.id; item.flowIndex = index; item.status = 'pending'; delete item.error; }
    let current;
    try {
      await this.save(product);
      for (const [index, item] of selected.entries()) {
        signal.throwIfAborted();
        current = item;
        const jobItem = job.items[index];
        item.status = jobItem.status = 'running'; delete item.warning;
        product.stage = `Đang tạo video ${item.index}/3…`; await this.save(product);
        item.percent = null;
        const { result, output } = await generation.generate(input, context, jobItem, signal, (progress, stage) => { item.percent = progress.percent; product.stage = stage; });
        item.percent = null;
        if (typeof result.media_id === 'string' && /^[a-z0-9_-]{1,160}$/i.test(result.media_id)) jobItem.operationId = result.media_id;
        await this.flowMedia.addResult(result, input, context, jobItem, output);
        item.media = jobItem.media[0];
        item.status = jobItem.status = 'success';
        await this.flowMedia.saveJob(job);
        await this.save(product);
      }
      job.status = 'success'; job.stage = 'Đã lưu video TikTok.';
    } catch (error) {
      job.error = signal.aborted ? 'Đã dừng chờ video. Flow có thể vẫn xử lý yêu cầu đã gửi.' : String(error.message).slice(0, 700);
      job.status = job.items.some(item => item.media.length) ? 'partial' : signal.aborted ? 'cancelled' : 'error';
      if (current?.status === 'running') {
        current.status = signal.aborted ? 'cancelled' : 'error'; current.error = job.error;
        Object.assign(job.items[current.flowIndex], { status: current.status, error: job.error });
      }
      for (const item of [...selected, ...job.items]) if (item.status === 'pending') item.status = 'skipped';
    } finally {
      for (const [index, item] of selected.entries()) {
        const { accountId, accountName, attempts } = job.items[index];
        Object.assign(item, { accountId, accountName, attempts });
      }
      job.finishedAt = timestamp();
      await generation.updateCredits(signal);
      await this.flowMedia.saveJob(job);
      if (!job.error) await this.flowMedia.clearWork(job.id).catch(() => {});
    }
    const completed = product.videos.filter(item => item.status === 'success').length;
    if (completed < 3 || job.error) {
      product.status = signal.aborted ? 'cancelled' : 'partial';
      product.stage = `Đã lưu ${completed}/3 video.`;
    }
    if (job.error) product.error = job.error;
  }

  async importSalesVideo(product, index, project, request) {
    const video = product.videos?.[index];
    if (!product.settings || runningProduct(product) || !isFlowVideoDownloadError(video)) {
      throw new Error('Chỉ tải lên cho video đang báo lỗi tải từ Flow.');
    }
    const attempt = video.attempts?.at(-1)?.startedAt;
    const findItem = job => job?.projectId === project.id && job.items.find(item =>
      item.salesVideoIndex === video.index && isFlowVideoDownloadError(item) &&
      (attempt ? item.attempts?.at(-1)?.startedAt === attempt : item.index === video.flowIndex));
    let job = await this.flowMedia.job(video.flowJobId ?? product.flowJobId).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!findItem(job) && !video.flowJobId && attempt) job = (await this.flowMedia.jobs()).find(findItem);
    const item = findItem(job);
    if (!item) throw new Error('Không tìm thấy lượt tạo Flow của video này.');
    const references = videoReferenceFiles(product, video);
    if (references.some((file, i) => !file || file !== item.salesReferenceFiles?.[i])) {
      throw new Error('Ảnh tham chiếu đã đổi. Hãy tạo video theo ảnh hiện tại.');
    }
    await this.flowMedia.importVideo(request, project, job, item, async media => {
      if (product.error === video.error) delete product.error;
      video.media = media;
      video.status = 'success';
      delete video.error;
      const completed = product.videos.filter(video => video.status === 'success').length;
      product.status = completed === 3 ? 'success' : 'partial';
      product.stage = completed === 3 ? 'Đã hoàn tất 7 ảnh và 3 video.' : `Đã lưu ${completed}/3 video.`;
      if (completed === 3) { delete product.error; delete product.videoQueue; }
      else if (product.videoQueue?.index === index) delete product.videoQueue.index;
      await this.save(product);
    });
  }

  prepareSalesResume(product, settings, index, prompt) {
    if (!product.settings || runningProduct(product)) throw new Error('Bộ sản phẩm này chưa có cấu hình video hoặc đang chạy.');
    if (needsSalesImages(product)) throw new Error('Bấm Tiếp tục để hoàn tất các ảnh cần tạo hoặc chỉnh trước khi tạo video.');
    if (index !== undefined) {
      const item = product.videos[index];
      if (!item) throw new Error('Không tìm thấy video cần tạo lại.');
      if (prompt !== undefined) item.prompt = validateSalesVideoPrompt(prompt, index + 1, product);
    }
    product.settings = settings;
    delete product.pauseAfterImages;
    delete product.error;
    return retryVideoIndex(product, index);
  }

  async upgradeSales(product, settings, guide, templateIndex) {
    const template = guide.templates[templateIndex - 1];
    if (!template) throw new Error('Chọn một mẫu video trong danh sách.');
    const { instructions, master, templateFile } = guide;
    Object.assign(product, { settings, template, priceVoice: priceVoice(master, templateFile, product.price), videos: [], source: { ...product.source, instructions, master, templateFile } });
    product.templateSelectedAt = timestamp();
    await this.channelTemplates(product);
  }
  async prepareImageInputs(product, scenes, { ratio = product.settings?.aspect ?? '9:16', model, catalog } = {}) {
    const bindings = scenes.map((scene, index) => {
      const label = scene.index === null ? `Prompt ${index + 1}` : `Cảnh ${scene.index}`;
      const prompt = validatePrompts([scene.prompt])[0];
      const binding = bindImagePrompt(prompt, product.references, label, product.referenceLock);
      if (scene.referenceIds && (scene.referenceIds.length !== binding.referenceIds.length || scene.referenceIds.some((id, position) => id !== binding.referenceIds[position]))) {
        throw new Error(`${label} có danh sách ảnh đã lưu khác với mục B. Kiểm tra và lưu lại prompt của cảnh.`);
      }
      const saved = product.items[scene.index - 1];
      const sameSources = saved?.prompt === scene.prompt ||
        (saved?.referenceIds?.length === binding.referenceIds.length && saved.referenceIds.every(id => binding.referenceIds.includes(id)));
      const previousScale = saved?.visualScale === undefined ? product.productScale : sameSources ? saved.visualScale : '';
      if (!product.settings) return binding;
      const legacyPoseScale = !saved?.visualPlan?.placement && /(?:bàn tay|ngón tay|lòng bàn tay)/iu.test(previousScale ?? '') &&
        /(?<![\p{L}\p{N}])(?:đặt|nằm|giơ|nắm|đỡ|kẹp|chạm)(?![\p{L}\p{N}])/iu.test(previousScale);
      const verifiedHandScales = sameSources && saved?.handScaleCheck?.filename && saved.handScaleCheck.filename === saved.filename
        ? saved.handScaleCheck.scales : [];
      const visualScale = (legacyPoseScale ? '' : previousScale) || verifiedHandScales.map(scale => scale.text).join('. ');
      let locked = withProductScale(binding.prompt, visualScale);
      const plan = saved?.prompt === scene.prompt ? saved.visualPlan : undefined;
      if (plan) {
        const roles = plan.support.map(({ role }, index) => `ẢNH ${index + 2} chỉ dùng để ${role.replace(/[.!?]+$/u, '')}.`);
        locked += `\n\nẢnh nguồn: ẢNH 1 là ảnh chính để giữ đúng biến thể và cấu tạo. ${roles.join(' ')}`.trimEnd();
        if (plan.placement && plan.recognition) locked += ` Chi tiết nhận diện cần thấy: ${plan.recognition.replace(/[.!?]+$/u, '')}.`;
      }
      if (sameSources) {
        const scales = [...(saved?.visualPlan?.variant?.scales ?? []), ...verifiedHandScales];
        const handReferences = new Set(scales.filter(scale => scale.kind === 'hand').map(scale => scale.reference));
        const targets = binding.referenceIds.flatMap((id, position) =>
          handReferences.has(product.references.findIndex(reference => reference.id === id) + 1) ? [`ẢNH ${position + 1}`] : []);
        if (targets.length) locked += `\n\nMốc tỷ lệ tay lấy từ ${targets.join(' và ')}. Dùng kích thước sản phẩm so với bàn tay trong ảnh này làm chuẩn cho cả cảnh, kể cả khi ảnh chính chụp sản phẩm lấp đầy khung.`;
      }
      const texture = textureDescription((sameSources ? saved?.visualPlan?.variant?.textures : undefined));
      if (texture) locked += `\n\nKết cấu theo ảnh gốc: ${texture} Giữ đúng kết cấu ở các phần sản phẩm nhìn thấy; giữ nguyên phần bao bì che khuất.`;
      const supportRule = plan?.placement?.text ??
        'Giữ nguyên cách đeo, treo, gắn hoặc đặt đã yêu cầu khi có điểm tựa thật. Khi giơ sản phẩm, cho thấy ngón tay hoặc bàn tay đang nắm thật vào phần giữ được. Lòng bàn tay mở chỉ đỡ từ bên dưới khi ngửa gần ngang. Nếu chưa có điểm nắm chắc, để sản phẩm tựa trên bề mặt phù hợp và để KOL giới thiệu bên cạnh.';
      locked += `\n\nCách giữ sản phẩm trong cảnh, ưu tiên khi chỉ dẫn cũ mâu thuẫn: ${supportRule} Tư thế trong ảnh đo tỷ lệ chỉ làm mốc kích thước. Giữ trọng lượng sản phẩm trên điểm nắm hoặc điểm tựa đã chọn, tránh đặt vật áp vào lòng bàn tay dựng đứng mà không có ngón giữ.`;
      return { ...binding, prompt: locked, visualScale };
    });
    const sources = new Map(product.references.map(image => [image.id, image]));
    const ids = new Set(bindings.flatMap(binding => binding.referenceIds));
    const [files, kolImage] = await Promise.all([
      Promise.all([...ids].map(async id => [id, (await this.readReference(product, sources.get(id))).dataUrl])),
      scenes.some(scene => scene.index === 1) ? this.kolImage(product) : null
    ]);
    const dataById = new Map(files);
    return bindings.map(({ prompt, referenceIds, visualScale }, index) => {
      if (product.settings && scenes[index].index === 4) {
        prompt += '\n\nẢnh cận toàn bộ sản phẩm: lấy trọn đường viền và các đầu cạnh, giữ sắc nét toàn bộ. Nếu có tay hoặc vật làm mốc, chừa đủ khung để thấy mốc và giữ đúng tỷ lệ. Tránh che chi tiết nhận diện.';
      }
      const input = { prompt, references: referenceIds.map(id => dataById.get(id)), ratio, model };
      const scene = scenes[index].index === 1 ? withKolAppearance(input, kolImage) : input;
      if (catalog) {
        const validated = validateFlowInput({ kind: 'image', prompts: [scene.prompt], references: scene.references, aspect: ratio, model }, catalog);
        return { ...scene, prompt: validated.prompts[0], references: validated.references, referenceIds, visualScale };
      }
      return { ...validateImageInput(scene), referenceIds, visualScale };
    });
  }

  async generate(product, session, signal, selected = product.items.filter(item => item.status !== 'success'), inputs) {
    inputs ??= await this.prepareImageInputs(product, selected, { model: session.imageModel, catalog: session.imageCatalog });
    for (const [index, item] of selected.entries()) {
      item.referenceIds = inputs[index].referenceIds;
      item.referenceCount = inputs[index].references.length;
    }
    product.status = 'generating'; delete product.error; await this.save(product);
    const job = { items: selected, total: selected.length, completed: 0, status: 'running', stage: 'Đang chuẩn bị tạo ảnh…' };
    await runImageBatch({ inputs, job, project: await this.projects.get(product.projectId), session, connect: this.connect, signal, save: async () => {
      for (const item of selected) {
        if (item.status !== 'success') continue;
        if (item.revision?.rewritten) {
          item.appliedRevision = item.revision.request;
          delete item.revision;
        }
        for (const video of product.videos ?? []) {
          const index = video.references.indexOf(item.index);
          if (index !== -1 && item.filename !== video.referenceFiles?.[index]) {
            video.status = 'pending'; delete video.error;
          }
        }
      }
      product.completed = product.items.filter(item => item.status === 'success').length;
      product.stage = `${product.completed}/7 ảnh · ${job.stage}`;
      await this.save(product);
    } });
    product.completed = product.items.filter(item => item.status === 'success').length;
    if (job.status !== 'success') product.status = job.status;
    else if (product.completed < 7) product.status = 'partial';
    else product.status = product.settings ? 'paused' : 'success';
    product.stage = product.status === 'paused' ? imageReviewStage
      : product.status === 'success' ? 'Đã hoàn tất bộ 7 ảnh bán hàng.' : `Đã lưu ${product.completed}/7 ảnh.`;
    if (job.error) product.error = job.error;
    await this.save(product);
  }
  async retry(id, index, prompt, session) {
    const product = await this.get(id);
    if (runningProduct(product) || !Number.isInteger(index) || index < 0 || index >= product.items.length) throw new Error('Ảnh cần tạo lại không hợp lệ hoặc bộ sản phẩm đang chạy.');
    const item = product.items[index];
    if (item.revision) throw new Error('Ảnh này có yêu cầu chỉnh sửa. Bấm Tiếp tục để viết lại prompt và tạo ảnh.');
    const updated = prompt === undefined ? item.prompt : validatePrompts([prompt])[0];
    const scene = { ...item, prompt: updated, referenceIds: updated === item.prompt ? item.referenceIds : undefined };
    const inputs = await this.prepareImageInputs(product, [scene], { model: session.imageModel, catalog: session.imageCatalog });
    if (updated !== item.prompt) delete item.visualPlan;
    item.prompt = product.settings ? withProductScale(updated, inputs[0].visualScale) : updated;
    if (product.settings && item.visualScale !== undefined) item.visualScale = inputs[0].visualScale;
    item.referenceIds = inputs[0].referenceIds;
    item.referenceCount = inputs[0].references.length;
    const previousFilename = item.filename;
    if (previousFilename) { (item.previousFilenames ??= []).push(previousFilename); delete item.filename; }
    item.id = randomUUID(); item.status = 'pending'; delete item.error;
    product.status = 'generating'; await this.save(product);
    return this.launch(product, async signal => {
      await this.generate(product, session, signal, [item], inputs);
      if (product.settings && previousFilename && !item.filename) {
        item.filename = previousFilename; item.status = 'success';
        product.completed = product.items.filter(candidate => candidate.status === 'success').length;
        product.stage = 'Đã giữ lại ảnh cũ.'; await this.save(product);
      }
      if (product.status === 'paused' && product.videos.length === 3 && product.videos.every(item => item.status === 'success')) {
        product.status = 'success';
        product.stage = 'Đã lưu ảnh mới. Có thể tạo lại video tương ứng.';
        await this.save(product);
      }
    });
  }
}
