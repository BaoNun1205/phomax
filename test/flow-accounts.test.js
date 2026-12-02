import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { FlowAccounts, salesFlowImageAccounts } from '../src/flow-accounts.js';

test('renaming the Flow image profile preserves its assignment and session ID', async t => {
  const tempRoot = await realpath(os.tmpdir());
  const directory = await mkdtemp(path.join(tempRoot, 'flow-accounts-test-'));
  t.after(async () => {
    const target = await realpath(directory);
    assert.equal(path.dirname(target), tempRoot);
    assert.match(path.basename(target), /^flow-accounts-test-/u);
    await rm(target, { recursive: true });
  });
  const store = new FlowAccounts(directory);
  const primary = await store.create({ name: '1' });
  const secondary = await store.create({ name: '2' });
  assert.equal(salesFlowImageAccounts(await store.list())[0].id, primary.id);

  await store.update(primary.id, { name: ' Tạo ảnh ' });
  await store.update(secondary.id, { name: '1' });
  const reopened = new FlowAccounts(directory);
  const [selected] = salesFlowImageAccounts(await reopened.list());
  assert.equal(selected.id, primary.id);
  assert.equal(selected.name, 'Tạo ảnh');
  assert.equal(selected.enabled, true);

  await reopened.remove(primary.id);
  assert.equal(salesFlowImageAccounts(await reopened.list())[0].id, secondary.id);
});
