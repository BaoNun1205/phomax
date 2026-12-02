import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ProductWorkflow, validateProductInput } from '../src/product-workflow.js';
import { ProjectStore } from '../src/projects.js';

test('existing projects default to ngoclinh and drafts retain their selected channel and background', async t => {
  const tempRoot = await realpath(os.tmpdir());
  const directory = await mkdtemp(path.join(tempRoot, 'sales-channel-test-'));
  t.after(async () => {
    const target = await realpath(directory);
    assert.equal(path.dirname(target), tempRoot);
    assert.match(path.basename(target), /^sales-channel-test-/u);
    await rm(target, { recursive: true });
  });
  const workflow = new ProductWorkflow(directory, { projects: new ProjectStore(directory) });
  const original = { id: randomUUID(), name: 'Dự án hiện tại', items: [], status: 'paused' };
  await workflow.save(original);
  assert.equal((await workflow.get(original.id)).channelId, 'ngoclinh-review');

  const id = randomUUID();
  const fields = { description: 'Sản phẩm dùng lại', price: '100000', channelId: 'bichtram-review', background: 'product' };
  const draft = await workflow.saveDraft(id, fields);
  assert.equal(draft.channelId, 'bichtram-review');
  assert.equal((await workflow.get(id)).background, 'product');
  assert.equal((await workflow.saveDraft(id, { ...fields, channelId: undefined })).channelId, 'bichtram-review');
  const input = validateProductInput({
    ...fields, requestId: id, templateIndex: 1, settings: { aspect: '9:16' },
    images: [{ name: 'product.png', dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2a0AAAAASUVORK5CYII=' }]
  });
  const guide = {
    instructions: '', templateFile: '',
    master: '> Giá không phải {GIÁ_1}, không phải {GIÁ_2}, không phải {GIÁ_3}, không phải {GIÁ_4}, chỉ {GIÁ_5}.',
    templates: Array.from({ length: 15 }, (_, index) => ({ index: index + 1, name: `Mẫu ${index + 1}` }))
  };
  await workflow.createSales(input, guide, input.settings, null, 1);
  const started = await workflow.get(id);
  assert.equal(started.channelId, 'bichtram-review');
  assert.equal(started.background, 'product');
  assert.equal(validateProductInput({ ...input, background: 'default' }).background, undefined);
  assert.equal(validateProductInput({ ...input, background: 'factory' }).background, 'factory');
  assert.throws(() => validateProductInput({ ...input, background: 'invalid' }), /Chọn nền livestream/u);
  assert.equal((await workflow.get(original.id)).channelId, 'ngoclinh-review');
  assert.throws(() => validateProductInput({ ...input, channelId: 'unknown' }), /kênh KOL Review hợp lệ/u);
  await assert.rejects(workflow.saveDraft(randomUUID(), { ...fields, channelId: 'unknown' }), /kênh KOL Review hợp lệ/u);
});
