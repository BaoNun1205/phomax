import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ProductWorkflow, validateProductInput } from '../src/product-workflow.js';
import { ProjectStore } from '../src/projects.js';
import { FlowMedia } from '../src/flow-media.js';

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
  const original = { id: randomUUID(), name: 'Dự án hiện tại', createdAt: '2026-01-01T00:00:00.000Z', items: [], status: 'paused' };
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

test('each channel remembers its used template after project deletion and restart', async t => {
  const tempRoot = await realpath(os.tmpdir());
  const directory = await mkdtemp(path.join(tempRoot, 'sales-channel-test-'));
  t.after(async () => {
    const target = await realpath(directory);
    assert.equal(path.dirname(target), tempRoot);
    assert.match(path.basename(target), /^sales-channel-test-/u);
    await rm(target, { recursive: true });
  });
  const dependencies = { projects: new ProjectStore(directory), flowMedia: new FlowMedia(directory) };
  let workflow = new ProductWorkflow(directory, dependencies);
  const legacy = {
    id: randomUUID(), name: 'Bộ cũ', createdAt: '2026-01-01T00:00:00.000Z',
    status: 'paused', template: { index: 4 }, items: [], videos: []
  };
  await workflow.save(legacy);
  assert.equal((await workflow.channelTemplates())['ngoclinh-review'].templateIndex, 4);
  await workflow.remove(legacy);
  workflow = new ProductWorkflow(directory, dependencies);
  assert.equal((await workflow.channelTemplates())['ngoclinh-review'].templateIndex, 4);

  const fields = { description: 'Sản phẩm', price: '100000', channelId: 'bichtram-review', templateIndex: 8 };
  const draft = await workflow.saveDraft(randomUUID(), fields);
  assert.equal((await workflow.channelTemplates())['bichtram-review'], undefined);
  const input = validateProductInput({
    ...fields, requestId: draft.id, settings: { aspect: '9:16' },
    images: [{ name: 'product.png', dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2a0AAAAASUVORK5CYII=' }]
  });
  const guide = {
    instructions: '', templateFile: '', master: '> Giá không phải {GIÁ_1}, không phải {GIÁ_2}, không phải {GIÁ_3}, không phải {GIÁ_4}, chỉ {GIÁ_5}.',
    templates: Array.from({ length: 15 }, (_, i) => ({ index: i + 1, name: `Mẫu ${i + 1}` }))
  };
  const started = await workflow.createSales(input, guide, input.settings, null, 1);
  started.status = 'paused';
  await workflow.save(started);
  await workflow.remove(started);
  workflow = new ProductWorkflow(directory, dependencies);
  const channels = await workflow.channelTemplates();
  assert.equal(channels['ngoclinh-review'].templateIndex, 4);
  assert.equal(channels['bichtram-review'].templateIndex, 8);
  await workflow.channelTemplates(legacy);
  assert.deepEqual(await workflow.channelTemplates(), channels);
});
