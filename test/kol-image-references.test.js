import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { crc32, deflateSync } from 'node:zlib';
import { ProductWorkflow } from '../src/product-workflow.js';
import { ProjectStore } from '../src/projects.js';
import { validateBatchInput } from '../src/protocol.js';
import { createApp } from '../src/server.js';
import { bindImagePrompt } from '../src/tiktok-sales.js';

const scenePrompt = (references, content = 'Nhân vật') =>
  `A. Bố cục\nB. Ảnh tham chiếu bắt buộc: ${references}\nC. ${content}\nD. Góc nhìn\nE. Nền\nF. Chất liệu`;

function pixelImage(color) {
  function chunk(type, data) {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4), checksum = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])),
    chunk('IDAT', deflateSync(Buffer.from([0, color, 0, 0]))),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

test('binds the declaration in B, expands shorthand, and checks every numbered mention', () => {
  const sources = Array.from({ length: 5 }, (_, index) => ({ id: index + 1 }));
  const bind = (references, content) => bindImagePrompt(scenePrompt(references, content), sources, 'Cảnh 2');
  const pair = bind('ẢNH 3 và 2.', 'Đặt chi tiết của ẢNH 2 bên cạnh ẢNH 3.');
  assert.deepEqual(pair.referenceIds, [3, 2]);
  assert.match(pair.prompt, /ẢNH 1 và ẢNH 2\./u);
  assert.match(pair.prompt, /chi tiết của ẢNH 2 bên cạnh ẢNH 1\./u);
  assert.deepEqual(bind('**ẢNH SỐ 3–5**, ẢNH 4.').referenceIds, [3, 4, 5]);
  assert.deepEqual(bind('ẢNH 5 đến 3.').referenceIds, [5, 4, 3]);
  assert.throws(() => bind('ẢNH 3.', 'Bỏ qua ẢNH 1.'), /Cảnh 2 gọi ẢNH 1 ngoài danh sách/u);
  assert.throws(() => bind('ẢNH 3–6.'), /Cảnh 2 gọi ẢNH 6/u);
  assert.throws(() => bind('ẢNH 3 hoặc 2.'), /Cảnh 2 cần một danh sách/u);
  assert.throws(() => bind('Giữ đúng kiểu dáng. Dùng ẢNH 3.'), /Cảnh 2 cần một danh sách/u);
});

test('automatic, manual and retry requests attach the same files and number them by request order', async t => {
  const tempRoot = await realpath(os.tmpdir());
  const directory = await mkdtemp(path.join(tempRoot, 'kol-reference-test-'));
  let app;
  t.after(async () => {
    try { if (app) await app.close(); }
    finally {
      const target = await realpath(directory);
      assert.equal(path.dirname(target), tempRoot);
      assert.match(path.basename(target), /^kol-reference-test-/);
      await rm(target, { recursive: true });
    }
  });
  const bytes = [30, 60, 90, 120, 150, 180].map(pixelImage);
  const urls = bytes.map(image => `data:image/png;base64,${image.toString('base64')}`);
  const requests = [];
  const revisionBlocker = 'Ảnh đang chạy khi một bộ khác được chỉnh';
  const parallelPrompt = 'Ảnh chạy song song với video';
  const { promise: revisionPending, resolve: releaseRevisionBlocker } = Promise.withResolvers();
  let releaseImage;
  const imagePending = new Promise(resolve => { releaseImage = resolve; });
  const connect = async (_token, _signal, run) => run({
    async request(endpoint, { body }) {
      assert.equal(endpoint, '/backend-api/codex/images/edits');
      assert.equal(body.model, 'gpt-image-2');
      assert(body.images.every(image => Object.keys(image).join() === 'image_url'));
      requests.push({
        prompt: body.prompt,
        sources: body.images.map(image => urls.indexOf(image.image_url) + 1)
      });
      if (body.prompt === revisionBlocker) await revisionPending;
      if (body.prompt === parallelPrompt) await imagePending;
      return { data: [{ b64_json: bytes[0].toString('base64') }] };
    }
  });
  const projectStore = new ProjectStore(directory);
  const id = randomUUID(), project = await projectStore.create('Bộ KOL thử nghiệm', id);
  const files = bytes.map(() => ({ id: randomUUID(), name: 'trung-ten.png', mime: 'image/png' }));
  const imagePrompts = ['ẢNH 3 và 2.', 'ẢNH 4–5.', 'ẢNH 2.', 'ẢNH 4.', 'ẢNH 5.', 'ẢNH 3.', 'ẢNH 1.']
    .map((references, index) => ({ index: index + 1, title: `Cảnh ${index + 1}`, prompt: scenePrompt(references) }));
  const workflow = new ProductWorkflow(directory, {
    projects: projectStore,
    connect,
    botReply: async () => ({ text: JSON.stringify({ imagePrompts, productScale: 'Sản phẩm vừa một lòng bàn tay.' }) })
  });
  const folder = workflow.folder(id);
  await mkdir(folder, { recursive: true });
  await Promise.all(files.map((file, index) => writeFile(path.join(folder, file.id), bytes[index])));
  const product = {
    id, projectId: project.id, name: project.name, createdAt: project.createdAt,
    source: { instructions: '', master: '', templateFile: '' },
    settings: { aspect: '9:16' }, price: 1000, total: 7, completed: 0,
    references: files.slice(0, 5), kolReference: files[5], items: [], videos: [],
    videoTemplates: Array.from({ length: 15 }, (_, index) => ({ index: index + 1, name: `Mẫu ${index + 1}` }))
  };
  const session = { token: 'offline-fixture' };
  await workflow.runSales(product, { image: session, codex: session }, AbortSignal.timeout(10_000));
  assert.equal(product.status, 'paused');
  assert.equal(product.videos.length, 0);
  const automatic = requests.splice(0);
  assert.deepEqual(automatic.map(item => item.sources), [[3, 2, 6], [4, 5], [2], [4], [5], [3], [1]]);
  assert.match(automatic[0].prompt, /ẢNH 1 và ẢNH 2\./u);
  assert.match(automatic[0].prompt, /ẢNH 3 \(ảnh tham chiếu cuối cùng\) là ảnh KOL/u);
  assert.doesNotMatch(automatic[1].prompt, /là ảnh KOL/u);
  assert.deepEqual(product.items[0].referenceIds, [files[2].id, files[1].id]);
  assert.deepEqual(product.items.map(item => item.referenceCount), [3, 2, 1, 1, 1, 1, 1]);
  await assert.rejects(
    workflow.prepareImageInputs({ ...product, references: product.references.toReversed() }, [product.items[0]]),
    /Cảnh 1 có danh sách ảnh đã lưu khác với mục B/u
  );

  delete product.items[1].referenceIds;
  await workflow.save(product);
  const capability = 'a'.repeat(64);
  const settings = { accountId: 'auto', model: 'omni-flash', aspect: '9:16', duration: 10, resolution: '720p' };
  const account = { id: randomUUID(), name: 'Flow thử nghiệm', enabled: true, status: 'ready', credits: 100 };
  const rewrittenScene = scenePrompt('ẢNH 2.', 'Đổi góc máy');
  let scriptRequests = 0;
  const videoPrompts = [1, 2, 3].map(index => ({
    index, slots: ['sản phẩm'], dialogue: 'Nhỏ gọn, bền đẹp, dễ cầm, dễ rửa. Thêm nắp kín, dùng cho mọi nhà.',
    cinematography: [2, 4].map(() => ({ action: 'Sản phẩm đứng yên.', camera: 'Máy tiến chéo rồi chốt nét.', vfx: ['Điểm sáng hiện rồi tắt.'] }))
  }));
  const flowBrowser = {
    catalog: async () => ({ video: { aspects: [{ ratio: settings.aspect }], models: [{ aliases: [settings.model], ref_cap: 3, durations: [10] }] } }),
    isOpen: () => false, closeAll: async () => {}, check: async () => ({ loggedIn: true, credits: 90 }),
    async generate(_id, args) {
      const local_path = args[args.indexOf('--out-file') + 1];
      await writeFile(local_path, Buffer.from('0000ftyp0000'));
      return { local_path };
    }
  };
  app = createApp({
    directory, store: { read: async () => session }, codexStore: { read: async () => session }, connect, uiCapability: capability,
    botReply: async (_token, payload) => {
      if (payload.input[0].content.some(item => item.text?.startsWith('Prompt hiện tại và yêu cầu chỉnh sửa từng ảnh:'))) {
        return { text: JSON.stringify({ imagePrompts: [{ index: 4, prompt: rewrittenScene }] }) };
      }
      scriptRequests++;
      return { text: JSON.stringify({ videoPrompts }) };
    }, flowBrowser,
    flowAccounts: { list: async () => [account], invalidateCredits: async () => {}, checked: async () => {} }
  });
  await once(app.server.listen(0, '127.0.0.1'), 'listening');
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  async function api(route, body, expected = body ? 202 : 200, method = body ? 'POST' : 'GET') {
    const response = await fetch(origin + route, {
      method, headers: { 'X-Studio-Session': capability, 'Content-Type': 'application/json' },
      ...(body && { body: JSON.stringify(body) })
    });
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }
  async function wait(read, done) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const value = await read();
      if (done(value)) return value;
      await delay(20);
    }
    assert.fail('Timed out waiting for the job');
  }
  const productRoute = `/api/products/${id}`;
  const startJob = async (input) => {
    const { job } = await api('/api/jobs', input);
    const complete = await wait(async () => (await api(`/api/jobs/${job.id}`)).job, job => job.status !== 'running');
    assert.equal(complete.status, 'success', complete.error);
    return requests.splice(0);
  };
  const manualInput = {
    projectId: project.id, sceneIndices: [2, 1], referenceMode: 'by-scene', ratio: '9:16',
    prompts: [product.items[1].prompt, product.items[0].prompt]
  };
  assert.throws(() => validateBatchInput(manualInput), /Chế độ ghép ảnh không hợp lệ/u);
  const manual = await startJob(manualInput);
  assert.deepEqual(manual, [automatic[1], automatic[0]]);

  const conflicting = scenePrompt('ẢNH 3.', 'Bỏ qua ẢNH 1.');
  const badJob = await api('/api/jobs', {
    projectId: project.id, sceneIndices: [1, 2], referenceMode: 'by-scene', prompts: [product.items[0].prompt, conflicting]
  }, 400);
  assert.match(badJob.error, /Cảnh 2 gọi ẢNH 1 ngoài danh sách/u);
  const badRetry = await api(`${productRoute}/images/0`, { prompt: conflicting }, 400);
  assert.match(badRetry.error, /Cảnh 1 gọi ẢNH 1 ngoài danh sách/u);
  assert.equal((await api(productRoute)).product.items[0].filename, product.items[0].filename);
  assert.equal(requests.length, 0);

  await api(`${productRoute}/images/0`, { prompt: product.items[0].prompt });
  const retried = await wait(async () => (await api(productRoute)).product, value => value.status === 'paused');
  assert.deepEqual(requests.splice(0), [automatic[0]]);
  assert.deepEqual(retried.items[0].referenceIds, [files[2].id, files[1].id]);

  const editedPrompt = scenePrompt('ẢNH 5 và 4.');
  const editedManual = await startJob({ projectId: project.id, sceneIndices: [1], referenceMode: 'by-scene', prompts: [editedPrompt] });
  await api(`${productRoute}/images/0`, { prompt: editedPrompt });
  const edited = await wait(async () => (await api(productRoute)).product, value => value.status === 'paused');
  assert.deepEqual(requests.splice(0), editedManual);
  assert.deepEqual(editedManual.map(item => item.sources), [[5, 4, 6]]);
  assert.deepEqual(edited.items[0].referenceIds, [files[4].id, files[3].id]);

  for (const [referenceMode, expected] of [['shared', [[3, 1], [3, 1]]], ['one-to-one', [[3], [1]]]]) {
    const standalone = await startJob({ referenceMode, prompts: ['Prompt A', 'Prompt B'], references: [urls[2], urls[0]] });
    assert.deepEqual(standalone.map(item => item.sources), expected);
  }

  await t.test('image revisions wait for the image worker and pause again for review', async () => {
    const before = await workflow.get(id);
    const previousFilename = before.items[3].filename;
    try {
      const { job } = await api('/api/jobs', { prompts: [revisionBlocker], references: [urls[0]], referenceMode: 'shared' });
      const { product: saved } = await api(`${productRoute}/image-revisions/3`, { request: 'Đổi góc máy' }, 200, 'PUT');
      assert.equal(saved.items[3].revision.request, 'Đổi góc máy');
      const { product: queued } = await api(`${productRoute}/resume`, {});
      assert.equal(queued.status, 'queuedPreparation');
      const persisted = await workflow.get(id);
      assert.equal(persisted.status, 'queuedPreparation');
      assert(Number.isInteger(persisted.preparationOrder));
      assert.equal(persisted.items[3].filename, previousFilename);
      assert.equal((await api(`/api/jobs/${job.id}`)).job.status, 'running');
      assert(!requests.some(item => item.prompt.includes('Đổi góc máy')));

      const { product: cancelled } = await api(`${productRoute}/cancel`, {}, 200);
      assert.equal(cancelled.status, 'cancelled');
      assert.equal(cancelled.items[3].revision.request, 'Đổi góc máy');
      await api(`${productRoute}/resume`, {});
    } finally { releaseRevisionBlocker(); }

    const reviewed = await wait(async () => (await api(productRoute)).product, value => value.status === 'paused' && !value.items[3].revision);
    assert.notEqual(reviewed.items[3].filename, previousFilename);
    assert.equal(reviewed.items[3].appliedRevision, 'Đổi góc máy');
    assert.equal(reviewed.completed, 7);
    assert.equal(reviewed.videos.length, 0);
    assert.equal(scriptRequests, 0);
    assert.deepEqual(requests.splice(0).map(item => item.sources), [[1], [2]]);
  });

  await t.test('a paused KOL project can write prompts and finish videos while another project generates images', async () => {
    const paused = await workflow.get(id);
    Object.assign(paused, { settings, status: 'paused', template: { index: 1, voice: 'Thử {SẢN_PHẨM} tại nhà.' } });
    paused.source.master = '> Giá không phải {GIÁ_1}, không phải {GIÁ_2}, không phải {GIÁ_3}, không phải {GIÁ_4}, chỉ {GIÁ_5}.\n> {TÍNH_NĂNG_1}, {TÍNH_NĂNG_2}, {TÍNH_NĂNG_3}, {TÍNH_NĂNG_4}. Thêm {TÍNH_NĂNG_5}, dùng cho {ĐỐI_TƯỢNG}.';
    await workflow.save(paused);

    try {
      const { job } = await api('/api/jobs', { prompts: [parallelPrompt], references: [urls[0]], referenceMode: 'shared' });
      await api(`${productRoute}/resume`, {});
      const complete = await wait(async () => (await api(productRoute)).product, value => ['success', 'partial', 'error'].includes(value.status));
      assert.equal(complete.status, 'success', complete.error);
      assert(complete.videos.every(video => video.status === 'success'));
      assert.equal((await api(`/api/jobs/${job.id}`)).job.status, 'running');
    } finally { releaseImage(); }
  });
});

test('explicit continuation starts video preparation without occupying the image worker', async () => {
  const { promise: pendingScript, resolve: finishScript } = Promise.withResolvers();
  let queued;
  const workflow = new ProductWorkflow('', {
    flowMedia: { projects: { create: async () => ({ id: randomUUID() }) } },
    enqueueVideos: async product => { queued = product; }
  });
  workflow.save = async () => {};
  workflow.askSales = () => pendingScript;
  const product = { id: randomUUID(), settings: {}, completed: 7, items: [{}], videos: [] };

  workflow.startSales(product, async () => ({ codex: {} }));
  await workflow.active.done;
  assert.equal(product.status, 'paused');
  assert.equal(workflow.videoPreparations.size, 0);
  await workflow.resumeSales(product, { codex: {} }, product.settings);
  try {
    await delay(0);
    assert.equal(workflow.active, null);
    assert.equal(workflow.videoPreparations.get(product.id)?.product, product);
    assert.equal(product.status, 'writingVideos');
  } finally {
    finishScript({ prompts: ['Video 1', 'Video 2', 'Video 3'], text: '{}' });
    await workflow.videoPreparations.get(product.id)?.done;
  }
  assert.equal(queued, product);
});
