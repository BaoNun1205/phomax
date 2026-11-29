import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { buildBotPayload, decodeMessageImages } from './bots.js';
import { imageExtension, validateImageInput } from './protocol.js';
import { validatePrompts } from '../public/compose.js';
import { runImageBatch } from './image-jobs.js';
import { defaultSalesChannel, salesChannels } from '../public/sales-channels.js';
import { bindImagePrompt, completeSalesVideoScript, kolBackgroundGuidance, kolOutfitGuidance, parseSalesVideos, priceVoice, refreshSavedSalesVideoPrompts, salesPayload, validateSalesKolImageId, validateSalesVideoPrompt, videoReferences, withKolAppearance, withKolBackground, withProductScale } from './tiktok-sales.js';
import { validateFlowInput } from './flow-media.js';
import { FlowGeneration } from './flow-generation.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function checkId(id) { if (typeof id !== 'string' || !uuid.test(id)) throw new Error('Mã bộ sản phẩm không hợp lệ.'); return id; }
const timestamp = () => new Date().toISOString();
export const runningProduct = product => ['queuedPreparation', 'writing', 'generating', 'writingVideos', 'queuedVideos', 'generatingVideos'].includes(product.status);
export const needsSalesImages = product => product.completed < 7 || product.items.some(item => item.revision);
const imageReviewStage = 'Đã lưu đủ 7 ảnh. Xem và chỉnh ảnh, hoặc bấm Tiếp tục để tạo video.';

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
  if (!['default', 'factory'].includes(value)) throw new Error('Chọn nền hiện tại hoặc kho xưởng sản xuất cho KOL.');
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
  if (background === 'factory') input.background = background;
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
  const productScale = typeof data.productScale === 'string' ? data.productScale.replace(/\s+/gu, ' ').trim() : '';
  return { imagePrompts, videoTemplates: videoTemplates.map(({ index, name }) => ({ index, name: name.trim() })), productScale };
}

const automationInstructions = `LUỒNG TỰ ĐỘNG — LƯỢT 1, CHỈ SOẠN KỊCH BẢN ẢNH.
Đọc và tuân thủ toàn bộ hướng dẫn bot và các file nguồn hiện tại. Giá trong tin nhắn là giá lưu cho lượt 2, không phải yêu cầu viết video. Không trực tiếp gọi công cụ tạo ảnh/video.
Chỉ thay lớp đóng gói kết quả để ứng dụng tiếp nhận: trả một đối tượng JSON thuần, không khối mã, không lời dẫn, theo cấu trúc {"imagePrompts":[{"index":1,"title":"KOL cầm sản phẩm","prompt":"Toàn bộ nội dung prompt, đủ A–F"}],"videoTemplates":[{"index":1,"name":"Tên mẫu nguyên văn"}]}.
imagePrompts có đúng 7 mục index 1–7 theo đúng thứ tự bảy cảnh trong Master. Mỗi prompt là chuỗi độc lập đủ A. đến F., giữ nguyên văn khóa tham chiếu của Master trong B. Viết danh sách số ảnh sản phẩm ngay sau “Ảnh tham chiếu bắt buộc:”, kết thúc bằng dấu chấm rồi mới mô tả vai trò. Mọi lời gọi ẢNH kèm số trong prompt phải thuộc danh sách này và dùng số theo thứ tự ảnh sản phẩm đầu vào. Không rút gọn, dùng dấu ba chấm hoặc bỏ mục.
videoTemplates có đúng 15 mục index 1–15, chỉ chứa tên nguyên văn từ file danh sách mới; không viết prompt video. Tuân thủ lựa chọn nền thường/Tết trong tin nhắn. Quy tắc nội dung và nguồn giữ nguyên; JSON chỉ thay cho khung Copy, ứng dụng sẽ hiển thị lại thành khung riêng.`;

export class ProductWorkflow {
  constructor(directory, { bots, projects, botReply, connect, flowMedia, flowAccounts, flowBrowser, enqueueVideos }) {
    this.root = path.join(directory, '.data', 'products');
    Object.assign(this, { bots, projects, botReply, connect, flowMedia, flowAccounts, flowBrowser, enqueueVideos });
    this.active = null;
    this.videoPreparations = new Map();
  }
  folder(id) { return path.join(this.root, checkId(id)); }
  async get(id) {
    const product = JSON.parse(await readFile(path.join(this.folder(id), 'product.json'), 'utf8'));
    if (product.id !== id || !Array.isArray(product.items)) throw new Error('Dữ liệu bộ sản phẩm không hợp lệ.');
    if (product.settings) refreshSavedSalesVideoPrompts(product);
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
      if (!runningProduct(product) || ['queuedPreparation', 'queuedVideos'].includes(product.status)) continue;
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
          if (result?.media?.[0]) Object.assign(item, { status: 'success', media: result.media[0] });
          else item.status = item.status === 'running' ? 'interrupted' : 'skipped';
        }
      }
      await this.save(product);
      if (product.turnId) await this.bots.finishTurn(product.botId, product.turnId, { status: product.script ? 'success' : 'error', ...(product.script ? {} : { error: product.error }) }).catch(() => {});
    }
  }
  launch(product, run, { videoPreparation = false } = {}) {
    const controller = new AbortController(), handle = { product, controller, done: null };
    if (videoPreparation) this.videoPreparations.set(product.id, handle);
    else this.active = handle;
    handle.done = Promise.resolve().then(() => run(controller.signal)).catch(async error => {
      product.status = controller.signal.aborted ? 'cancelled' : 'error';
      product.error = String(error.message ?? 'Chưa hoàn tất bộ sản phẩm.').slice(0, 700); product.stage = 'Đã dừng quy trình.';
      await this.save(product);
    }).finally(() => {
      if (videoPreparation) this.videoPreparations.delete(product.id);
      else if (this.active === handle) this.active = null;
    });
    if (videoPreparation) handle.done.catch(error => console.error('Không lưu được trạng thái chuẩn bị video:', error.message));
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
    const existing = await this.existing(input); if (existing && existing.status !== 'draft') return existing;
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
      source: { instructions, master, templateFile }, referenceLock, videoTemplates: templates.map(({ index, name }) => ({ index, name })),
      preparationOrder, kolImageId: kolImage?.id ?? null, status: 'queuedPreparation', stage: 'Đã gửi. Đang chờ lượt viết prompt và tạo ảnh.',
      references: images.map(image => image.file), items: [], videos: [], total: 7, completed: 0
    };
    if (kol) product.kolReference = kol.file;
    try { await this.saveWithReferences(product, kol ? [...images, kol] : images, existing?.references); }
    catch (error) { await this.projects.remove(project.id).catch(() => {}); throw error; }
    return product;
  }

  startSales(product, getSessions) {
    delete product.preparationOrder;
    delete product.pauseAfterImages;
    product.status = 'writing'; product.stage = 'Đang chuẩn bị lượt tạo ảnh…';
    return this.launch(product, async signal => {
      const sessions = await getSessions();
      signal.throwIfAborted();
      await this.runSales(product, sessions, signal);
    });
  }

  async askSales(product, session, stage, signal, revisions) {
    let references;
    if (stage === 'video') {
      const { directory } = await this.projects.get(product.projectId);
      references = await Promise.all(product.items.map(({ index }) => this.readGeneratedImage(product, directory, index)));
    } else {
      references = await this.references(product);
    }
    signal.throwIfAborted();
    const payload = salesPayload(product, references, stage, revisions);
    try {
      const ask = async input => {
        const result = await this.botReply(session.token, input, signal, () => {}, undefined, session.accountId);
        signal.throwIfAborted();
        return result.text;
      };
      const text = await ask(payload);
      return stage === 'video' ? await completeSalesVideoScript(text, product, ask) : text;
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
    product.status = 'writing'; product.stage = `Đang viết lại prompt cho ${selected.length} ảnh…`;
    await this.save(product);
    const requests = selected.map(item => ({ index: item.index, prompt: item.prompt, request: item.revision.request }));
    const text = await this.askSales(product, session, 'image', signal, requests);
    let revised;
    try { revised = JSON.parse(text.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```\s*$/iu, '$1')).imagePrompts; }
    catch { throw new Error('Kết quả viết lại prompt ảnh chưa đúng định dạng.'); }
    if (!Array.isArray(revised) || revised.length !== selected.length || revised.some((item, index) => item?.index !== selected[index].index)) {
      throw new Error('Kết quả viết lại cần khớp đúng các ảnh đã chọn.');
    }
    const prompts = validatePrompts(revised.map(item => item.prompt));
    const locked = validatePrompts(prompts.map(prompt => withProductScale(prompt, product.productScale)));
    const bindings = locked.map((prompt, index) => bindImagePrompt(prompt, product.references, `Cảnh ${selected[index].index}`, product.referenceLock));
    for (const [index, item] of selected.entries()) {
      if (item.filename && !item.previousFilenames?.includes(item.filename)) (item.previousFilenames ??= []).push(item.filename);
      item.prompt = locked[index];
      item.referenceIds = bindings[index].referenceIds;
      item.referenceCount = item.referenceIds.length + Number(item.index === 1 && Boolean(product.kolReference));
      item.revision.rewritten = true;
      item.status = 'pending';
    }
    product.completed = product.items.filter(item => item.status === 'success').length;
    if (!product.videos.length) delete product.rawVideoScript;
    for (const item of product.videos) {
      if (selected.some(scene => item.references.includes(scene.index))) {
        item.status = 'pending'; delete item.media; delete item.error;
      }
    }
    await this.save(product);
  }

  async runSales(product, sessions, signal) {
    delete product.error;
    if (!product.items.length) {
      product.status = 'writing'; product.stage = 'Đang viết 7 prompt ảnh…'; await this.save(product);
      product.rawScript = await this.askSales(product, sessions.codex, 'image', signal);
      const plan = parseProductPlan(product.rawScript, product.references, product.referenceLock, product.videoTemplates);
      if (!plan.productScale || plan.productScale.length > 500) throw new Error('Kịch bản ảnh thiếu kết luận hợp lệ về kích thước sản phẩm.');
      const prompts = validatePrompts(plan.imagePrompts.map(item => withProductScale(
        item.index === 1 ? withKolBackground(item.prompt, product) : item.prompt, plan.productScale
      )));
      product.productScale = plan.productScale;
      product.items = plan.imagePrompts.map((item, index) => ({ ...item, prompt: prompts[index], id: randomUUID(), referenceCount: item.referenceIds.length + Number(item.index === 1 && Boolean(product.kolReference)), status: 'pending' }));
      await this.save(product);
    }
    const revisions = product.items.filter(item => item.revision && !item.revision.rewritten);
    if (revisions.length) await this.rewriteSalesImages(product, sessions.codex, signal, revisions);
    if (product.completed < 7) {
      for (const item of product.items) if (item.status !== 'success') {
        item.status = 'pending'; item.id = randomUUID(); delete item.error;
      }
      await this.generate(product, sessions.image, signal);
      return;
    }
    signal.throwIfAborted();
    product.status = 'paused'; product.stage = imageReviewStage;
    await this.save(product);
  }

  startVideoPreparation(product, session, onlyIndex) {
    product.status = 'writingVideos';
    product.stage = product.videos.length ? 'Đang chuẩn bị lượt tạo video…' : 'Đang viết 3 prompt video theo mẫu…';
    return this.launch(product, async signal => {
      await this.save(product);
      await this.prepareVideos(product, session, signal, onlyIndex);
    }, { videoPreparation: true });
  }

  async prepareVideos(product, session, signal, onlyIndex) {
    signal.throwIfAborted();
    if (!product.videos.length) {
      let prompts;
      if (product.rawVideoScript) {
        try { prompts = parseSalesVideos(product.rawVideoScript, product, { allowLegacy: true }); } catch {}
      }
      if (!prompts) {
        const output = await this.askSales(product, session, 'video', signal);
        prompts = output.prompts;
        product.rawVideoScript = output.text;
        await this.save(product);
      }
      product.videos = prompts.map((prompt, index) => ({ index: index + 1, prompt, references: videoReferences[index], status: 'pending' }));
    }
    signal.throwIfAborted();
    product.flowProjectId ??= (await this.flowMedia.projects.create(product.name, product.id)).id;
    await this.enqueueVideos(product, signal, onlyIndex);
  }

  rewriteSalesVideoPrompts(product, session) {
    if (!product.settings || runningProduct(product) || product.completed !== 7 || product.videos.length !== 3 || product.items.some(item => item.revision)) {
      throw new Error('Cần đủ 7 ảnh đã duyệt và 3 prompt hiện có để viết lại.');
    }
    product.status = 'writingVideos'; product.stage = 'Đang viết lại 3 prompt video…'; delete product.error;
    return this.launch(product, async signal => {
      await this.save(product);
      const { text, prompts } = await this.askSales(product, session, 'video', signal);
      product.rawVideoScript = text;
      product.videos.forEach((video, index) => { video.prompt = prompts[index]; });
      product.status = product.videos.every(video => video.status === 'success') ? 'success' : 'partial';
      product.stage = 'Đã viết lại 3 prompt video.';
      await this.save(product);
    }, { videoPreparation: true });
  }

  async generateVideos(product, flow, signal, onlyIndex) {
    signal.throwIfAborted();
    const selected = onlyIndex === undefined ? product.videos.filter(item => item.status !== 'success') : [product.videos[onlyIndex]];
    if (!selected.length) return;
    const project = await this.projects.get(product.projectId);
    const refs = new Map();
    const items = [];
    for (const item of selected) {
      const references = [];
      for (const index of item.references) {
        if (!refs.has(index)) refs.set(index, await this.readGeneratedImage(product, project.directory, index));
        references.push(refs.get(index));
      }
      let prompt = item.prompt;
      if (prompt.startsWith('### 1. ')) {
        prompt = withProductScale(prompt, product.productScale, true);
        if (product.background === 'factory') prompt += '\n\nTrong cảnh KOL, công nhân và dây chuyền có sẵn chỉ chuyển động nhẹ đúng công đoạn trong ảnh.';
        if (item.references.some(index => product.items[index - 1].appliedRevision)) prompt += '\n\nNếu mô tả khác ảnh đã cập nhật, dùng hình ảnh của ảnh đã gán và giữ nguyên lời thoại.';
      }
      items.push({ prompt, mode: 'reference', references });
    }
    const settings = product.settings;
    const input = validateFlowInput({ ...settings, kind: 'video', items }, flow.catalog);
    signal.throwIfAborted();
    const context = await this.flowMedia.createJob(input, settings.accountId, product.flowProjectId);
    const { job } = context;
    const generation = new FlowGeneration(this.flowAccounts, this.flowBrowser, this.flowMedia, flow.pool, settings.accountId === 'auto');
    product.flowJobId = job.id; product.status = 'generatingVideos'; product.videoQueue.started = true; delete product.error;
    for (const [index, item] of selected.entries()) { item.flowIndex = index; item.status = 'pending'; delete item.error; }
    let current;
    try {
      await this.save(product);
      for (const [index, item] of selected.entries()) {
        signal.throwIfAborted();
        current = item;
        const jobItem = job.items[index];
        item.status = jobItem.status = 'running'; product.stage = `Đang tạo video ${item.index}/3…`; await this.save(product);
        item.percent = null;
        const { result, output } = await generation.generate(input, context, jobItem, signal, (progress, stage) => { item.percent = progress.percent; product.stage = stage; });
        item.percent = null;
        if (typeof result.media_id === 'string' && /^[a-z0-9_-]{1,160}$/i.test(result.media_id)) jobItem.operationId = result.media_id;
        await this.flowMedia.addResult(result, input, context, jobItem, output);
        jobItem.status = 'success'; await this.flowMedia.saveJob(job);
        item.media = jobItem.media[0]; item.status = 'success'; await this.save(product);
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
      job.finishedAt = timestamp();
      await generation.updateCredits(signal);
      await this.flowMedia.saveJob(job);
      if (job.status === 'success') await this.flowMedia.clearWork(job.id).catch(() => {});
    }
    const completed = product.videos.filter(item => item.status === 'success').length;
    if (completed < 3 || job.error) {
      product.status = signal.aborted ? 'cancelled' : 'partial';
      product.stage = `Đã lưu ${completed}/3 video.`;
    }
    if (job.error) product.error = job.error;
  }

  async resumeSales(product, sessions, settings, index, prompt) {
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
    if (index === undefined && product.videos.every(item => item.status === 'success')) index = product.videoQueue?.index;
    return this.startVideoPreparation(product, sessions.codex, index);
  }

  async upgradeSales(product, settings, guide, templateIndex) {
    const template = guide.templates[templateIndex - 1];
    if (!template) throw new Error('Chọn một mẫu video trong danh sách.');
    const { instructions, master, templateFile } = guide;
    Object.assign(product, { settings, template, priceVoice: priceVoice(master, templateFile, product.price), videos: [], source: { ...product.source, instructions, master, templateFile } });
  }
  async prepareImageInputs(product, scenes, { ratio = product.settings?.aspect ?? '9:16', model } = {}) {
    const bindings = scenes.map((scene, index) => {
      const label = scene.index === null ? `Prompt ${index + 1}` : `Cảnh ${scene.index}`;
      const prompt = validatePrompts([scene.prompt])[0];
      const binding = bindImagePrompt(product.settings ? withProductScale(prompt, product.productScale) : prompt, product.references, label, product.referenceLock);
      if (scene.referenceIds && (scene.referenceIds.length !== binding.referenceIds.length || scene.referenceIds.some((id, position) => id !== binding.referenceIds[position]))) {
        throw new Error(`${label} có danh sách ảnh đã lưu khác với mục B. Kiểm tra và lưu lại prompt của cảnh.`);
      }
      return binding;
    });
    const sources = new Map(product.references.map(image => [image.id, image]));
    const ids = new Set(bindings.flatMap(binding => binding.referenceIds));
    const [files, kolImage] = await Promise.all([
      Promise.all([...ids].map(async id => [id, (await this.readReference(product, sources.get(id))).dataUrl])),
      scenes.some(scene => scene.index === 1) ? this.kolImage(product) : null
    ]);
    const dataById = new Map(files);
    return bindings.map(({ prompt, referenceIds }, index) => {
      const input = { prompt, references: referenceIds.map(id => dataById.get(id)), ratio, model };
      const scene = scenes[index].index === 1 ? withKolAppearance(input, kolImage) : input;
      return { ...validateImageInput(scene), referenceIds };
    });
  }

  async generate(product, session, signal, selected = product.items.filter(item => item.status !== 'success'), inputs) {
    inputs ??= await this.prepareImageInputs(product, selected);
    for (const [index, item] of selected.entries()) {
      item.referenceIds = inputs[index].referenceIds;
      item.referenceCount = inputs[index].references.length;
    }
    product.status = 'generating'; delete product.error; await this.save(product);
    const job = { items: selected, total: selected.length, completed: 0, status: 'running', stage: 'Đang chuẩn bị tạo ảnh…' };
    await runImageBatch({ inputs, job, project: await this.projects.get(product.projectId), session, connect: this.connect, signal, save: async () => {
      for (const item of selected) {
        if (item.status === 'success' && item.revision?.rewritten) {
          item.appliedRevision = item.revision.request;
          delete item.revision;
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
    const inputs = await this.prepareImageInputs(product, [scene]);
    item.prompt = product.settings ? withProductScale(updated, product.productScale) : updated;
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
