import assert from 'node:assert/strict';
import test from 'node:test';
import { completedSalesVideoCount, restoreReviewedVideo } from '../src/flow-media.js';
import { ProductWorkflow, needsSalesVideoScript } from '../src/product-workflow.js';
import { readVisualFilter } from '../src/sales-visual-filter.js';
import { withSalesVideoTexture, withSalesVideoTimecodes } from '../src/tiktok-sales.js';

const sand = { part: 'cát vàng', appearance: 'hạt nhỏ li ti nằm sát nhau, bề mặt mịn đều', motion: 'chảy thành dòng mảnh liên tục', reference: 1 };
const shotPrompt = 'Cắt thẳng theo thứ tự:\n' +
  [1, 2, 1, 3].map((ref, index) => `${index + 1}. ẢNH ${ref}. Giữ nguyên sản phẩm theo ảnh.`).join('\n');

test('an image cannot override the original texture or carry it into an unrelated shot', () => {
  const product = {
    references: [{}, {}], items: [
      { visualPlan: { variant: { references: [1], textures: [sand] } } },
      { visualPlan: { variant: { references: [2], textures: [] } } },
      { visualPlan: { variant: { references: [1] } } }
    ]
  };
  const scene = (index, textureCheck) => ({ index, state: 'cát vàng', textureCheck });
  const result = readVisualFilter(JSON.stringify({ name: 'Cát kim sa', scenes: [
    scene(1, { status: 'mismatch', visible: [sand.part], textures: [{ ...sand, appearance: 'hạt to như gạo' }] }),
    scene(2, { status: 'hidden' }),
    scene(3, { status: 'match', textures: [sand, { ...sand, reference: 2 }] })
  ] }), product, [1, 2, 3], true).scenes;
  assert.equal(result[0].textureCheck.status, 'mismatch');
  assert.deepEqual(result[0].textureCheck.textures, [sand]);
  assert.deepEqual(result[1].textureCheck.textures, []);
  assert.deepEqual(result[2].textureCheck.textures, [sand]);
  product.items.forEach((item, index) => {
    item.filename = `photo-${index}`;
    item.textureCheck = { ...result[index].textureCheck, filename: item.filename };
  });
  const refs = [1, 2, 3];
  const timed = withSalesVideoTimecodes(shotPrompt, 10);
  const locked = withSalesVideoTexture(timed, product, refs);
  assert.equal(withSalesVideoTexture(locked, product, refs), locked);
  assert.match(locked, /^4\. \[7-10s\] .*hạt nhỏ li ti.*chảy thành dòng mảnh/mu);
  assert.doesNotMatch(locked, /^2\..*hạt nhỏ li ti/mu);
  assert.doesNotMatch(locked, /hạt to như gạo/u);
  product.items[2].filename = 'new-image';
  assert.doesNotMatch(withSalesVideoTexture(locked, product, refs), /^4\..*hạt nhỏ li ti/mu);
});

test('old products are checked before Flow and an image mismatch only blocks dependent videos', async () => {
  const product = {
    id: 'example', flowProjectId: 'flow', items: Array.from({ length: 7 }, (_, index) => ({ index: index + 1, filename: `photo-${index + 1}` })),
    videos: [[1, 2, 3], [1, 4, 5], [1, 6, 7]].map((references, index) => ({
      index: index + 1, references, prompt: shotPrompt, referenceFiles: references.map(i => `photo-${i}`), status: 'pending'
    }))
  };
  const enqueued = [];
  const workflow = new ProductWorkflow('.', { enqueueVideos: (_product, _signal, index) => enqueued.push(index) });
  let checks = 0;
  workflow.readSalesVideoProfile = async () => {
    checks++;
    for (const item of product.items) {
      item.textureCheck = { filename: item.filename, status: 'hidden', textures: [] };
      item.handScaleCheck = { filename: item.filename, scales: [] };
    }
    Object.assign(product.items[4].textureCheck, { status: 'mismatch', detail: 'Hạt to như gạo.', textures: [sand] });
  };
  const signal = new AbortController().signal;
  assert.equal(needsSalesVideoScript(product, 1), true);
  await assert.rejects(workflow.prepareVideos(product, {}, signal, 1), /Ảnh 5.*Hạt to như gạo/u);
  assert.deepEqual(enqueued, []);
  await workflow.prepareVideos(product, {}, signal, 0);
  assert.deepEqual(enqueued, [0]);
  assert.equal(checks, 1);
});

test('a saved video is complete even if its old texture review flagged it', () => {
  const media = { id: 'clip', jobId: 'job', salesVideoIndex: 2, salesReferenceFiles: ['a', 'b'], textureCheck: { status: 'mismatch' } };
  const item = { index: 2, references: [1, 2], media, status: 'review', warning: 'Kết cấu khác ảnh gốc' };
  const product = { videos: [item], items: [{ filename: 'a' }, { filename: 'b' }] };
  const processed = { id: 'processed', sourceVideoId: media.id, upscaled: true, cleaned: true };
  assert.equal(completedSalesVideoCount(product, [media, processed]), 1);
  assert.equal(restoreReviewedVideo(item), true);
  assert.equal(item.status, 'success');
  assert.equal(item.warning, undefined);
  const failed = { status: 'error', media };
  assert.equal(restoreReviewedVideo(failed), false);
  assert.equal(failed.status, 'error');
});
