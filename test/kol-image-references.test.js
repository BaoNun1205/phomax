import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { crc32, deflateSync } from 'node:zlib';
import { FlowMedia } from '../src/flow-media.js';
import { ProductWorkflow } from '../src/product-workflow.js';
import { ProjectStore } from '../src/projects.js';
import { validateBatchInput } from '../src/protocol.js';
import { createApp } from '../src/server.js';
import { bindImagePrompt, withSalesVideoScale } from '../src/tiktok-sales.js';
import { readVisualFilter } from '../src/sales-visual-filter.js';

const scenePrompt = (references, content = 'Nhân vật') =>
  `A. Bố cục\nB. Ảnh tham chiếu bắt buộc: ${references}\nC. ${content}\nD. Góc nhìn\nE. Nền\nF. Chất liệu`;

const imageProfile = (references, indices = [1, 2, 3, 4, 5, 6, 7]) => ({
  name: 'Kềm bấm móng kích thước lớn', facts: 'Bản to dùng để cắt móng.',
  variants: [
    {
      label: 'Lưỡi xéo', references: [1, 2, 3], identity: 'Lưỡi nghiêng so với thân.',
      evidence: [{ reference: 2, detail: 'Nhìn thấy độ nghiêng của lưỡi.' }],
      confusable: 'Kềm cắt da.', unknown: 'Chưa xác định vật liệu lò xo.',
      scales: [{ kind: 'description', axis: 'chiều dài toàn bộ', value: '6 cm' }]
    },
    {
      label: 'Lưỡi thẳng', references: [4, 5], identity: 'Lưỡi thẳng, thân màu đỏ.',
      evidence: [{ reference: 4, detail: 'Lưỡi thẳng khi nhìn từ trên.' }],
      scales: [{ kind: 'hand', reference: 4, axis: 'length', relativeTo: 'palmLength', ratio: 1 }]
    }
  ],
  scenes: references.map(([primary, ...support], position) => ({
    index: indices[position], variant: primary < 4 ? 1 : 2, primary,
    support: support.map(reference => ({ reference, role: 'đối chiếu đường viền lưỡi' })),
    placement: indices[position] === 1
      ? { mode: 'grip', holder: 'ngón cái và ngón trỏ', point: 'phần đuôi sản phẩm' }
      : { mode: 'surface', holder: 'mặt bàn', point: 'mặt lưng sản phẩm' },
    action: indices[position] === 1 ? 'Hướng mặt có nhãn về camera' : '',
    recognition: indices[position] === 4 ? 'Giữ trọn lưỡi và thân kềm trong góc thấy rõ độ lệch' : ''
  }))
});

test('visual filter strips ambiguous size labels and drops unsupported or cross-variant measurements', () => {
  const product = { description: 'Chiều dài 16 cm', references: [1, 2, 3, 4, 5] };
  const profile = imageProfile([[1], [4]], [1, 2]);
  const read = () => readVisualFilter(JSON.stringify(profile), product, [1, 2], false);
  assert.equal(read().name, 'Kềm bấm móng');
  assert.equal(read().facts, 'dùng để cắt móng.');
  assert.equal(read().scenes[0].scale, '');
  assert.deepEqual(read().scenes.map(scene => scene.variant.label), ['Lưỡi xéo', 'Lưỡi thẳng']);
  assert.equal(read().scenes[0].variant.confusable, 'Kềm cắt da.');
  assert.match(read().scenes[0].variant.unknown, /Chưa xác định vật liệu lò xo.*Chưa xác định kích thước/u);
  assert.equal(read().scenes[0].variant.evidence[0].reference, 2);
  assert.equal(read().scenes[1].scale, 'chiều dài sản phẩm xấp xỉ bằng chiều dài lòng bàn tay');
  profile.variants[1].scales = [{ kind: 'image', reference: 4, axis: 'Bề rộng lưỡi', value: '12 mm' }];
  assert.equal(read().scenes[1].scale, 'Bề rộng lưỡi 12 mm');
  assert.equal(read().scenes[1].variant.scales[0].reference, 4);
  profile.variants[1].scales[0].reference = 2;
  assert.equal(read().scenes[1].scale, '');
  profile.scenes[1].support.push({ reference: 2, role: 'đối chiếu hình dáng' });
  assert.throws(read, /Đầu lọc sản phẩm/u);
});

test('image prompts use capacity on its own and alongside dimensions and hand references', async () => {
  const product = {
    name: 'Serum 10ml và 120 ml', description: 'Chai 10 ml cao 6 cm.', settings: { aspect: '9:16' },
    references: [1, 2, 3, 4, 5].map(id => ({ id }))
  };
  const profile = imageProfile([[1, 2], [4]], [1, 2]);
  profile.variants[0].scales = [
    { kind: 'description', axis: 'chiều cao toàn bộ', value: '6 cm' },
    { kind: 'hand', reference: 2, axis: 'width', relativeTo: 'indexWidth', ratio: 1 },
    { kind: 'capacity', value: '10ml' }
  ];
  profile.variants[1].scales = [
    { kind: 'capacity', value: '0,1 L', reference: 4 },
    { kind: 'capacity', value: '20 ml' },
    { kind: 'capacity', value: '30 ml', reference: 2 },
    { kind: 'capacity', value: '50 g', reference: 4 }
  ];
  const { scenes } = readVisualFilter(JSON.stringify(profile), product, [1, 2], false);
  product.items = scenes.map(scene => ({
    index: scene.index, prompt: scenePrompt(`ẢNH ${scene.references.join(' và ẢNH ')}.`), visualScale: scene.scale, visualPlan: scene
  }));
  const workflow = new ProductWorkflow('', {});
  workflow.readReference = async () => ({ dataUrl: `data:image/png;base64,${pixelImage(1).toString('base64')}` });
  const [{ prompt: combined }, { prompt: capacityOnly }] = await workflow.prepareImageInputs(product, product.items);
  assert.match(combined, /chiều cao toàn bộ 6 cm.*bề ngang ngón trỏ.*dung tích 10ml/iu);
  assert.match(combined, /Mốc tỷ lệ tay lấy từ ẢNH 2.*làm chuẩn cho cả cảnh/u);
  assert.doesNotMatch(combined, /ảnh chính để giữ đúng biến thể và tỷ lệ/u);
  assert.match(capacityOnly, /dung tích 0,1 L.*hình dáng bao bì.*ước lượng/iu);
  assert.doesNotMatch(capacityOnly, /6 cm|20 ml|30 ml|50 g/u);
});

test('an unmeasured keychain keeps the original hand ratio, and an oversized reference blocks only its video', async () => {
  const product = {
    name: 'Móc khóa', description: 'Thân vuông và vòng xích.', settings: { aspect: '9:16' },
    flowProjectId: 'project', references: [{ id: 'original' }, { id: 'other' }], items: [
      { index: 1, filename: 'one.png', referenceIds: ['original'] },
      { index: 2, filename: 'two.png', referenceIds: ['original'] }
    ]
  };
  const scale = { kind: 'hand', reference: 1, axis: 'length', relativeTo: 'palmLength', ratio: 0.6, part: 'thân móc khóa' };
  const response = { name: product.name, scenes: [1, 2].map(index => ({
    index, state: 'Nằm trên tay', handScaleCheck: {
      held: true,
      scales: [scale, { ...scale, reference: 2 }], observed: { scaleIndex: 1, ratio: index === 1 ? 0.65 : 0.95 }
    }
  })) };
  const { scenes } = readVisualFilter(JSON.stringify(response), product, [1, 2], true);
  assert.equal(scenes[0].handScaleCheck.warning, undefined);
  assert.equal(scenes[1].handScaleCheck.scales.length, 1);
  assert.match(scenes[1].handScaleCheck.warning, /thân móc khóa xấp xỉ 0\.6 lần chiều dài lòng bàn tay/u);
  response.scenes[1].handScaleCheck.scales.reverse();
  assert.equal(readVisualFilter(JSON.stringify(response), product, [1, 2], true).scenes[1].handScaleCheck.warning, undefined);
  for (const [index, item] of product.items.entries()) {
    item.handScaleCheck = { ...scenes[index].handScaleCheck, filename: item.filename };
    item.textureCheck = { status: 'hidden', filename: item.filename };
    item.prompt = scenePrompt('ẢNH 1.');
  }
  const sent = [];
  product.videos = product.items.map(item => ({
    index: item.index, references: [item.index], referenceFiles: [item.filename], status: 'pending', prompt: 'Quay cận.'
  }));
  const workflow = new ProductWorkflow('', { enqueueVideos: (_product, _signal, index) => sent.push(index) });
  workflow.readReference = async () => ({ dataUrl: `data:image/png;base64,${pixelImage(1).toString('base64')}` });
  const [image] = await workflow.prepareImageInputs(product, [product.items[0]]);
  assert.match(image.prompt, /thân móc khóa xấp xỉ 0\.6 lần chiều dài lòng bàn tay/iu);
  assert.match(image.prompt, /Mốc tỷ lệ tay lấy từ ẢNH 1/u);
  const video = withSalesVideoScale(product.videos[0].prompt, product, [1]);
  assert.match(video, /ẢNH 1 \(KOL\) là mốc kích thước.*thân móc khóa xấp xỉ 0\.6 lần chiều dài lòng bàn tay/u);
  assert.equal(withSalesVideoScale(video, product, [1]), video);
  const signal = new AbortController().signal;
  await assert.rejects(workflow.prepareVideos(product, {}, signal, 1), /Ảnh 2.*phóng to/u);
  await workflow.prepareVideos(product, {}, signal, 0);
  assert.deepEqual(sent, [0]);
});

test('image placement has physical support independent of how the source was held', () => {
  const product = { references: [1, 2, 3, 4, 5] };
  const profile = imageProfile([[4], [4], [4], [4]], [1, 2, 3, 4]);
  profile.scenes[1].placement = { mode: 'palm', holder: 'lòng bàn tay', point: 'mặt lưng sản phẩm' };
  profile.scenes[2].placement = { mode: 'hung', holder: 'móc trên tường', point: 'lỗ treo trên sản phẩm' };
  profile.scenes[3].placement = { mode: 'grip', holder: 'tay', point: 'sản phẩm' };
  profile.scenes[3].action = 'giơ lên trước ngực';
  const read = () => readVisualFilter(JSON.stringify(profile), product, [1, 2, 3, 4], false).scenes;
  const [grip, palm, hung, fallback] = read();
  assert.match(grip.placement.text, /ngón cái và ngón trỏ.*phần đuôi/u);
  assert.match(palm.placement.text, /từ bên dưới.*ngửa hướng lên, gần ngang/u);
  assert.match(hung.placement.text, /lỗ treo.*móc trên tường/u);
  assert.match(fallback.placement.text, /tựa ổn định trên bề mặt/u);
  assert.equal(fallback.action, '');
  assert.equal(grip.scale, palm.scale);
  profile.scenes[2].placement = { mode: 'worn', holder: 'bàn tay', point: 'cổ găng' };
  assert.match(read()[2].placement.text, /Đeo sản phẩm đúng trên bàn tay.*cổ găng/u);
  profile.variants[1].scales = [{ kind: 'hand', reference: 4, value: 'đặt dọc lòng bàn tay' }];
  assert.equal(read()[0].scale, '');
});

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
  const defaultModel = 'gpt-image-2', sunburst = 'gpt-image-2.6-sunburst';
  const selectedCodexModel = 'gpt-6.2-sol';
  let expectedImageModel = defaultModel;
  const revisionBlocker = 'Ảnh đang chạy khi một bộ khác được chỉnh';
  const parallelPrompt = 'Ảnh chạy song song với video';
  const videoBlocker = 'Video đang chạy khi một bộ khác được viết prompt';
  const deletionImagePrompt = 'Ảnh giữ dự án bận khi thử xóa';
  const deletionFlowPrompt = 'Video giữ dự án bận khi thử xóa';
  const queuedProductName = 'Bộ thử hàng chờ KOL';
  const queuedProductLock = 'Sử dụng ảnh sản phẩm tham chiếu của cảnh.';
  const { promise: heldSalesImage, resolve: releaseSalesImage } = Promise.withResolvers();
  let holdNextSalesImage = false;
  const { promise: deletingImagePending, resolve: releaseDeletingImage } = Promise.withResolvers();
  const { promise: deletingFlowPending, resolve: releaseDeletingFlow } = Promise.withResolvers();
  const { promise: revisionPending, resolve: releaseRevisionBlocker } = Promise.withResolvers();
  const { promise: videoPending, resolve: releaseVideoBlocker } = Promise.withResolvers();
  let releaseImage;
  const imagePending = new Promise(resolve => { releaseImage = resolve; });
  const connect = async (_token, _signal, run) => run({
    async request(endpoint, { body }) {
      assert.equal(endpoint, '/backend-api/codex/images/edits');
      assert.equal(body.model, expectedImageModel);
      assert(body.images.every(image => Object.keys(image).join() === 'image_url'));
      requests.push({
        prompt: body.prompt,
        sources: body.images.map(image => urls.indexOf(image.image_url) + 1)
      });
      if (body.prompt === revisionBlocker) await revisionPending;
      if (body.prompt === parallelPrompt) await imagePending;
      if (body.prompt === deletionImagePrompt) await deletingImagePending;
      if (holdNextSalesImage) {
        holdNextSalesImage = false;
        await heldSalesImage;
      }
      const result = body.prompt.includes('Tay trần cầm sản phẩm mới') ? bytes[4] : bytes[0];
      return { data: [{ b64_json: result.toString('base64') }] };
    }
  });
  const projectStore = new ProjectStore(directory);
  const id = randomUUID(), project = await projectStore.create('Bộ KOL thử nghiệm', id);
  const files = bytes.map(() => ({ id: randomUUID(), name: 'trung-ten.png', mime: 'image/png' }));
  const sceneRefs = [[3, 2], [4, 5], [2], [4], [5], [3], [1]];
  const imagePrompts = ['ẢNH 3 và 2.', 'ẢNH 4–5.', 'ẢNH 2.', 'ẢNH 4.', 'ẢNH 5.', 'ẢNH 3.', 'ẢNH 1.']
    .map((references, index) => ({ index: index + 1, title: `Cảnh ${index + 1}`, prompt: scenePrompt(references) }));
  const workflow = new ProductWorkflow(directory, {
    projects: projectStore,
    connect,
    botReply: async (_token, payload) => {
      const content = payload.input[0].content;
      if (payload.instructions.startsWith('Phân tích ảnh để khóa sản phẩm')) {
        assert.match(content[0].text, /kích thước lớn/u);
        assert.match(payload.instructions, /Trong facts, giữ thông tin về nơi và điều kiện sử dụng thực tế/u);
        assert.deepEqual(content.filter(item => item.type === 'input_image').map(item => item.image_url), urls.slice(0, 5));
        return { text: JSON.stringify(imageProfile(sceneRefs)) };
      }
      assert(!content.some(item => item.text?.includes('kích thước lớn')));
      assert(content.some(item => item.text?.includes('Kết quả đầu lọc sản phẩm')));
      assert.match(payload.instructions, /chọn một địa điểm sử dụng cụ thể/u);
      return { text: JSON.stringify({ imagePrompts }) };
    }
  });
  const folder = workflow.folder(id);
  await mkdir(folder, { recursive: true });
  await Promise.all(files.map((file, index) => writeFile(path.join(folder, file.id), bytes[index])));
  const product = {
    id, projectId: project.id, name: 'Kềm bấm móng kích thước lớn', description: 'Chiều dài 6 cm.', createdAt: project.createdAt,
    source: { instructions: '', master: '', templateFile: '' },
    settings: { aspect: '9:16' }, price: 1000, background: 'product', total: 7, completed: 0,
    references: files.slice(0, 5), kolReference: files[5], items: [], videos: [],
    videoTemplates: Array.from({ length: 15 }, (_, index) => ({ index: index + 1, name: `Mẫu ${index + 1}` }))
  };
  const session = { token: 'offline-fixture' };
  let imageSession = session;
  const setupSignal = AbortSignal.timeout(10_000);
  await workflow.writeSalesImagePrompts(product, session, setupSignal);
  await workflow.generateSalesImages(product, session, setupSignal);
  assert.equal(product.status, 'paused');
  assert.equal(product.videos.length, 0);
  const automatic = requests.splice(0);
  assert.deepEqual(automatic.map(item => item.sources), [[3, 2, 6], [4, 5], [2], [4], [5], [3], [1]]);
  assert.match(automatic[0].prompt, /ẢNH 1 và ẢNH 2\./u);
  assert.match(automatic[0].prompt, /ẢNH 3 \(ảnh tham chiếu cuối cùng\) là ảnh KOL/u);
  assert.match(automatic[0].prompt, /Bối cảnh KOL đã chọn: KOL giới thiệu sản phẩm ngay tại nơi sản phẩm được dùng trong thực tế/u);
  assert.match(automatic[0].prompt, /ẢNH 1 là ảnh chính.*ẢNH 2 chỉ dùng để đối chiếu đường viền lưỡi/u);
  assert.match(automatic[0].prompt, /Dùng ngón cái và ngón trỏ nắm hoặc kẹp chắc phần đuôi sản phẩm/u);
  assert.doesNotMatch(automatic[0].prompt, /độ lệch/u);
  assert.match(automatic[0].prompt, /Chiều dài toàn bộ 6 cm/u);
  assert.match(automatic[1].prompt, /Chiều dài sản phẩm xấp xỉ bằng chiều dài lòng bàn tay/u);
  assert.match(automatic[1].prompt, /Đặt mặt lưng sản phẩm tựa chắc lên mặt bàn/u);
  assert.doesNotMatch(automatic[1].prompt, /6 cm/u);
  assert.match(automatic[3].prompt, /lấy trọn đường viền và các đầu cạnh/u);
  assert.match(automatic[3].prompt, /Giữ trọn lưỡi và thân kềm trong góc thấy rõ độ lệch/u);
  assert.doesNotMatch(automatic[1].prompt, /là ảnh KOL/u);
  assert.doesNotMatch(automatic[1].prompt, /Bối cảnh KOL đã chọn/u);
  assert.deepEqual(product.items[0].referenceIds, [files[2].id, files[1].id]);
  assert.deepEqual(product.items.map(item => item.referenceCount), [3, 2, 1, 1, 1, 1, 1]);
  const legacy = { ...product.items[0], visualPlan: undefined, visualScale: 'Đặt dọc lòng bàn tay, đầu lưỡi chạm ngón tay.' };
  const [legacyInput] = await workflow.prepareImageInputs({ ...product, items: [legacy, ...product.items.slice(1)] }, [legacy]);
  assert.doesNotMatch(legacyInput.prompt, /Khóa kích thước sản phẩm: Đặt dọc lòng bàn tay/u);
  assert.match(legacyInput.prompt, /Lòng bàn tay mở chỉ đỡ từ bên dưới khi ngửa gần ngang/u);
  await assert.rejects(
    workflow.prepareImageInputs({ ...product, references: product.references.toReversed() }, [product.items[0]]),
    /Cảnh 1 có danh sách ảnh đã lưu khác với mục B/u
  );

  delete product.items[1].referenceIds;
  await workflow.save(product);
  const capability = 'a'.repeat(64);
  const settings = { accountId: 'auto', model: 'omni-flash', aspect: '9:16', duration: 10, resolution: '720p' };
  const account = { id: randomUUID(), name: 'Flow thử nghiệm', enabled: true, status: 'ready', credits: 100, createdAt: '2026-01-01T00:00:00.000Z' };
  const secondAccount = { ...account, id: randomUUID(), name: 'Flow số 2', email: 'flow2@example.test', createdAt: '2026-01-02T00:00:00.000Z' };
  const imageAccount = { ...account, id: randomUUID(), name: '1', enabled: false, status: 'empty', credits: 0 };
  const flowAccounts = [imageAccount, account, secondAccount];
  const flowImageProject = randomUUID(), flowImageRequests = [];
  const rewrittenScene = scenePrompt('ẢNH 2.', 'Đổi góc máy');
  let scriptRequests = 0;
  let videoReviews = 0;
  const flowPrompts = [];
  const flowReferences = [];
  const flowFailures = [];
  const videoPrompts = [1, 2, 3].map(index => ({
    index, slots: ['sản phẩm'], dialogue: 'Thân bằng nhựa trong để nhìn lượng nước, tay cầm có gờ chống trượt, miệng bình đủ rộng để dễ rửa, đáy phẳng để đặt trên bàn. Thêm nắp có vòng đệm kín, dùng cho việc đựng nước uống trong bữa ăn hằng ngày của gia đình.',
    cinematography: [2, 4].map(() => ({ action: 'Nhấc sản phẩm lên khỏi bàn.', camera: 'Máy tiến chéo rồi chốt nét.', vfx: ['Điểm sáng hiện rồi tắt.'] }))
  }));
  const flowBrowser = {
    catalog: async () => ({
      video: { aspects: [{ ratio: settings.aspect }], models: [{ aliases: [settings.model], ref_cap: 3, durations: [10] }] },
      image: { aspects: [{ ratio: settings.aspect }], models: [
        { aliases: ['nano2'], label: 'Nano Banana 2.1', ref_cap: 10 },
        { aliases: ['nano-pro'], label: 'Nano Banana Pro', ref_cap: 10 },
        { aliases: ['image4'], label: 'Imagen 4', ref_cap: 3 },
      ] },
    }),
    isOpen: () => false, closeAll: async () => {}, check: async () => ({ loggedIn: true, credits: 90 }),
    async generate(id, args) {
      if (args[0] === 'image') {
        const option = flag => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
        const files = args.flatMap((flag, index) => flag === '--ref' ? [args[index + 1]] : []);
        const refs = await Promise.all(files.map(file => readFile(file)));
        flowImageRequests.push({ id, verb: args[1], model: option('--model'), projectId: option('--project'), names: files.map(file => path.basename(file)), refs });
        const local_path = path.join(option('--out'), 'result.png');
        await writeFile(local_path, bytes[0]);
        return { project_id: flowImageProject, images: [{ local_path }] };
      }
      if (flowFailures.length) {
        const [expected, error] = flowFailures.shift();
        assert.equal(id, expected);
        throw error;
      }
      if (args.at(-1) === videoBlocker) await videoPending;
      else flowPrompts.push(args.at(-1));
      if (args.at(-1) === deletionFlowPrompt) await deletingFlowPending;
      if (args.at(-1) !== videoBlocker) {
        flowReferences.push(await Promise.all(args.flatMap((flag, index) => flag === '--ref' ? [readFile(args[index + 1])] : [])));
      }
      const local_path = args[args.indexOf('--out-file') + 1];
      await writeFile(local_path, Buffer.from('0000ftyp0000'));
      return { local_path };
    }
  };
  app = createApp({
    directory, store: { read: async () => imageSession, save: async updated => { imageSession = updated; } },
    codexStore: { read: async () => session }, connect, uiCapability: capability,
    botReply: async (_token, payload) => {
      assert.equal(payload.model, selectedCodexModel);
      if (payload.instructions.startsWith('Phân tích ảnh để khóa sản phẩm')) {
        const content = payload.input[0].content;
        if (content[0].text.includes(queuedProductName)) return { text: JSON.stringify(imageProfile(sceneRefs)) };
        if (content.some(item => item.text?.startsWith('Chỉ phân tích lại các cảnh cần chỉnh'))) {
          const activity = await api('/api/project-activity');
          assert.equal(activity.products[id], 'writing');
          return { text: JSON.stringify(imageProfile([[2]], [4])) };
        }
        videoReviews++;
        const photos = content.filter(item => item.type === 'input_image').map(item => item.image_url);
        assert.equal(photos.length, 12);
        const states = ['KOL cầm sản phẩm trên tay', photos[6] === urls[4] ? 'tay trần cầm sản phẩm ở mép' : 'đang đeo sản phẩm', 'sản phẩm nằm trên bàn'];
        return { text: JSON.stringify({
          name: 'Kềm bấm móng', facts: 'Dùng để cắt móng.',
          scenes: Array.from({ length: 7 }, (_, index) => ({
            index: index + 1, state: states[index] ?? '',
            handScaleCheck: { held: index === 0 || (index === 1 && photos[6] === urls[4]) },
            contact: index === 0 ? 'ngón cái và ngón trỏ giữ phần đuôi' : '',
            action: index === 0 ? 'Xoay nhẹ cổ tay' : 'Nhấc sản phẩm lên khỏi bàn'
          }))
        }) };
      }
      if (payload.input[0].content.some(item => item.text?.startsWith('Prompt hiện tại và yêu cầu chỉnh sửa từng ảnh:'))) {
        return { text: JSON.stringify({ imagePrompts: [{ index: 4, prompt: rewrittenScene }] }) };
      }
      if (payload.instructions.includes('LUỒNG TỰ ĐỘNG, LƯỢT 1')) return { text: JSON.stringify({
        imagePrompts: imagePrompts.map(item => ({ ...item, prompt: item.prompt.replace('\nC. ', ` ${queuedProductLock}\nC. `) }))
      }) };
      scriptRequests++;
      assert(payload.input[0].content.some(item => item.text?.includes('KOL cầm sản phẩm trên tay')));
      assert(!payload.input[0].content.some(item => item.text?.includes('kích thước lớn')));
      const single = payload.instructions.match(/gồm đúng một mục có index (\d)/u);
      if (single) {
        const video = structuredClone(videoPrompts[Number(single[1]) - 1]);
        video.cinematography[0].camera = `Máy giữ nét riêng cho Video ${video.index}.`;
        return { text: JSON.stringify({ videoPrompts: [video] }) };
      }
      return { text: JSON.stringify({ videoPrompts }) };
    }, flowBrowser,
    flowAccounts: {
      list: async () => flowAccounts, get: async id => flowAccounts.find(account => account.id === id),
      update: async (id, changes) => Object.assign(flowAccounts.find(account => account.id === id), changes),
      invalidateCredits: async () => {}, checked: async () => {}, cooldown: async () => {}
    }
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

  assert.equal((await api('/api/session')).imageModel, defaultModel);
  const updated = await api('/api/session/model', { model: sunburst }, 200, 'PUT');
  assert.equal(updated.imageModel, sunburst);
  assert.equal(updated.token, undefined);
  await api('/api/session/model', { model: 'invalid' }, 400, 'PUT');
  assert.equal((await api('/api/session')).imageModel, sunburst);
  expectedImageModel = sunburst;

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

  await t.test('the script settings keep the selected Codex model across mode changes', async () => {
    const route = '/api/script-backend';
    const settingsFile = path.join(directory, '.data', 'script-backend.json');
    await writeFile(settingsFile, JSON.stringify({ mode: 'agy', agyModel: 'gemini-3.8-flash-high' }));
    const initial = await api(route);
    assert.equal(initial.codexModel, 'gpt-6-luna');
    assert(initial.codexModels[selectedCodexModel]);
    await api(route, { mode: 'codex' }, 200, 'PUT');
    await api(route, { codexModel: selectedCodexModel }, 200, 'PUT');
    await api(route, { codexModel: 'invalid' }, 400, 'PUT');
    const switched = await api(route, { mode: 'agy' }, 200, 'PUT');
    assert.equal(switched.agyModel, initial.agyModel);
    const saved = await api(route, { mode: 'codex' }, 200, 'PUT');
    assert.equal(saved.codexModel, selectedCodexModel);
    assert.equal((await api(route)).codexModel, selectedCodexModel);
  });

  await t.test('image prompts are rewritten while the image worker is busy and images pause again for review', async () => {
    const before = await workflow.get(id);
    const previousFilename = before.items[3].filename;
    try {
      const { job } = await api('/api/jobs', { prompts: [revisionBlocker], references: [urls[0]], referenceMode: 'shared' });
      const { product: saved } = await api(`${productRoute}/image-revisions/3`, { request: 'Đổi góc máy' }, 200, 'PUT');
      assert.equal(saved.items[3].revision.request, 'Đổi góc máy');
      const { product: queued } = await api(`${productRoute}/resume`, {});
      assert.equal(queued.status, 'queuedPreparation');
      const persisted = await wait(() => workflow.get(id), product => product.status === 'queuedImages');
      assert.equal((await api('/api/project-activity')).products[id], 'queuedImages');
      assert(Number.isInteger(persisted.preparationOrder));
      assert.equal(persisted.items[3].filename, previousFilename);
      assert.equal(persisted.items[3].revision.rewritten, true);
      assert.equal((await api(`/api/jobs/${job.id}`)).job.status, 'running');
      assert(!requests.some(item => item.prompt.includes('Đổi góc máy')));

      const { product: cancelled } = await api(`${productRoute}/cancel`, {}, 200);
      assert.equal(cancelled.status, 'cancelled');
      assert.equal(cancelled.items[3].revision.request, 'Đổi góc máy');
      assert.equal((await api(`${productRoute}/resume`, {})).product.status, 'queuedImages');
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
      assert.equal(videoReviews, 0);
      const { job: blockingVideo } = await api('/api/flow/jobs', {
        ...settings, accountId: account.id, kind: 'video', items: [{ prompt: videoBlocker, mode: 'text' }]
      });
      assert.equal((await api(`${productRoute}/resume`, {})).product.status, 'queuedVideoPrompts');
      const prepared = await wait(async () => (await api(productRoute)).product, value => value.status === 'queuedVideos');
      assert.equal(prepared.videos.length, 3);
      assert.equal(videoReviews, 1);
      assert.equal(flowPrompts.length, 0);
      assert.equal((await api(`/api/flow/jobs/${blockingVideo.id}`)).job.status, 'running');
      releaseVideoBlocker();
      const complete = await wait(async () => (await api(productRoute)).product, value => ['success', 'partial', 'error'].includes(value.status));
      assert.equal(complete.status, 'success', complete.error);
      assert(complete.videos.every(video => video.status === 'success'));
      assert.deepEqual(complete.videos.map(video => video.prompt), flowPrompts.slice(0, 3));
      assert.equal(videoReviews, 1);
      const shots = flowPrompts[0].split('\n').filter(line => /^[1-4]\. /u.test(line));
      assert.match(shots[0], /KOL cầm sản phẩm trên tay/u);
      assert.match(shots[0], /giữ phần đuôi.*Xoay nhẹ cổ tay/u);
      assert.doesNotMatch(shots[0], /đang đeo/u);
      assert.match(shots[1], /đang đeo sản phẩm/u);
      assert.match(shots[1], /Giữ sản phẩm và tay ở nguyên tư thế/u);
      assert.doesNotMatch(shots[1], /Nhấc sản phẩm lên khỏi bàn/u);
      assert.match(shots[2], /KOL cầm sản phẩm trên tay/u);
      assert.match(shots[3], /sản phẩm nằm trên bàn/u);
      assert.match(flowPrompts[0], /^Khóa tỷ lệ:.*ẢNH 3 giữ đúng chiều dài toàn bộ 6 cm\./mu);
      assert.match(flowPrompts[0], /^Khóa tỷ lệ:.*ẢNH 2 đối chiếu tỷ lệ theo chiều dài sản phẩm xấp xỉ bằng chiều dài lòng bàn tay\./mu);
      assert.doesNotMatch(flowPrompts[0], /kích thước lớn/u);
      const generatedCount = flowPrompts.length;
      await api(`${productRoute}/video-prompts`, {});
      const rewritten = await wait(async () => (await api(productRoute)).product, value => ['success', 'partial', 'error'].includes(value.status));
      assert.equal(rewritten.status, 'success', rewritten.error);
      assert.equal(videoReviews, 2);
      assert.equal(flowPrompts.length, generatedCount);
      assert.equal((await api(`/api/jobs/${job.id}`)).job.status, 'running');
    } finally { releaseVideoBlocker(); releaseImage(); }
  });

  await t.test('changing an image refreshes only dependent video shots before resending to Flow', async () => {
    await wait(() => api('/api/status'), value => !value.busy);
    const previous = await workflow.get(id);
    const { product: shown } = await api(productRoute);
    const customPrompt = shown.videos[0].prompt
      .replace('Thử sản phẩm tại nhà.', 'Thử bộ kềm tại nhà.')
      .replace(/^4\..*Cinematography — /mu, line => line + 'Máy giữ góc tôi chọn. ');
    const freshImage = scenePrompt('ẢNH 4 và ẢNH 5.', 'Tay trần cầm sản phẩm mới');
    await api(`${productRoute}/images/1`, { prompt: freshImage });
    const revised = await wait(() => workflow.get(id), value => value.status === 'paused');
    assert.notEqual(revised.items[1].filename, previous.items[1].filename);
    assert.deepEqual(revised.videos.map(video => video.status), ['pending', 'success', 'success']);
    assert.equal(revised.videos[0].media.id, previous.videos[0].media.id);
    const previousCalls = flowPrompts.length;
    const flowPayload = references => ({
      ...settings, projectId: revised.flowProjectId, salesProductId: id, kind: 'video',
      items: [{ prompt: customPrompt, mode: 'reference', salesIndex: 0, references }]
    });
    await api('/api/flow/jobs', flowPayload([urls[0], urls[0], urls[0]]), 400);
    assert.equal(flowPrompts.length, previousCalls);
    const { job } = await api('/api/flow/jobs', flowPayload([urls[0], urls[4], urls[0]]));
    const manual = await wait(async () => (await api(`/api/flow/jobs/${job.id}`)).job, value => value.status !== 'running');
    assert.equal(manual.status, 'success', manual.error);
    assert.match(flowPrompts.at(-1), /^2\..*tay trần cầm sản phẩm ở mép/mu);
    assert.match(flowPrompts.at(-1), /^Nhịp lời thoại — Nói tự nhiên/mu);
    assert.match(flowPrompts.at(-1), /^Lời thoại: “Thử bộ kềm tại nhà\.”$/mu);
    assert.doesNotMatch(flowPrompts.at(-1), /KOL nói:|thuyết minh ngoài hình:/u);

    await api(`${productRoute}/videos/0`, { prompt: customPrompt });
    const complete = await wait(() => workflow.get(id), value => ['success', 'partial', 'error'].includes(value.status));
    assert.equal(complete.status, 'success', complete.error);
    assert.equal(videoReviews, 4);
    assert.equal(flowPrompts.length, previousCalls + 2);
    const sent = flowPrompts.at(-1);
    assert.match(sent, /^2\..*tay trần cầm sản phẩm ở mép/mu);
    assert.doesNotMatch(sent, /đang đeo sản phẩm/u);
    assert.match(sent, /^4\..*Máy giữ góc tôi chọn/mu);
    assert.match(sent, /^Nhịp lời thoại — Nói tự nhiên/mu);
    assert.match(sent, /^Lời thoại: “Thử bộ kềm tại nhà\.”$/mu);
    assert.doesNotMatch(sent, /KOL nói:|thuyết minh ngoài hình:/u);
    assert.deepEqual(flowReferences.at(-1)[1], bytes[4]);
    assert.equal(complete.videos[0].referenceFiles[1], revised.items[1].filename);
    assert.match(complete.videos[0].prompt, /Lời thoại: “Thử bộ kềm tại nhà\.”/u);
    assert.equal(complete.videos[1].prompt, previous.videos[1].prompt);
    assert.equal(complete.videos[2].prompt, previous.videos[2].prompt);
  });

  await t.test('rewrites one video prompt and preserves the other prompts and saved videos', async () => {
    const { product: before } = await api(productRoute);
    const previousCalls = flowPrompts.length;
    const previousScripts = scriptRequests;
    await api(`${productRoute}/video-prompts/3`, {});
    const after = await wait(async () => (await api(productRoute)).product, value => ['success', 'partial', 'error'].includes(value.status));
    assert.equal(after.status, 'success', after.error);
    assert.equal(after.stage, 'Đã viết lại prompt Video 3.');
    assert.deepEqual(after.videos.slice(0, 2), before.videos.slice(0, 2));
    assert.match(after.videos[2].prompt, /Máy giữ nét riêng cho Video 3/u);
    assert.deepEqual(after.videos[2].media, before.videos[2].media);
    assert.equal(flowPrompts.length, previousCalls);
    assert.equal(scriptRequests, previousScripts + 1);

    const shortVideo = await api('/api/flow/jobs', {
      ...settings, projectId: after.flowProjectId, salesProductId: id, kind: 'video',
      items: [{ mode: 'reference', salesIndex: 2, references: [urls[0], urls[0], urls[0]],
        prompt: after.videos[2].prompt.replace(' trong bữa ăn hằng ngày của gia đình', '') }]
    }, 400);
    assert.match(shortVideo.error, /Video 3 có 39 từ/u);
    assert.equal(flowPrompts.length, previousCalls);
  });

  await t.test('Flow errors identify the actual account after automatic switching in KOL and Flow Studio', async () => {
    await new FlowMedia(directory).saveAutoAccountCursor(secondAccount);
    const failedAttempts = () => [
      [account.id, Object.assign(new Error('Flow báo chạm hạn mức.'), { kind: 'RateLimitError', charged: 'no' })],
      [secondAccount.id, Object.assign(new Error('Flow yêu cầu xác minh tài khoản hoặc trình duyệt. (WafRejectionError, mã 10)'), { kind: 'WafRejectionError', charged: 'maybe' })]
    ];
    const expectedMessage = /^Tài khoản Flow “Flow số 2” \(flow2@example\.test\).*WafRejectionError, mã 10/u;
    const attempts = [
      [account.id, 'RateLimitError'],
      [secondAccount.id, 'WafRejectionError']
    ];
    flowFailures.push(...failedAttempts());
    await api(`${productRoute}/videos/0`, {});
    const failed = await wait(async () => (await api(productRoute)).product, value => value.status === 'partial');
    assert.match(failed.error, expectedMessage);
    assert.equal(failed.videos[0].accountId, secondAccount.id);
    assert.deepEqual(failed.videos[0].attempts.map(attempt => [attempt.accountId, attempt.kind]), attempts);
    assert.equal(failed.videos[0].error, failed.error);

    flowFailures.push(...failedAttempts());
    const { job } = await api('/api/flow/jobs', {
      ...settings, projectId: failed.flowProjectId, kind: 'video', items: [{ prompt: 'Tạo video thử.', mode: 'text' }]
    });
    const standalone = await wait(async () => (await api(`/api/flow/jobs/${job.id}`)).job, value => value.status !== 'running');
    assert.match(standalone.error, expectedMessage);
    assert.deepEqual(standalone.items[0].attempts.map(attempt => [attempt.accountId, attempt.kind]), attempts);
  });

  await t.test('Flow Studio tries the next account after a WAF rejection with no charge', async () => {
    const { flowProjectId } = await workflow.get(id);
    flowFailures.push([account.id, Object.assign(new Error('Flow yêu cầu xác minh tài khoản hoặc trình duyệt.'), {
      kind: 'WafRejectionError', charged: 'no'
    })]);
    const { job } = await api('/api/flow/jobs', {
      ...settings, projectId: flowProjectId, kind: 'video', items: [{ prompt: 'Tạo video thử.', mode: 'text' }]
    });
    const completed = await wait(async () => (await api(`/api/flow/jobs/${job.id}`)).job, value => value.status !== 'running');
    assert.equal(completed.status, 'success', completed.error);
    assert.deepEqual(completed.items[0].attempts.map(({ accountId, status }) => [accountId, status]), [
      [account.id, 'error'], [secondAccount.id, 'success']
    ]);
  });

  await t.test('a Flow app error disables the account and continues only when no credit was charged', async () => {
    const { flowProjectId } = await workflow.get(id);
    const run = async () => {
      await wait(() => api('/api/status'), value => !value.busy);
      const { job } = await api('/api/flow/jobs', {
        ...settings, projectId: flowProjectId, kind: 'video', items: [{ prompt: 'Tạo video thử.', mode: 'text' }]
      });
      return wait(async () => (await api(`/api/flow/jobs/${job.id}`)).job, value => value.status !== 'running');
    };
    const appError = charged => Object.assign(new Error('Flow không mở được giao diện tạo.'), { kind: 'FlowAppError', charged });
    await new FlowMedia(directory).saveAutoAccountCursor(secondAccount);
    try {
      flowFailures.push([account.id, appError('no')]);
      const switched = await run();
      assert.equal(switched.status, 'success', switched.error);
      assert.deepEqual(switched.items[0].attempts.map(attempt => attempt.accountId), [account.id, secondAccount.id]);
      assert.match(switched.items[0].attempts[0].error, /đã tắt tài khoản/u);
      const { accounts } = await api('/api/flow/accounts');
      assert.equal(accounts.find(entry => entry.id === account.id).enabled, false);

      for (const failure of [appError('maybe'), Object.assign(appError('no'), { operationId: 'existing-operation' })]) {
        flowFailures.push([secondAccount.id, failure]);
        const stopped = await run();
        assert.equal(stopped.status, 'error');
        assert.deepEqual(stopped.items[0].attempts.map(attempt => attempt.accountId), [secondAccount.id]);
        assert.equal(secondAccount.enabled, true);
      }
    } finally { account.enabled = true; }
  });

  await t.test('project completion requires three distinct finished videos still present in the gallery', async () => {
    const current = await workflow.get(id);
    const flowStore = new ProjectStore(directory, 'flow');
    const { directory: gallery } = await flowStore.get(current.flowProjectId);
    const revisionBefore = (await api('/api/project-activity')).galleryRevision;
    const finishedCount = async () => (await api('/api/products')).products.find(product => product.id === id).finishedVideoCount;
    async function finish(video) {
      const mediaId = randomUUID();
      const filename = mediaId + '.mp4';
      await writeFile(path.join(gallery, filename), Buffer.from('0000ftyp0000'));
      await writeFile(path.join(gallery, mediaId + '.json'), JSON.stringify({
        id: mediaId, filename, projectId: current.flowProjectId, kind: 'video', cleaned: true, upscaled: true,
        sourceVideoId: video.media.id, sourceVideoCreatedAt: video.media.createdAt
      }));
      return mediaId;
    }
    await finish(current.videos[0]);
    await finish(current.videos[0]);
    await finish(current.videos[1]);
    assert.equal(await finishedCount(), 2);
    const third = await finish(current.videos[2]);
    assert.equal(await finishedCount(), 3);
    await api(`/api/flow/media/${current.flowProjectId}/${third}`, undefined, 200, 'DELETE');
    assert.equal(await finishedCount(), 2);
    assert((await api('/api/project-activity')).galleryRevision > revisionBefore);
  });

  await t.test('deletion checks the requested project across image, video and KOL routes', async () => {
    await wait(() => api('/api/status'), value => !value.busy);
    const flowStore = new ProjectStore(directory, 'flow');
    const workingImage = await projectStore.create('Ảnh đang chạy');
    const idleImage = await projectStore.create('Ảnh đang rảnh');
    const idleFlow = await flowStore.create('Video đang rảnh');
    const idleId = randomUUID();
    const idleKolImage = await projectStore.create('Ảnh KOL đang rảnh', idleId);
    const idleKolVideo = await flowStore.create('Video KOL đang rảnh', idleId);
    const kol = await workflow.get(id);
    await mkdir(workflow.folder(idleId), { recursive: true });
    await workflow.save({
      id: idleId, name: 'Bộ KOL đang rảnh', status: 'paused', items: [], videos: [],
      createdAt: idleKolImage.createdAt, projectId: idleKolImage.id, flowProjectId: idleKolVideo.id
    });
    try {
      const { job: image } = await api('/api/jobs', {
        projectId: workingImage.id, prompts: [deletionImagePrompt], references: [urls[0]]
      });
      const { job: flow } = await api('/api/flow/jobs', {
        ...settings, kind: 'video', projectId: kol.flowProjectId, items: [{ mode: 'text', prompt: deletionFlowPrompt }]
      });
      const activity = await api('/api/project-activity');
      assert.equal(activity.images[workingImage.id], 'generating');
      assert.equal(activity.flow[kol.flowProjectId], 'generatingVideos');
      assert.equal(activity.products[id], 'generatingVideos');
      assert.equal(activity.products[idleId], undefined);
      assert.equal(activity.flow[idleFlow.id], undefined);

      const activeImage = await api(`/api/projects/${workingImage.id}`, undefined, 409, 'DELETE');
      assert.match(activeImage.error, /Dự án này đang có tác vụ/u);
      const activeKol = await api(productRoute, undefined, 409, 'DELETE');
      assert.match(activeKol.error, /Dự án này đang có tác vụ/u);
      await api(`/api/projects/${idleImage.id}`, undefined, 200, 'DELETE');
      await api(`/api/flow/projects/${idleFlow.id}`, undefined, 200, 'DELETE');
      await api(`/api/products/${idleId}`, undefined, 200, 'DELETE');
      await assert.rejects(projectStore.get(idleImage.id), { code: 'ENOENT' });
      await assert.rejects(flowStore.get(idleFlow.id), { code: 'ENOENT' });
      await assert.rejects(workflow.get(idleId), { code: 'ENOENT' });
      await assert.rejects(projectStore.get(idleKolImage.id), { code: 'ENOENT' });
      await assert.rejects(flowStore.get(idleKolVideo.id), { code: 'ENOENT' });
      assert.equal((await api(`/api/jobs/${image.id}`)).job.status, 'running');
      assert.equal((await api(`/api/flow/jobs/${flow.id}`)).job.status, 'running');
    } finally {
      releaseDeletingImage();
      releaseDeletingFlow();
    }
    await wait(() => api('/api/status'), value => !value.busy);
    const idle = await api('/api/project-activity');
    assert.deepEqual(idle, { products: {}, images: {}, flow: {}, galleryRevision: idle.galleryRevision });
    await api(`/api/projects/${workingImage.id}`, undefined, 200, 'DELETE');
  });

  await t.test('KOL images use Flow account 1 for manual batches, retries and continuation', async () => {
    const route = '/api/sales/image-backend';
    const initial = await api(route);
    assert.equal(initial.provider, 'gpt');
    assert.deepEqual(initial.flowModels.map(model => model.id), ['nano2', 'nano-pro']);
    await api(route, { provider: 'flow', flowModel: 'image4' }, 400, 'PUT');
    await api(route, { provider: 'flow', flowModel: 'nano-pro' }, 200, 'PUT');
    assert.equal((await api(route)).flowModel, 'nano-pro');
    imageSession = null;
    await api('/api/jobs', { prompt: 'Ảnh GPT độc lập' }, 400);

    const current = await workflow.get(id);
    const { job } = await api('/api/jobs', {
      ...manualInput, prompts: [current.items[1].prompt, current.items[0].prompt],
    });
    const manual = await wait(async () => (await api(`/api/jobs/${job.id}`)).job, job => job.status !== 'running');
    assert.equal(manual.status, 'success', manual.error);
    assert.deepEqual(flowImageRequests.map(request => [request.id, request.verb, request.model, request.projectId]), [
      [imageAccount.id, 'i2i', 'nano-pro', undefined], [imageAccount.id, 'i2i', 'nano-pro', flowImageProject],
    ]);
    assert.notEqual(flowImageRequests[0].names[0], flowImageRequests[1].names[0]);
    assert.deepEqual(flowImageRequests.splice(0).map(request => request.refs), [[bytes[3], bytes[4]], [bytes[4], bytes[3], bytes[5]]]);

    await api(`${productRoute}/images/0`, {});
    const retried = await wait(async () => (await api(productRoute)).product, value => value.status === 'paused');
    assert.notEqual(retried.items[0].filename, current.items[0].filename);
    assert.deepEqual(flowImageRequests.splice(0).map(request => request.refs), [[bytes[4], bytes[3], bytes[5]]]);
    const updated = await workflow.get(id);
    updated.items[3].status = 'error';
    updated.completed--;
    await workflow.save(updated);
    await api(`${productRoute}/resume`, {});
    const resumed = await wait(async () => (await api(productRoute)).product, value => value.status === 'paused');
    assert.equal(resumed.completed, 7);
    assert.deepEqual(flowImageRequests.splice(0).map(request => request.refs), [[bytes[1]]]);
    const { directory: gallery } = await projectStore.get(project.id);
    assert.deepEqual(await readFile(path.join(gallery, resumed.items[3].filename)), bytes[0]);
    await api(route, { provider: 'gpt' }, 200, 'PUT');
    assert.equal((await api(route)).flowModel, 'nano-pro');
  });

  await t.test('automatic Flow turns keep their order across credit reset, batches and the KOL queue', async () => {
    const third = { ...account, id: randomUUID(), name: 'Flow số 3', createdAt: '2026-01-03T00:00:00.000Z' };
    flowAccounts.push(third);
    const flowMedia = new FlowMedia(directory);
    await flowMedia.saveAutoAccountCursor(third);
    const { flowProjectId } = await workflow.get(id);
    const run = async (count, accountId = 'auto') => {
      await wait(() => api('/api/status'), value => !value.busy);
      const { job } = await api('/api/flow/jobs', {
        ...settings, accountId, projectId: flowProjectId, kind: 'video',
        items: Array.from({ length: count }, (_, index) => ({ prompt: `Video thử ${index + 1}`, mode: 'text' }))
      });
      const completed = await wait(async () => (await api(`/api/flow/jobs/${job.id}`)).job, value => value.finishedAt && value.status !== 'running');
      assert.equal(completed.status, 'success', completed.error);
      return completed.items.map(item => item.accountId);
    };

    const reset = new Date(Date.now() + 60_000).toISOString();
    Object.assign(account, { cooldownUntil: reset, creditRefreshAt: reset, cooldownReason: 'Chờ Flow làm mới credit' });
    assert.deepEqual(await run(1), [secondAccount.id]);
    const resetPassed = new Date(Date.now() - 1_000).toISOString();
    Object.assign(account, { cooldownUntil: resetPassed, creditRefreshAt: resetPassed });
    await wait(() => api('/api/status'), value => !value.busy);
    await api(`${productRoute}/videos/0`, {});
    await wait(() => api('/api/status'), value => !value.busy);
    const { product: kol } = await api(productRoute);
    assert.equal(kol.videos[0].status, 'success', kol.error);
    assert.equal(kol.videos[0].accountId, third.id);
    assert.deepEqual(await run(4), [account.id, secondAccount.id, third.id, account.id]);
    assert.deepEqual(await run(1, third.id), [third.id]);
    assert.equal((await new FlowMedia(directory).readAutoAccountCursor()).id, account.id);
    assert.deepEqual(await run(1), [secondAccount.id]);
    await rm(flowMedia.autoAccountCursorFile);
    assert.deepEqual(await run(1), [third.id]);
    assert.deepEqual(await run(2), [account.id, secondAccount.id]);
    flowAccounts.splice(flowAccounts.indexOf(secondAccount), 1);
    assert.deepEqual(await run(1), [third.id]);
  });

  await t.test('a new KOL prompt batch can finish writing during another KOL image batch', async () => {
    await wait(() => api('/api/status'), value => !value.busy);
    imageSession = { ...session, imageModel: expectedImageModel };
    const original = await workflow.get(id);
    await api('/api/sales/guide', {
      instructions: 'Viết prompt ảnh.', master: `${original.source.master}\n“${queuedProductLock}”`,
      templateFile: Array.from({ length: 15 }, (_, index) => `### Mẫu ${index + 1} — Mẫu thử\nLời thoại gốc “Thử {SẢN_PHẨM} tại nhà.”`).join('\n')
    }, 200, 'PUT');
    const input = {
      description: 'Kềm bấm móng dài 6 cm.', price: 1000, settings, templateIndex: 1, kolImageId: null,
      images: urls.slice(0, 5).map((dataUrl, index) => ({ name: `ref-${index + 1}.png`, dataUrl }))
    };
    const start = async number => (await api('/api/products', {
      ...input, requestId: randomUUID(), name: `${queuedProductName} ${number}`
    })).product;
    let first, second;
    holdNextSalesImage = true;
    try {
      first = await start(1);
      assert.equal(first.status, 'queuedPreparation');
      const generating = await wait(() => workflow.get(first.id), value => value.status === 'error' || value.items.some(item => item.status === 'running'));
      assert.equal(generating.status, 'generating', generating.error);
      second = await start(2);
      const ready = await wait(() => workflow.get(second.id), value => ['queuedImages', 'error'].includes(value.status));
      assert.equal(ready.status, 'queuedImages', ready.error);
      assert.equal(ready.items.length, 7);
      assert.equal(ready.completed, 0);
      assert.equal((await workflow.get(first.id)).status, 'generating');
    } finally { releaseSalesImage(); }
    for (const entry of [first, second]) {
      const reviewed = await wait(() => workflow.get(entry.id), value => value.status === 'paused');
      assert.equal(reviewed.completed, 7);
      assert.deepEqual(reviewed.videos, []);
    }
  });

  await t.test('a billed Flow download failure can be filled by uploading the clip', async () => {
    const current = await workflow.get(id);
    const accountId = account.id;
    const clip = Buffer.from('0000ftyp0000manual-video');
    const failDownload = () => flowFailures.push([accountId, Object.assign(new Error('MediaDownloadError'), {
      kind: 'MediaDownloadError', charged: 'yes', operationId: 'billed-clip'
    })]);
    const upload = async (route, expected, body = clip) => {
      const response = await fetch(origin + route, {
        method: 'POST', headers: { 'X-Studio-Session': capability, 'Content-Type': 'video/mp4' }, body
      });
      const result = await response.json();
      assert.equal(response.status, expected, JSON.stringify(result));
      return result;
    };
    current.status = 'partial';
    for (const video of current.videos) { video.status = 'skipped'; delete video.media; }
    await workflow.save(current);
    failDownload();
    await api(`${productRoute}/videos/0`, { accountId });
    const failed = await wait(() => workflow.get(id), value => value.videos[0].status === 'error');
    await wait(() => api('/api/status'), value => !value.busy);
    delete failed.videos[0].flowJobId; // Existing projects stored the last job ID only on the product.
    await workflow.save(failed);
    await upload(`${productRoute}/video-upload/1`, 400);
    await upload(`${productRoute}/video-upload/0`, 400, Buffer.from('not-an-mp4-download'));
    const previousCalls = flowPrompts.length;
    const { product: recovered } = await upload(`${productRoute}/video-upload/0`, 201);
    assert.deepEqual(recovered.videos.map(video => video.status), ['success', 'skipped', 'skipped']);
    assert.equal(recovered.error, undefined);
    const result = recovered.videos[0].media;
    assert.equal(result.salesVideoIndex, 1);
    assert.equal(result.accountId, accountId);
    assert.deepEqual(result.salesReferenceFiles, failed.videos[0].referenceFiles);
    const media = await new FlowMedia(directory).get(recovered.flowProjectId, result.id);
    assert.deepEqual(await readFile(media.file), clip);
    assert.equal((await workflow.get(id)).videos[0].media.id, result.id);
    assert.equal(flowPrompts.length, previousCalls);
    await upload(`${productRoute}/video-upload/0`, 400);

    failDownload();
    const { job } = await api('/api/flow/jobs', {
      ...settings, accountId, kind: 'video', items: [{ mode: 'text', prompt: 'Video đã tạo trên Flow' }]
    });
    await wait(async () => (await api(`/api/flow/jobs/${job.id}`)).job, value => value.finishedAt);
    const { job: uploaded } = await upload(`/api/flow/jobs/${job.id}/video-upload/0`, 201);
    assert.equal(uploaded.status, 'success');
    assert.equal(uploaded.items[0].status, 'success');
    assert.equal(uploaded.items[0].attempts[0].charged, 'yes');
    assert.equal(flowPrompts.length, previousCalls);

    await api(`${productRoute}/resume`, { accountId });
    const completed = await wait(() => workflow.get(id), value => value.status === 'success');
    assert.equal(completed.videos[0].media.id, result.id);
    assert.equal(flowPrompts.length - previousCalls, 2);
  });
});

test('the KOL prompt writer handles image and video work one request at a time', async () => {
  const { promise: pendingImagePrompt, resolve: finishImagePrompt } = Promise.withResolvers();
  const stages = [];
  const workflow = new ProductWorkflow('', {});
  workflow.writeSalesPrompt = async (_product, _session, stage) => {
    stages.push(stage);
    if (stage === 'image') await pendingImagePrompt;
    return stage;
  };
  const signal = AbortSignal.timeout(5_000);
  const image = workflow.askSales({}, {}, 'image', signal);
  const video = workflow.askSales({}, {}, 'video', signal);
  try {
    await delay(0);
    assert.deepEqual(stages, ['image']);
  } finally { finishImagePrompt(); }
  assert.deepEqual(await Promise.all([image, video]), ['image', 'video']);
  assert.deepEqual(stages, ['image', 'video']);
});
