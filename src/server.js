import http from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { closeSync, createReadStream, openSync } from 'node:fs';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSession, parseCodexSession, publicSession, SessionStore } from './session.js';
import { parseTelegramSettings, sendTelegramDocument } from './telegram.js';
import { phoneUsb } from './phone-usb.js';
import { validateBatchInput } from './protocol.js';
import { validatePrompts } from '../public/compose.js';
import { verifySession, withChatGPT } from './chatgpt.js';
import { ProjectStore } from './projects.js';
import { ChatBotStore, buildBotPayload, BOT_MODEL } from './bots.js';
import { askGPT6 } from './responses.js';
import { AGY_MODELS, agyCliStatus, askAgyCli, DEFAULT_AGY_MODEL } from './agy-cli.js';
import { FlowAccounts, flowAccountSummary } from './flow-accounts.js';
import { GFlow } from './gflow.js';
import { FlowMedia, validateFlowInput } from './flow-media.js';
import { FlowGeneration } from './flow-generation.js';
import { needsSalesImages, ProductWorkflow, runningProduct, validateProductInput } from './product-workflow.js';
import { SalesVideoQueue } from './sales-video-queue.js';
import { productScaleRules, SalesGuide, SalesKolImages, validateSalesVideo } from './tiktok-sales.js';
import { runImageBatch } from './image-jobs.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const imageName = /^[0-9a-f-]{36}\.(png|jpg|webp)$/;
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.ttf': 'font/ttf' };
const assets = new Set(['logo.png', 'gpt.png', 'inter-regular.ttf', 'inter-medium.ttf', 'inter-semibold.ttf', 'inter-bold.ttf']);
const SCRIPT_BACKENDS = ['auto', 'agy', 'codex'];

function isCodexFallbackError(error) {
  const message = String(error?.message ?? '');
  return error?.status === 429 || /\b429\b|usage_limit_reached|rate_limit_exceeded|too_many_requests/i.test(message);
}

async function readJSON(request, maximum = 128 * 1024) {
  if (!request.headers['content-type']?.startsWith('application/json')) {
    throw new Error('Yêu cầu phải dùng application/json.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maximum) throw new Error('Yêu cầu vượt giới hạn dung lượng.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('JSON không hợp lệ.'); }
}

export function createApp(options = {}) {
  const directory = options.directory ?? root;
  const dataDirectory = path.join(directory, '.data');
  const store = options.store ?? new SessionStore(dataDirectory);
  const codexStore = options.codexStore ?? new SessionStore(dataDirectory, 'codex-session.dpapi');
  const telegramStore = options.telegramStore ?? new SessionStore(dataDirectory, 'telegram-settings.dpapi');
  const telegramUploads = new Set();
  const usb = options.phoneUsb ?? phoneUsb;
  let usbVideo = null;
  const flowAccounts = options.flowAccounts ?? new FlowAccounts(directory);
  const flowBrowser = options.flowBrowser ?? new GFlow(flowAccounts, directory), flowBusy = new Set();
  const flowMedia = new FlowMedia(directory), flowReady = flowMedia.recover(); flowReady.catch(() => {}); let flowActive = null, flowStarting = false;
  const flowSummary = async () => {
    const result = flowAccountSummary(await flowAccounts.list(), id => flowBrowser.isOpen(id));
    result.accounts = result.accounts.map(account => { const runtime = flowBrowser.state?.(account.id) ?? null, busy = flowBusy.has(account.id) || runtime?.state === 'logging_in'; return { ...account, runtime, busy, autoReady: account.autoReady && !busy, autoWaitingForCredit: account.autoWaitingForCredit && !busy }; }); return result;
  };
  const projects = new ProjectStore(directory);
  const bots = new ChatBotStore(directory), botJobs = new Map(), bootAt = Date.now();
  const scriptBackendFile = path.join(dataDirectory, 'script-backend.json');
  async function readScriptBackend() {
    try {
      const saved = JSON.parse(await readFile(scriptBackendFile, 'utf8'));
      return {
        mode: SCRIPT_BACKENDS.includes(saved?.mode) ? saved.mode : 'auto',
        agyModel: AGY_MODELS.includes(saved?.agyModel) ? saved.agyModel : DEFAULT_AGY_MODEL,
      };
    } catch {
      return { mode: 'auto', agyModel: DEFAULT_AGY_MODEL };
    }
  }
  async function saveScriptBackend(input) {
    const current = await readScriptBackend();
    const mode = input?.mode === undefined ? current.mode : input.mode;
    const agyModel = input?.agyModel === undefined ? current.agyModel : input.agyModel;
    if (!SCRIPT_BACKENDS.includes(mode)) throw new Error('Chọn chế độ viết kịch bản hợp lệ.');
    if (!AGY_MODELS.includes(agyModel)) throw new Error('Chọn model Antigravity CLI hợp lệ.');
    const next = { mode, agyModel };
    await mkdir(dataDirectory, { recursive: true });
    await writeFile(scriptBackendFile, JSON.stringify(next, null, 2) + '\n', 'utf8');
    return next;
  }
  const scriptTempRoot = path.join(dataDirectory, 'temp');
  const botReply = options.botReply ?? (async (token, payload, signal, update, request, accountId) => {
    const backend = await readScriptBackend();
    const useAgy = () => askAgyCli(payload, signal, update, { tempRoot: scriptTempRoot, model: backend.agyModel });
    if (backend.mode === 'agy' || token === '__agy_cli__') return useAgy();
    try {
      return await askGPT6(token, payload, signal, update, request, accountId);
    } catch (error) {
      if (backend.mode === 'auto' && !signal?.aborted && isCodexFallbackError(error)) {
        const agy = await agyCliStatus();
        if (agy.ready) return useAgy();
      }
      throw error;
    }
  });
  let botActive = null, botBusyId = null;
  const connect = options.connect ?? withChatGPT;
  const salesGuide = new SalesGuide(directory, bots);
  const salesKolImages = new SalesKolImages(directory);
  const productWorkflow = new ProductWorkflow(directory, {
    bots, projects, botReply, connect, flowMedia, flowAccounts, flowBrowser,
    enqueueVideos: (...args) => salesVideoQueue.enqueue(...args)
  });
  const salesVideoQueue = new SalesVideoQueue(productWorkflow, reserveSalesFlow, () => flowStarting || flowActive || flowBusy.size);
  const preparationQueue = new Map();
  let preparationOrder = 0, closing = false, reloading = false;
  async function latestSourceChange() {
    try {
      const sourceDir = path.join(root, 'src');
      const files = (await readdir(sourceDir)).filter(file => file.endsWith('.js'));
      const stats = await Promise.all(files.map(file => stat(path.join(sourceDir, file))));
      return stats.reduce((latest, info) => Math.max(latest, info.mtimeMs), 0);
    } catch {
      return 0;
    }
  }
  const productReady = flowReady.then(async () => {
    const records = await productWorkflow.list();
    await productWorkflow.recover(records);
    salesVideoQueue.restore(records);
    const waiting = records.filter(product => product.status === 'queuedPreparation').sort((a, b) => a.preparationOrder - b.preparationOrder);
    for (const product of waiting) {
      preparationQueue.set(product.id, product);
      preparationOrder = Math.max(preparationOrder, product.preparationOrder);
    }
    kickPreparation();
    return {
      images: new Set(records.map(product => product.projectId)),
      videos: new Set(records.map(product => product.flowProjectId).filter(Boolean))
    };
  });
  productReady.catch(() => {});
  const isSalesProject = (project, savedSalesProjects) => project.id !== 'default' && (Boolean(project.productId) || savedSalesProjects.has(project.id));
  async function standaloneProjects(store, kind) {
    const [entries, saved] = await Promise.all([store.list(), productReady]);
    return entries.filter(project => !isSalesProject(project, saved[kind]));
  }
  async function requireStandaloneProject(store, kind, id) {
    const [project, saved] = await Promise.all([store.get(id), productReady]);
    if (isSalesProject(project, saved[kind])) throw new Error('Dự án này thuộc Bán hàng TikTok.');
  }
  async function isBusy() {
    await productReady;
    return Boolean(
      closing || reloading || operation || active || botActive || productWorkflow.active ||
      preparationQueue.size > 0 || productWrites.size > 0 || productWorkflow.videoPreparations.size > 0 ||
      flowStarting || flowActive || salesVideoQueue.active || flowFileWrites > 0 ||
      flowBusy.size > 0 || telegramUploads.size > 0 ||
      (await flowSummary()).accounts.some(account => account.runtime?.state === 'logging_in')
    );
  }
  const capability = /^[a-f0-9]{64}$/.test(options.uiCapability ?? '') ? options.uiCapability : randomBytes(32).toString('hex');
  const jobs = new Map();
  let active = null, operation = null, flowFileWrites = 0;
  const controllers = new Set();
  const productWrites = new Set();
  const productHandle = id => salesVideoQueue.active?.product.id === id ? salesVideoQueue.active
    : productWorkflow.videoPreparations.get(id) ?? (productWorkflow.active?.product.id === id ? productWorkflow.active : null);
  const publicProduct = ({ source, referenceLock, inputHash, rawScript, rawVideoScript, priceVoice, videoQueue, preparationOrder, ...product }) => ({ ...product, stage: salesVideoQueue.stage(product), ...(!product.settings && source && { rawScript, source: { botName: source.botName, files: source.files } }), ...(product.template && { template: { index: product.template.index, name: product.template.name } }) });
  async function productWithCurrentNotice(value) {
    const product = publicProduct(value);
    if (!product.error || value.videoQueue || !product.flowJobId || !product.flowProjectId || runningProduct(product)) return product;
    const jobs = (await flowMedia.jobs().catch(() => [])).filter(job => job.projectId === product.flowProjectId);
    const failed = jobs.find(job => job.id === product.flowJobId);
    if (failed?.error === product.error && jobs.some(job => job.kind === 'video' && job.status === 'success' &&
        job.createdAt > failed.createdAt && job.items.some(item => item.media?.some(media => media.kind === 'video')))) {
      delete product.error;
      product.stage = '';
    }
    return product;
  }
  const publicGuide = ({ instructions, master, templateFile, templates }) => ({ instructions, master, templateFile, productScaleRules, templates: templates.map(({ index, name }) => ({ index, name })) });
  function kickPreparation() {
    if (operation || closing) return;
    const next = preparationQueue.values().next().value;
    if (!next) return;
    preparationQueue.delete(next.id);
    operation = 'product';
    productWorkflow.startSales(next, productSessions);
    followProduct();
  }
  function finishOperation() {
    operation = null;
    kickPreparation();
  }
  async function cancelPreparation(id) {
    const next = preparationQueue.get(id);
    if (!next) return;
    productWrites.add(id);
    preparationQueue.set(id, null);
    const { preparationOrder, ...product } = next;
    product.status = 'cancelled'; product.stage = 'Đã rời hàng chờ tạo ảnh.';
    try {
      await productWorkflow.save(product);
      preparationQueue.delete(id);
      return product;
    } catch (error) {
      preparationQueue.set(id, next);
      throw error;
    } finally { productWrites.delete(id); kickPreparation(); }
  }
  function followProduct() {
    const handle = productWorkflow.active;
    if (!handle) { botBusyId = null; finishOperation(); return; }
    controllers.add(handle.controller);
    const finish = () => { controllers.delete(handle.controller); botBusyId = null; finishOperation(); };
    handle.done.then(finish, finish);
  }
  async function productImageSession() {
    const image = await store.read();
    if (!image || image.expiresAt !== undefined && image.expiresAt <= Date.now()) throw new Error('Thêm phiên ChatGPT còn hạn trong Tài khoản → ChatGPT để tạo ảnh.');
    return image;
  }
  async function productScriptSession() {
    const [codex, backend, agy] = await Promise.all([codexStore.read(), readScriptBackend(), agyCliStatus()]);
    const codexValid = Boolean(codex && (codex.expiresAt === undefined || codex.expiresAt > Date.now()));
    if (backend.mode === 'codex') {
      if (!codexValid) throw new Error('Kết nối phiên còn hạn trong Tài khoản → Codex để viết kịch bản.');
      return codex;
    }
    if (backend.mode === 'agy') {
      if (!agy.ready) throw new Error('Chưa tìm thấy Antigravity CLI (agy) trên máy.');
      return { token: '__agy_cli__' };
    }
    if (codexValid) return codex;
    if (agy.ready) return { token: '__agy_cli__' };
    throw new Error('Kết nối Codex hoặc Antigravity CLI trong Tài khoản → Codex để viết kịch bản.');
  }
  async function productSessions() {
    const [codex, image] = await Promise.all([productScriptSession(), productImageSession()]);
    return { codex, image };
  }
  async function reserveSalesFlow(value) {
    if (flowStarting || flowActive) throw new Error('Flow đang bận. Chờ tác vụ tạo video hiện tại hoàn tất.');
    flowStarting = true;
    const locked = [];
    const release = () => { for (const id of locked) flowBusy.delete(id); flowStarting = false; };
    try {
      const catalog = await flowBrowser.catalog();
      const settings = validateSalesVideo(value, catalog);
      const pool = (await flowSummary()).accounts.filter(account => settings.accountId === 'auto' ? account.autoReady || account.autoWaitingForCredit
        : account.id === settings.accountId && account.enabled && !account.busy && (['ready', 'unknown_credits'].includes(account.status) || account.status === 'empty' && Date.parse(account.creditRefreshAt) <= Date.now()));
      if (!pool.length || settings.accountId === 'auto' && !pool.some(account => account.autoReady)) throw new Error('Chưa có tài khoản Flow dùng được. Các hồ sơ chờ credit có thể thử lại sau giờ làm mới.');
      for (const account of pool) { flowBusy.add(account.id); locked.push(account.id); }
      return { catalog, pool, release };
    } catch (error) { release(); throw error; }
  }
  const send = (response, status, data) => {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(data));
  };
  async function writeFlowFiles(response, run) {
    if (operation === 'deleting-product') return send(response, 409, { error: 'Đang xóa bộ sản phẩm. Hãy đợi một chút.' });
    flowFileWrites++;
    try { return await run(); }
    finally { flowFileWrites--; }
  }
  async function sendMediaOperation(request, response, run) {
    if (!request.headers.accept?.includes('text/event-stream')) {
      return send(response, 201, { media: await run() });
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    response.flushHeaders();
    const emit = data => {
      if (!response.destroyed) response.write(`data: ${JSON.stringify(data)}\n\n`);
    };
    try {
      emit({ done: true, media: await run(emit) });
    } catch (error) {
      emit({ error: error.message });
    }
    return response.end();
  }
  async function useSession(signal, run) {
    const session = await store.read();
    if (!session) throw new Error('Hãy nhập Session JSON trước.');
    if (session.expiresAt !== undefined && session.expiresAt <= Date.now()) throw new Error('Phiên đã hết hạn. Hãy nhập phiên mới.');
    return connect(session.token, signal, transport => run(transport, session));
  }
  const server = http.createServer(async (request, response) => {
    const address = server.address();
    if (!address) {
      response.writeHead(503, { Connection: 'close' });
      return response.end();
    }
    const host = `127.0.0.1:${address.port}`, origin = `http://${host}`;
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if (request.headers.host !== host || (request.headers.origin && request.headers.origin !== origin)) {
      return send(response, 403, { error: 'Nguồn truy cập không hợp lệ.' });
    }
    let url;
    try { url = new URL(request.url, origin); }
    catch { return send(response, 400, { error: 'Đường dẫn không hợp lệ.' }); }
    const route = url.pathname;
    if (route.startsWith('/api/') || route.startsWith('/images/')) {
      const provided = request.headers['x-studio-session'] ?? '';
      if (typeof provided !== 'string' || !/^[a-f0-9]{64}$/.test(provided) ||
          !timingSafeEqual(Buffer.from(provided), Buffer.from(capability))) {
        return send(response, 403, { error: 'Phiên giao diện không hợp lệ. Hãy tải lại trang.' });
      }
    }
    try {
      if (request.method === 'GET' && route === '/') {
        const html = (await readFile(path.join(root, 'public/index.html'), 'utf8')).replace('__CAPABILITY__', capability);
        response.writeHead(200, { 'Content-Type': mime['.html'] });
        return response.end(html);
      }
      if (request.method === 'GET' && ['/app.js', '/compose.js', '/tiktok-sales.js', '/sales-channels.js', '/flow.js', '/flow-studio.js', '/upscale-settings.js', '/style.css'].includes(route)) {
        response.writeHead(200, { 'Content-Type': mime[path.extname(route)] });
        return response.end(await readFile(path.join(root, 'public', route.slice(1))));
      }
      if (request.method === 'GET' && route.startsWith('/assets/') && assets.has(route.slice(8))) {
        response.writeHead(200, { 'Content-Type': mime[path.extname(route)] });
        return response.end(await readFile(path.join(root, 'public/assets', route.slice(8))));
      }
      if (route === '/api/settings/telegram' && request.method === 'GET') {
        const settings = await telegramStore.read();
        return send(response, 200, { configured: Boolean(settings), chatId: settings?.chatId ?? '' });
      }
      if (route === '/api/settings/telegram' && request.method === 'PUT') {
        const body = await readJSON(request, 4096);
        const tokenProvided = typeof body?.token === 'string' && body.token.trim();
        const savedToken = tokenProvided ? undefined : (await telegramStore.read())?.token;
        const settings = parseTelegramSettings(body, savedToken);
        await telegramStore.save(settings);
        return send(response, 200, { configured: true, chatId: settings.chatId });
      }
      if (request.method === 'GET' && route === '/api/session') {
        return send(response, 200, publicSession(await store.read()));
      }
      if (route === '/api/status' && request.method === 'GET') {
        const [busy, latestSourceAt] = await Promise.all([isBusy(), latestSourceChange()]);
        return send(response, 200, {
          busy,
          bootAt,
          codeUpdated: latestSourceAt > bootAt,
          canReload: typeof options.onReload === 'function',
        });
      }
      if (route === '/api/reload' && request.method === 'POST') {
        if (typeof options.onReload !== 'function') {
          return send(response, 501, { error: 'Máy chủ hiện không hỗ trợ tự khởi động lại.' });
        }
        if (await isBusy()) {
          return send(response, 409, { busy: true, error: 'Đang có tác vụ chạy, chưa thể nạp lại code lúc này.' });
        }
        reloading = true;
        closing = true;
        response.once('finish', () => {
          options.onReload(capability).catch(error => {
            console.error('Không khởi động lại được máy chủ:', error);
            process.exitCode = 1;
          });
        });
        return send(response, 200, { reloading: true, bootAt });
      }
      if (route === '/api/flow/models' && request.method === 'GET') return send(response, 200, await flowBrowser.catalog());
      if (route === '/api/flow/projects' && request.method === 'GET') return send(response, 200, { projects: await standaloneProjects(flowMedia.projects, 'videos') });
      if (route === '/api/flow/projects' && request.method === 'POST') return send(response, 201, { project: await flowMedia.projects.create((await readJSON(request))?.name) });
      const flowProjectMatch = /^\/api\/flow\/projects\/([^/]+)$/.exec(route);
      if (flowProjectMatch && request.method === 'DELETE') {
        if (flowStarting || flowActive) return send(response, 409, { error: 'Chờ tác vụ Flow hoàn tất hoặc dừng tác vụ trước khi xóa dự án.' });
        flowStarting = true;
        try {
          await requireStandaloneProject(flowMedia.projects, 'videos', flowProjectMatch[1]);
          await flowMedia.removeProject(flowProjectMatch[1]);
          return send(response, 200, { deleted: flowProjectMatch[1] });
        }
        finally { flowStarting = false; salesVideoQueue.kick(); }
      }
      if (route === '/api/flow/media' && request.method === 'GET') return send(response, 200, { media: await flowMedia.list(url.searchParams.get('project') ?? 'default') });
      if (route === '/api/flow/merge-videos' && request.method === 'POST') {
        const body = await readJSON(request, 1024 * 1024);
        const { projectId = 'default', mediaIds } = body ?? {};
        return await writeFlowFiles(response, async () => send(response, 201, { media: await flowMedia.mergeVideos(projectId, mediaIds) }));
      }
      if (route === '/api/flow/remove-watermark' && request.method === 'POST') {
        const body = await readJSON(request, 1024 * 1024);
        const { projectId = 'default', mediaIds } = body ?? {};
        return await writeFlowFiles(response, () => sendMediaOperation(request, response, progress => flowMedia.removeWatermarks(projectId, mediaIds, progress)));
      }
      if (route === '/api/flow/upscale-video' && request.method === 'POST') {
        const body = await readJSON(request, 1024 * 1024);
        const { projectId = 'default', mediaIds } = body ?? {};
        const options = {
          cas: body?.cas ?? body?.options?.cas,
          contrast: body?.contrast ?? body?.options?.contrast,
          saturation: body?.saturation ?? body?.options?.saturation,
          brightness: body?.brightness ?? body?.options?.brightness
        };
        return await writeFlowFiles(response, () => sendMediaOperation(request, response, progress => flowMedia.upscaleVideos(projectId, mediaIds, options, progress)));
      }
      const flowMediaMatch = /^\/api\/flow\/media\/([^/]+)\/([^/]+)$/.exec(route);
      if (flowMediaMatch && request.method === 'GET') {
        const item = await flowMedia.get(flowMediaMatch[1], flowMediaMatch[2]);
        if (url.searchParams.get('info') === '1') return send(response, 200, item.metadata);
        response.writeHead(200, { 'Content-Type': mime[path.extname(item.file)], 'Content-Disposition': `inline; filename="${item.metadata.filename}"` });
        const stream = createReadStream(item.file); stream.on('error', () => response.destroy()); response.on('close', () => stream.destroy()); return stream.pipe(response);
      }
      if (flowMediaMatch && request.method === 'DELETE') {
        if (telegramUploads.has(`${route}/telegram`)) return send(response, 409, { error: 'Video này đang được gửi qua Telegram.' });
        if (usbVideo === route) return send(response, 409, { error: 'Video này đang được gửi qua USB.' });
        return await writeFlowFiles(response, async () => {
          await flowMedia.remove(flowMediaMatch[1], flowMediaMatch[2]);
          return send(response, 200, { deleted: flowMediaMatch[2] });
        });
      }
      if (route === '/api/phone-usb' && request.method === 'GET') {
        return send(response, 200, await usb.list());
      }
      const usbMediaMatch = /^\/api\/flow\/media\/([^/]+)\/([^/]+)\/phone-usb$/.exec(route);
      if (usbMediaMatch && request.method === 'POST') {
        const { deviceId } = await readJSON(request, 4096) ?? {};
        if (typeof deviceId !== 'string' || !deviceId || deviceId.length > 1024 || deviceId.includes('\0')) throw new Error('Hãy chọn điện thoại nhận video.');
        if (usbVideo) return send(response, 409, { error: 'Đang gửi video qua USB. Hãy đợi lượt gửi hoàn tất.' });
        const [, projectId, mediaId] = usbMediaMatch;
        return await writeFlowFiles(response, async () => {
          usbVideo = route.slice(0, -'/phone-usb'.length);
          try {
            const item = await flowMedia.get(projectId, mediaId);
            if (item.metadata.kind !== 'video' || path.extname(item.file) !== '.mp4') throw new Error('Chỉ có thể gửi video MP4 qua USB.');
            return send(response, 200, await usb.send(deviceId, item.file));
          } finally { usbVideo = null; }
        });
      }
      const telegramMediaMatch = /^\/api\/flow\/media\/([^/]+)\/([^/]+)\/telegram$/.exec(route);
      if (telegramMediaMatch && request.method === 'POST') {
        const [, projectId, mediaId] = telegramMediaMatch;
        if (telegramUploads.has(route)) return send(response, 409, { error: 'Video này đang được gửi qua Telegram.' });
        return await writeFlowFiles(response, async () => {
          telegramUploads.add(route);
          try {
            const item = await flowMedia.get(projectId, mediaId);
            if (item.metadata.kind !== 'video') throw new Error('Chỉ có thể gửi video qua nút này.');
            const settings = await telegramStore.read();
            if (!settings) throw new Error('Hãy lưu Bot Token và Chat ID trong Cài đặt trước khi gửi.');
            await sendTelegramDocument(settings, item, options.telegramFetch);
            return send(response, 200, { ok: true });
          } finally { telegramUploads.delete(route); }
        });
      }
      const flowMediaActionMatch = /^\/api\/flow\/media\/([^/]+)\/([^/]+)\/(open|reveal)$/.exec(route);
      if (flowMediaActionMatch && request.method === 'POST') {
        const [, projId, mediaId, action] = flowMediaActionMatch;
        const item = await flowMedia.get(projId, mediaId);
        if (process.platform === 'win32') {
          if (action === 'open') {
            const child = spawn('cmd.exe', ['/c', 'start', '""', item.file], { windowsHide: true, stdio: 'ignore', detached: true });
            child.unref();
          } else {
            const child = spawn('explorer.exe', ['/select,' + item.file], { windowsHide: false, stdio: 'ignore', detached: true });
            child.unref();
          }
        } else if (process.platform === 'darwin') {
          spawn('open', action === 'reveal' ? ['-R', item.file] : [item.file], { stdio: 'ignore', detached: true }).unref();
        } else {
          spawn('xdg-open', [action === 'reveal' ? path.dirname(item.file) : item.file], { stdio: 'ignore', detached: true }).unref();
        }
        return send(response, 200, { ok: true, file: item.file });
      }
      if (route === '/api/flow/jobs' && request.method === 'GET') {
        const standalone = await standaloneProjects(flowMedia.projects, 'videos');
        const ids = new Set(standalone.map(project => project.id));
        const jobs = (await flowMedia.jobs())
          .filter(job => ids.has(job.projectId ?? 'default'))
          .map(job => job.id === flowActive?.job.id ? { ...flowActive.job, status: 'running' } : job);
        return send(response, 200, { jobs });
      }
      const flowJobMatch = /^\/api\/flow\/jobs\/([0-9a-f-]{36})$/.exec(route);
      if (flowJobMatch && ['GET', 'DELETE'].includes(request.method)) {
        await flowReady;
        if (request.method === 'DELETE' && flowActive?.job.id === flowJobMatch[1]) flowActive.controller.abort();
        const salesVideo = salesVideoQueue.active;
        if (request.method === 'DELETE' && salesVideo?.product.status === 'generatingVideos' && salesVideo.product.flowJobId === flowJobMatch[1]) salesVideo.controller.abort();
        return send(response, 200, { job: flowActive?.job.id === flowJobMatch[1] ? { ...flowActive.job, status: 'running' } : await flowMedia.job(flowJobMatch[1]) });
      }
      if (route === '/api/flow/jobs' && request.method === 'POST') {
        if (flowStarting || flowActive) return send(response, 409, { error: 'Đang có tác vụ Flow. Hãy chờ hoặc dừng tác vụ đó.' });
        flowStarting = true; const locked = []; let handedOff = false;
        try {
          await flowReady; const value = await readJSON(request, 32 * 1024 * 1024), accountId = value?.accountId, automatic = accountId === 'auto';
          let pool;
          if (automatic) {
            pool = (await flowSummary()).accounts.filter(account => account.autoReady || account.autoWaitingForCredit);
            if (!pool.some(account => account.autoReady)) throw new Error('Chưa có tài khoản Flow dùng được. Các hồ sơ chờ credit có thể thử lại sau giờ làm mới.');
          } else {
            const account = await flowAccounts.get(accountId);
            if (flowBusy.has(accountId) || flowBrowser.state?.(accountId)?.state === 'logging_in') return send(response, 409, { error: 'Tài khoản đang đăng nhập hoặc kiểm tra credit.' });
            if (!account.enabled || !['ready', 'unknown_credits', 'empty'].includes(account.status)) throw new Error('Đăng nhập và kiểm tra tài khoản Google đã chọn trước khi tạo.');
            pool = [account];
          }
          for (const account of pool) { flowBusy.add(account.id); locked.push(account.id); }
          const input = validateFlowInput(value, await flowBrowser.catalog());
          const context = await flowMedia.createJob(input, accountId, value.projectId ?? 'default'), { job } = context, controller = new AbortController();
          const generation = new FlowGeneration(flowAccounts, flowBrowser, flowMedia, pool, automatic);
          job.automatic = automatic; job.accountPool = pool.map(({ id, name }) => ({ id, name })); await flowMedia.saveJob(job);
          const handle = { job, controller, done: null }; flowActive = handle; controllers.add(controller);
          handedOff = true;
          handle.done = Promise.resolve().then(async () => {
            let current;
            try {
              for (const item of job.items) {
                controller.signal.throwIfAborted(); current = item; item.status = 'running'; job.stage = `Đang tạo ${input.kind === 'image' ? 'ảnh' : 'video'} ${item.index + 1}/${job.items.length}…`; await flowMedia.saveJob(job);
                const { result, output } = await generation.generate(input, context, item, controller.signal);
                if (typeof result.media_id === 'string' && /^[a-z0-9_-]{1,160}$/i.test(result.media_id)) item.operationId = result.media_id;
                await flowMedia.addResult(result, input, context, item, output); item.status = 'success'; await flowMedia.saveJob(job);
              }
              job.status = 'success'; job.stage = 'Đã lưu kết quả Flow.';
            } catch (error) {
              const cancelled = controller.signal.aborted;
              job.error = cancelled ? 'Đã dừng chờ trên máy. Flow có thể vẫn xử lý yêu cầu đã gửi; ứng dụng không tự gửi lại.' : String(error.message ?? 'Flow chưa hoàn tất tác vụ.').slice(0, 700);
              if (current?.status === 'running') Object.assign(current, { status: cancelled ? 'cancelled' : 'error', error: job.error, charged: error.charged ?? 'maybe', ...(error.operationId ? { operationId: error.operationId } : {}) });
              job.status = job.items.some(item => item.media.length) ? 'partial' : cancelled ? 'cancelled' : 'error';
              for (const item of job.items) if (item.status === 'pending') item.status = 'skipped';
            } finally {
              job.finishedAt = new Date().toISOString();
              if (job.status === 'success') { try { await flowMedia.clearWork(job.id); } catch { job.warning = 'Kết quả đã lưu; chưa dọn được tệp tải tạm của tác vụ.'; } }
              await generation.updateCredits(controller.signal);
              try { await flowMedia.saveJob(job); } catch { job.error = (job.error ?? '') + ' Chưa lưu được trạng thái tác vụ vào máy.'; }
              for (const id of locked) flowBusy.delete(id); controllers.delete(controller); flowActive = null; salesVideoQueue.kick();
            }
          });
          return send(response, 202, { job });
        } finally { if (!handedOff) for (const id of locked) flowBusy.delete(id); flowStarting = false; salesVideoQueue.kick(); }
      }
      if (route === '/api/flow/accounts' && request.method === 'GET') return send(response, 200, await flowSummary());
      if (route === '/api/flow/accounts' && request.method === 'POST') {
        if (operation === 'cleaning-flow-cache') return send(response, 409, { error: 'Chờ dọn dẹp hoàn tất trước khi thay đổi tài khoản.' });
        const account = await flowAccounts.create(await readJSON(request)); return send(response, 201, { account, ...await flowSummary() });
      }
      if (route === '/api/flow/accounts/cleanup' && request.method === 'POST') {
        if (operation || flowStarting || flowActive || flowFileWrites || flowBusy.size) return send(response, 409, { error: 'Chờ tác vụ hiện tại hoàn tất trước khi dọn dẹp.' });
        operation = 'cleaning-flow-cache'; flowStarting = true;
        try {
          const summary = await flowSummary();
          if (summary.accounts.some(account => account.busy)) return send(response, 409, { error: 'Chờ đăng nhập hoặc kiểm tra tài khoản hoàn tất trước khi dọn dẹp.' });
          await flowBrowser.closeAll();
          const cleanup = await new Promise((resolve, reject) => {
            execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'scripts/clean-flow-cache.ps1'), '-FromApp', '-StudioRoot', directory],
              { windowsHide: true, timeout: 300000, maxBuffer: 65536 }, (error, stdout) => {
                if (error) return reject(new Error('Chưa dọn xong cache. Hãy đóng các cửa sổ Flow và thử lại.'));
                try { resolve(JSON.parse(stdout)); }
                catch { reject(new Error('Chưa đọc được kết quả dọn dẹp. Hãy làm mới danh sách tài khoản.')); }
              });
          });
          return send(response, 200, { cleanup, ...await flowSummary() });
        } finally { flowStarting = false; finishOperation(); salesVideoQueue.kick(); }
      }
      const flowMatch = /^\/api\/flow\/accounts\/([^/]+)(?:\/(open|check|close))?$/.exec(route);
      if (flowMatch) {
        if (operation === 'cleaning-flow-cache') return send(response, 409, { error: 'Chờ dọn dẹp hoàn tất trước khi thao tác tài khoản.' });
        const [, id, action] = flowMatch; await flowAccounts.get(id);
        if (flowBusy.has(id)) return send(response, 409, { error: 'Tài khoản Flow đang có thao tác. Hãy chờ thao tác đó hoàn tất.' });
        flowBusy.add(id);
        try {
          if (!action && request.method === 'PATCH') await flowAccounts.update(id, await readJSON(request));
          else if (!action && request.method === 'DELETE') { await flowBrowser.close(id); await flowBrowser.removeAlias?.(id); await flowAccounts.remove(id); }
          else if (request.method === 'POST' && action) {
            if (action === 'open') await flowBrowser.open(id);
            if (action === 'check') await flowAccounts.checked(id, await flowBrowser.check(id));
            if (action === 'close') await flowBrowser.close(id);
          } else return send(response, 405, { error: 'Thao tác tài khoản Flow không hợp lệ.' });
        } finally { flowBusy.delete(id); salesVideoQueue.kick(); }
        return send(response, 200, await flowSummary());
      }
      if (route === '/api/codex-session') {
        if (request.method === 'GET') return send(response, 200, publicSession(await codexStore.read()));
        if (['POST', 'DELETE'].includes(request.method)) {
          if (operation) return send(response, 409, { error: 'Chờ tác vụ hiện tại hoàn tất trước khi đổi phiên Codex.' });
          operation = 'codex-session';
          try {
            if (request.method === 'DELETE') { await codexStore.remove(); return send(response, 200, { connected: false }); }
            const session = parseCodexSession((await readJSON(request))?.session);
            await codexStore.save(session);
            return send(response, 200, publicSession(session));
          } finally { finishOperation(); }
        }
      }
      if (route === '/api/script-backend') {
        if (request.method === 'GET') {
          const [backend, codex, agy] = await Promise.all([readScriptBackend(), codexStore.read(), agyCliStatus()]);
          return send(response, 200, { ...backend, codex: publicSession(codex), agy });
        }
        if (request.method === 'PUT') {
          if (operation) return send(response, 409, { error: 'Chờ tác vụ hiện tại hoàn tất trước khi đổi cấu hình viết kịch bản.' });
          const next = await saveScriptBackend(await readJSON(request));
          const [codex, agy] = await Promise.all([codexStore.read(), agyCliStatus()]);
          return send(response, 200, { ...next, codex: publicSession(codex), agy });
        }
      }
      if (route === '/api/products' && request.method === 'GET') {
        await productReady;
        const records = (await productWorkflow.list(url.searchParams.get('bot'))).filter(product => !url.searchParams.has('project') || product.projectId === url.searchParams.get('project'));
        return send(response, 200, { products: records.map(({ id, botId, name, channelId, status, stage, completed, createdAt, projectId, conversationId, videos }) => ({ id, botId, name, channelId, status, stage: salesVideoQueue.stage({ id, status, stage }), completed, createdAt, projectId, conversationId, videoCount: (videos ?? []).filter(item => item.status === 'success').length })) });
      }
      if (route === '/api/sales/guide' && request.method === 'GET') return send(response, 200, publicGuide(await salesGuide.get()));
      if (route === '/api/sales/guide' && request.method === 'PUT') return send(response, 200, publicGuide(await salesGuide.save(await readJSON(request, 2 * 1024 * 1024))));
      if (route === '/api/sales/kol-images') {
        if (request.method === 'GET') return send(response, 200, { images: await salesKolImages.list() });
        if (request.method === 'POST') return send(response, 201, { image: await salesKolImages.save(await readJSON(request, 7 * 1024 * 1024)) });
      }
      const kolImageMatch = /^\/api\/sales\/kol-images\/([^/]+)$/.exec(route);
      if (kolImageMatch) {
        const [, id] = kolImageMatch;
        if (request.method === 'GET') return send(response, 200, { image: await salesKolImages.get(id) });
        if (request.method === 'DELETE') {
          await salesKolImages.remove(id);
          return send(response, 200, { images: await salesKolImages.list() });
        }
      }
      if (route === '/api/products' && request.method === 'POST') {
        await productReady;
        const input = validateProductInput(await readJSON(request, 32 * 1024 * 1024));
        const existing = await productWorkflow.existing(input);
        if (existing && existing.status !== 'draft') return send(response, 200, { product: await productWithCurrentNotice(existing) });
        if (existing && input.settings === undefined) throw new Error('Thêm cài đặt video trước khi bắt đầu tạo từ bản nháp.');
        if (productWrites.has(input.requestId)) return send(response, 409, { error: 'Đang lưu bản nháp này. Hãy thử lại sau khi lưu xong.' });
        if (input.settings !== undefined) {
          const order = ++preparationOrder;
          preparationQueue.set(input.requestId, null);
          productWrites.add(input.requestId);
          try {
            const guide = await salesGuide.get();
            if (!guide.templates.length) throw new Error('Thêm tài liệu trong mục Hướng dẫn & mẫu trước khi tạo nội dung.');
            const settings = validateSalesVideo(input.settings, await flowBrowser.catalog());
            const kolImageId = input.kolImageId === undefined ? existing?.kolImageId : input.kolImageId;
            const product = await productWorkflow.createSales(input, guide, settings, await salesKolImages.get(kolImageId), order);
            preparationQueue.set(input.requestId, product);
            return send(response, 202, { product: publicProduct(product) });
          } catch (error) {
            preparationQueue.delete(input.requestId);
            throw error;
          } finally {
            productWrites.delete(input.requestId);
            kickPreparation();
          }
        }
        if (operation) return send(response, 409, { error: 'Đang có tác vụ. Hãy chờ hoặc dừng tác vụ hiện tại.' });
        operation = 'product'; botBusyId = input.botId;
        productWrites.add(input.requestId);
        try {
          const sessions = await productSessions();
          const product = await productWorkflow.create(input, sessions);
          followProduct(); return send(response, 202, { product: publicProduct(product) });
        } catch (error) { botBusyId = null; finishOperation(); throw error; }
        finally { productWrites.delete(input.requestId); }
      }
      const productMatch = /^\/api\/products\/([0-9a-f-]{36})(?:\/(draft|references|cancel|image-revisions|images|videos|video-prompts|resume)(?:\/(\d+))?)?$/.exec(route);
      if (productMatch) {
        await productReady;
        const [, id, action, imageIndex] = productMatch;
        if (action === 'draft' && imageIndex === undefined && request.method === 'PUT') {
          const input = await readJSON(request, 32 * 1024 * 1024);
          if (productWrites.has(id)) return send(response, 409, { error: 'Bộ này đang được lưu hoặc bắt đầu tạo nội dung. Hãy thử lại sau.' });
          productWrites.add(id);
          try { return send(response, 200, { product: publicProduct(await productWorkflow.saveDraft(id, input)) }); }
          finally { productWrites.delete(id); }
        }
        if (!action && request.method === 'DELETE') {
          if (operation || productWrites.has(id) || flowStarting || flowActive || flowFileWrites || productHandle(id)) return send(response, 409, { error: 'Chờ hoặc dừng tác vụ trước khi xóa bộ sản phẩm.' });
          operation = 'deleting-product'; flowStarting = true;
          productWrites.add(id);
          try {
            const product = await productWorkflow.get(id).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
            if (product) await productWorkflow.remove(product);
            salesVideoQueue.remove(id);
            return send(response, 200, { deleted: id });
          } finally { productWrites.delete(id); flowStarting = false; finishOperation(); salesVideoQueue.kick(); }
        }
        const rewriteVideoPrompts = action === 'video-prompts' && imageIndex === undefined;
        if (request.method === 'POST' && (rewriteVideoPrompts || action === 'resume' || (action === 'videos' && imageIndex !== undefined))) {
          if (closing || productWrites.has(id) || productHandle(id)) return send(response, 409, { error: 'Bộ này đang được xử lý. Hãy chờ hoặc dừng tác vụ của bộ này.' });
          productWrites.add(id);
          try {
            const product = await productWorkflow.get(id);
            if (runningProduct(product)) return send(response, 409, { error: 'Bộ này vẫn có tác vụ đang chạy hoặc đang chờ lượt.' });
            if (rewriteVideoPrompts) {
              const session = await productScriptSession();
              if (closing) return send(response, 409, { error: 'Ứng dụng đang khởi động lại.' });
              return send(response, 202, { product: publicProduct(productWorkflow.rewriteSalesVideoPrompts(product, session)) });
            }
            const input = await readJSON(request);
            if (closing) return send(response, 409, { error: 'Ứng dụng đang khởi động lại.' });
            if (action === 'resume' && imageIndex === undefined && product.settings && needsSalesImages(product)) {
              const hasRevisions = product.items.some(item => item.revision);
              product.preparationOrder = ++preparationOrder;
              product.status = 'queuedPreparation';
              product.stage = hasRevisions ? 'Đang chờ lượt chỉnh ảnh.' : 'Đang chờ lượt tạo các ảnh còn thiếu.';
              delete product.error;
              preparationQueue.set(id, null);
              try {
                await productWorkflow.save(product);
                preparationQueue.set(id, product);
              } catch (error) {
                preparationQueue.delete(id);
                throw error;
              }
              return send(response, 202, { product: publicProduct(product) });
            }
            const value = product.settings ? { ...product.settings, accountId: input?.accountId ?? product.settings.accountId } : input?.settings;
            const settings = validateSalesVideo(value, await flowBrowser.catalog());
            if (!product.settings) {
              if (product.completed !== 7 || !Number.isInteger(input?.templateIndex)) throw new Error('Bộ cũ cần đủ 7 ảnh và một mẫu video để tiếp tục.');
              await productWorkflow.upgradeSales(product, settings, await salesGuide.get(), input.templateIndex);
            }
            const sessions = product.videos.length ? {} : { codex: await productScriptSession() };
            if (closing) return send(response, 409, { error: 'Ứng dụng đang khởi động lại.' });
            const result = await productWorkflow.resumeSales(product, sessions, settings, imageIndex === undefined ? undefined : Number(imageIndex), input?.prompt);
            return send(response, 202, { product: publicProduct(result) });
          } finally {
            productWrites.delete(id);
            kickPreparation();
          }
        }
        const handle = productHandle(id);
        const product = handle?.product ?? await productWorkflow.get(id);
        if (!action && request.method === 'GET') {
          if (handle && (!runningProduct(product) || handle === productWorkflow.videoPreparations.get(id) && product.status === 'queuedVideos')) await handle.done;
          return send(response, 200, { product: await productWithCurrentNotice(product) });
        }
        if (action === 'references' && request.method === 'GET') return send(response, 200, { images: await productWorkflow.references(product) });
        if (action === 'cancel' && request.method === 'POST') {
          if (productWrites.has(id)) return send(response, 409, { error: 'Đang lưu bộ này. Hãy thử dừng lại sau khi lưu xong.' });
          const current = productHandle(id);
          if (current) current.controller.abort();
          const cancelled = current ? null : preparationQueue.has(id) ? await cancelPreparation(id) : await salesVideoQueue.cancel(id);
          return send(response, 200, { product: publicProduct(current?.product ?? cancelled ?? product) });
        }
        if (action === 'image-revisions' && imageIndex !== undefined && request.method === 'PUT') {
          if (closing || productWrites.has(id) || productHandle(id)) return send(response, 409, { error: 'Dừng quy trình của bộ này trước khi lưu yêu cầu chỉnh ảnh.' });
          productWrites.add(id);
          try {
            const input = await readJSON(request);
            const current = await productWorkflow.get(id);
            await productWorkflow.saveImageRevision(current, Number(imageIndex), input?.request);
            return send(response, 200, { product: publicProduct(current) });
          } finally { productWrites.delete(id); }
        }
        if (action === 'images' && imageIndex !== undefined && request.method === 'POST') {
          if (operation || productWrites.has(id) || productHandle(id)) return send(response, 409, { error: 'Chờ hoặc dừng tác vụ hiện tại trước khi tạo lại ảnh.' });
          operation = 'product'; botBusyId = product.botId;
          productWrites.add(id);
          try { const input = await readJSON(request); const result = await productWorkflow.retry(id, Number(imageIndex), input?.prompt, await productImageSession()); followProduct(); return send(response, 202, { product: publicProduct(result) }); }
          catch (error) { botBusyId = null; finishOperation(); throw error; }
          finally { productWrites.delete(id); }
        }
      }
      if (route === '/api/bots' && request.method === 'GET') return send(response, 200, { bots: await bots.list() });
      if (route === '/api/bots' && request.method === 'POST') return send(response, 201, { bot: await bots.create(await readJSON(request)) });
      const botMatch = /^\/api\/bots\/([^/]+)(?:\/(files|messages|conversations)(?:\/([^/]+))?)?$/.exec(route);
      if (botMatch) {
        const [, id, section, fileId] = botMatch;
        const conversationId = url.searchParams.get('conversation') ?? 'default';
        if (!section && request.method === 'GET') return send(response, 200, { bot: await bots.get(id), history: await bots.recoverHistory(id, bootAt, conversationId), conversations: await bots.conversations(id), conversationId, job: botActive?.job.botId === id ? botActive.job : null });
        if (botBusyId === id && (['PUT', 'DELETE'].includes(request.method) || ['files', 'conversations'].includes(section) && request.method === 'POST')) return send(response, 409, { error: 'Dừng hoặc chờ bot trả lời xong trước khi thay đổi cấu hình, tệp hoặc lịch sử.' });
        if (section === 'conversations' && request.method === 'POST' && !fileId) return send(response, 201, { conversation: await bots.createConversation(id) });
        if (section === 'messages' && fileId && request.method === 'GET') { const image = await bots.messageImage(id, fileId, url.searchParams.get('image')); response.writeHead(200, { 'Content-Type': image.mime }); return response.end(image.bytes); }
        if (!section && request.method === 'PUT') return send(response, 200, { bot: await bots.update(id, await readJSON(request)) });
        if (!section && request.method === 'DELETE') { await bots.remove(id); return send(response, 200, { deleted: id }); }
        if (section === 'files' && !fileId && request.method === 'POST') {
          const input = await readJSON(request, 32 * 1024 * 1024); return send(response, 200, { bot: await bots.addFiles(id, input?.files) });
        }
        if (section === 'files' && fileId && request.method === 'GET') {
          const file = await bots.file(id, fileId); response.writeHead(200, { 'Content-Type': file.mime }); return response.end(file.bytes);
        }
        if (section === 'files' && fileId && request.method === 'DELETE') return send(response, 200, { bot: await bots.removeFile(id, fileId) });
        if (section === 'messages' && !fileId && request.method === 'DELETE') { await bots.clearHistory(id, conversationId); return send(response, 200, { history: [] }); }
        if (section === 'messages' && !fileId && request.method === 'POST') {
          if (operation) return send(response, 409, { error: 'Đang có tác vụ. Hãy chờ hoặc dừng tác vụ hiện tại.' });
          operation = 'starting-bot'; botBusyId = id;
          try {
            const input = await readJSON(request, 32 * 1024 * 1024);
            if (typeof input?.message !== 'string' || !input.message.trim() || input.message.length > 100000) throw new Error('Tin nhắn từ 1 đến 100.000 ký tự.');
            const session = await productScriptSession();
            const payload = await buildBotPayload(bots, id, input.message, input.images, conversationId);
            const turn = await bots.startTurn(id, input.message, input.images, conversationId), controller = new AbortController();
            const job = { id: turn.id, botId: id, conversationId, model: BOT_MODEL, status: 'running', text: '', createdAt: turn.createdAt };
            const handle = { job, controller, done: null }; botActive = handle; controllers.add(controller); botJobs.set(job.id, job); operation = 'chatbot';
            if (botJobs.size > 50) botJobs.delete(botJobs.keys().next().value);
            handle.done = Promise.resolve().then(async () => {
              try {
                const result = await botReply(session.token, payload, controller.signal, text => { job.text = text; }, undefined, session.accountId);
                controller.signal.throwIfAborted(); job.text = result.text; job.model = result.model;
                await bots.finishTurn(id, turn.id, { assistant: result.text, status: 'success', model: result.model, responseId: result.responseId });
                job.status = 'success';
              } catch (error) {
                const status = controller.signal.aborted ? 'cancelled' : 'error';
                job.error = controller.signal.aborted ? 'Đã dừng chờ trên máy. ChatGPT có thể vẫn xử lý tin nhắn; ứng dụng không tự gửi lại.' : String(error.message ?? 'Không hoàn tất câu trả lời.').includes(session.token) ? 'Không kết nối được ChatGPT.' : String(error.message ?? 'Không hoàn tất câu trả lời.').slice(0, 500);
                try { await bots.finishTurn(id, turn.id, { assistant: job.text, status, error: job.error }); }
                catch { job.error += ' Không lưu được trạng thái vào máy.'; }
                job.status = status;
              } finally { controllers.delete(controller); botActive = null; botBusyId = null; finishOperation(); }
            });
            return send(response, 202, { job, turn });
          } catch (error) { botBusyId = null; finishOperation(); throw error; }
        }
      }
      const botJobMatch = /^\/api\/bot-jobs\/([0-9a-f-]{36})$/.exec(route);
      if (botJobMatch && ['GET', 'DELETE'].includes(request.method)) {
        const job = botJobs.get(botJobMatch[1]);
        if (request.method === 'DELETE' && botActive?.job.id === botJobMatch[1]) botActive.controller.abort();
        return send(response, job ? 200 : 404, job ? { job } : { error: 'Không tìm thấy lượt trả lời; hãy mở lại bot để đọc lịch sử đã lưu.' });
      }
      if (request.method === 'GET' && route === '/api/projects') return send(response, 200, { projects: await standaloneProjects(projects, 'images') });
      if (request.method === 'POST' && route === '/api/projects') {
        const input = await readJSON(request);
        return send(response, 201, { project: await projects.create(input?.name) });
      }
      const projectMatch = /^\/api\/projects\/([^/]+)$/.exec(route);
      if (projectMatch && request.method === 'DELETE') {
        if (operation) return send(response, 409, { error: 'Hãy chờ tác vụ hiện tại hoàn tất hoặc dừng tạo ảnh trước khi xóa dự án.' });
        operation = 'deleting-project';
        try {
          await requireStandaloneProject(projects, 'images', projectMatch[1]);
          const deleted = await projects.remove(projectMatch[1]);
          return send(response, 200, { deleted: deleted.id });
        } finally { finishOperation(); }
      }
      if (request.method === 'POST' && route === '/api/session') {
        if (operation) return send(response, 409, { error: 'Chờ tác vụ hiện tại hoàn tất trước khi đổi phiên.' });
        operation = 'session';
        try {
          const input = await readJSON(request), session = parseSession(input?.session);
          if (input.name !== undefined && (typeof input.name !== 'string' || input.name.length > 80)) throw new Error('Tên tài khoản tối đa 80 ký tự.');
          if (input.name?.trim()) session.name = input.name.trim();
          await store.save(session);
          return send(response, 200, publicSession(session));
        } finally { finishOperation(); }
      }
      if (request.method === 'DELETE' && route === '/api/session') {
        if (operation) return send(response, 409, { error: 'Chờ tác vụ hiện tại hoàn tất trước khi xóa phiên.' });
        operation = 'session';
        try { await store.remove(); return send(response, 200, { connected: false }); }
        finally { finishOperation(); }
      }
      if (request.method === 'POST' && route === '/api/session/check') {
        if (operation) return send(response, 409, { error: 'Đang có tác vụ sử dụng phiên.' });
        operation = 'check';
        const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 150_000);
        controllers.add(controller);
        try {
          const result = await useSession(controller.signal, async (transport, session) => {
            const profile = await verifySession(transport);
            const verified = { ...session, ...profile, verifiedAt: new Date().toISOString() };
            await store.save(verified);
            return { ...publicSession(verified), remaining: profile.remaining };
          });
          return send(response, 200, result);
        } finally { clearTimeout(timeout); controllers.delete(controller); finishOperation(); }
      }
      if (request.method === 'POST' && route === '/api/jobs') {
        if (operation) return send(response, 409, { error: 'Đang có tác vụ. Hãy đợi hoặc hủy tác vụ hiện tại.' });
        operation = 'starting';
        try {
          const requestInput = await readJSON(request, 32 * 1024 * 1024);
          const project = await projects.get(requestInput?.projectId ?? 'default');
          let inputs;
          if (project.productId) {
            const product = await productWorkflow.get(project.productId);
            const prompts = validatePrompts(requestInput.prompts);
            const { sceneIndices, referenceMode, ratio, model } = requestInput;
            if (referenceMode !== 'by-scene' || !Array.isArray(sceneIndices) || sceneIndices.length !== prompts.length) {
              throw new Error('Thiếu thông tin cảnh KOL. Hãy tải lại trang rồi thử lại.');
            }
            if (requestInput.references !== undefined) {
              throw new Error('Chọn ảnh của từng cảnh KOL tại mục B của prompt.');
            }
            const savedScenes = new Map(product.items.map(item => [item.index, item]));
            const numbered = sceneIndices.filter(index => index !== null);
            if (new Set(numbered).size !== numbered.length || numbered.some(index => !savedScenes.has(index))) {
              throw new Error('Danh sách cảnh KOL không hợp lệ. Hãy tải lại trang.');
            }
            const scenes = prompts.map((prompt, position) => {
              const index = sceneIndices[position], saved = savedScenes.get(index);
              return { index, prompt, referenceIds: prompt === saved?.prompt ? saved.referenceIds : undefined };
            });
            inputs = await productWorkflow.prepareImageInputs(product, scenes, { ratio, model });
          } else {
            inputs = validateBatchInput(requestInput);
          }
          const session = await store.read();
          if (!session) throw new Error('Hãy nhập Session JSON trước.');
          if (session.expiresAt !== undefined && session.expiresAt <= Date.now()) throw new Error('Phiên đã hết hạn. Hãy nhập phiên mới.');
          const controller = new AbortController();
          controllers.add(controller);
          const job = { id: randomUUID(), projectId: project.id, status: 'running', stage: 'Đang kết nối ChatGPT', createdAt: new Date().toISOString(),
            total: inputs.length, completed: 0,
            items: inputs.map(input => ({ id: randomUUID(), prompt: input.prompt, referenceCount: input.references.length, status: 'pending' })),
          };
          const handle = { job, controller, done: null };
          active = handle; jobs.set(job.id, job); operation = 'generating';
          if (jobs.size > 50) jobs.delete(jobs.keys().next().value);
          handle.done = Promise.resolve().then(async () => {
            try {
              await runImageBatch({ inputs, job, project, session, connect, signal: controller.signal });
            } finally {
              controllers.delete(controller); active = null; finishOperation();
            }
          });
          return send(response, 202, { job });
        } catch (error) { finishOperation(); throw error; }
      }
      const match = /^\/api\/jobs\/([0-9a-f-]{36})$/.exec(route);
      if (match && request.method === 'GET') {
        const job = jobs.get(match[1]);
        return send(response, job ? 200 : 404, job ? { job } : { error: 'Không tìm thấy tác vụ.' });
      }
      if (match && request.method === 'DELETE') {
        if (active?.job.id === match[1]) active.controller.abort();
        const job = jobs.get(match[1]);
        return send(response, job ? 200 : 404, job ? { job } : { error: 'Không tìm thấy tác vụ.' });
      }
      if (request.method === 'GET' && route === '/api/images') {
        const project = await projects.get(url.searchParams.get('projectId') ?? 'default');
        const files = await readdir(project.directory, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
        const entries = await Promise.all(files.filter(file => file.isFile() && imageName.test(file.name)).map(async file => {
          try { return { filename: file.name, modified: (await stat(path.join(project.directory, file.name), { bigint: true })).mtimeNs }; }
          catch (error) { if (error.code === 'ENOENT') return null; throw error; }
        }));
        const ordered = entries.filter(Boolean).sort((a, b) => a.modified > b.modified ? -1 : a.modified < b.modified ? 1 : a.filename.localeCompare(b.filename));
        return send(response, 200, { projectId: project.id, images: ordered.map(entry => entry.filename) });
      }
      if (['GET', 'DELETE'].includes(request.method) && route.startsWith('/images/')) {
        const filename = route.slice('/images/'.length);
        if (!imageName.test(filename)) return send(response, 400, { error: 'Tên file không hợp lệ.' });
        const project = await projects.get(url.searchParams.get('projectId') ?? 'default');
        if (request.method === 'DELETE') {
          await unlink(path.join(project.directory, filename)).catch(error => { if (error.code !== 'ENOENT') throw error; });
          return send(response, 200, { deleted: filename });
        }
        const bytes = await readFile(path.join(project.directory, filename));
        response.writeHead(200, { 'Content-Type': mime[path.extname(filename)] });
        return response.end(bytes);
      }
      send(response, 404, { error: 'Không tìm thấy đường dẫn.' });
    } catch (error) {
      const status = error.code === 'ENOENT' ? 404 : 400;
      if (!response.headersSent) send(response, status, { error: error.message?.slice(0, 500) ?? 'Không hoàn tất thao tác.' });
      else response.end();
    }
  });
  return {
    server,
    async close() {
      closing = true;
      const closingQueue = salesVideoQueue.close();
      for (const controller of controllers) controller.abort();
      const videoPreparations = [...productWorkflow.videoPreparations.values()];
      for (const handle of videoPreparations) handle.controller.abort();
      await active?.done;
      await botActive?.done;
      await flowActive?.done;
      await productWorkflow.active?.done;
      await closingQueue;
      await Promise.allSettled(videoPreparations.map(handle => handle.done));
      await flowBrowser.closeAll();
      await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeIdleConnections?.();
      });
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  // A controlled restart can keep tabs with unsaved forms connected.
  const uiCapability = process.env.PHOMAX_RESTART_UI_CAPABILITY;
  delete process.env.PHOMAX_RESTART_UI_CAPABILITY;
  let app;
  const onReload = async capability => {
    await app.close();
    const runtimeDirectory = path.join(root, '.data');
    await mkdir(runtimeDirectory, { recursive: true });
    const outFd = openSync(path.join(runtimeDirectory, 'server.log'), 'a');
    const errFd = openSync(path.join(runtimeDirectory, 'server-error.log'), 'a');
    try {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], {
        cwd: root,
        detached: true,
        windowsHide: true,
        stdio: ['ignore', outFd, errFd],
        env: { ...process.env, PHOMAX_RESTART_UI_CAPABILITY: capability },
      });
      await writeFile(path.join(runtimeDirectory, 'server.pid'), `${child.pid}\n`);
      child.unref();
    } finally {
      closeSync(outFd);
      closeSync(errFd);
    }
    process.exit(0);
  };
  app = createApp({ uiCapability, onReload });
  app.server.listen(3210, '127.0.0.1', () => console.log('Phomax: http://127.0.0.1:3210'));
  app.server.on('error', error => {
    console.error(error.code === 'EADDRINUSE' ? 'Cổng 3210 đang được sử dụng. Mở http://127.0.0.1:3210 hoặc dừng ứng dụng cũ.' : error.message);
    process.exitCode = 1;
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { app.close().catch(() => { process.exitCode = 1; }); });
}
