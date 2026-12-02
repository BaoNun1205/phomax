import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { PhoneWifi } from '../src/phone-wifi.js';
import { ProjectStore } from '../src/projects.js';
import { createApp } from '../src/server.js';

test('the phone QR serves only the selected video on a separate expiring LAN listener', async t => {
  const temporary = await realpath(os.tmpdir());
  const directory = await mkdtemp(path.join(temporary, 'phomax-wifi-test-'));
  const network = { name: 'Test Wi-Fi', address: '127.0.0.1', prefix: 8 };
  const phoneWifi = new PhoneWifi({ networks: () => [network], ttlMs: 1_000, port: 0 });
  const capability = '7'.repeat(64);
  const app = createApp({ directory, phoneWifi, uiCapability: capability, flowBrowser: { closeAll: async () => {} } });
  t.after(async () => {
    try { await app.close(); }
    finally {
      const target = await realpath(directory);
      assert.equal(path.dirname(target), temporary);
      assert.match(path.basename(target), /^phomax-wifi-test-/u);
      await rm(target, { recursive: true });
    }
  });
  await once(app.server.listen(0, '127.0.0.1'), 'listening');
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  const project = await new ProjectStore(directory, 'flow').get('default');
  await mkdir(project.directory, { recursive: true });
  async function saveMedia(kind, extension, bytes) {
    const id = randomUUID(), filename = `${id}.${extension}`;
    await writeFile(path.join(project.directory, filename), bytes);
    await writeFile(path.join(project.directory, `${id}.json`), JSON.stringify({ id, kind, filename, projectId: project.id }));
    return { id, filename, bytes };
  }
  const video = await saveMedia('video', 'mp4', 'first video');
  const other = await saveMedia('video', 'mp4', 'second video');
  const image = await saveMedia('image', 'png', 'image');
  const share = (entry, headers = {}, body = {}) => fetch(`${origin}/api/flow/media/default/${entry.id}/phone-wifi`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body)
  });
  const authorized = { 'X-Studio-Session': capability };

  assert.equal((await share(video)).status, 403);
  assert.equal((await share(image, authorized)).status, 400);
  assert.equal((await share(video, authorized, { address: '203.0.113.10' })).status, 400);
  const response = await share(video, authorized);
  assert.equal(response.status, 201);
  const first = await response.json();
  assert.match(first.qrSvg, /^<svg\b/u);
  assert.equal(first.address, network.address);
  const link = new URL(first.url);
  assert.notEqual(link.origin, origin);
  assert.equal((await fetch(`${link.origin}/api/flow/jobs`)).status, 404);
  assert.equal((await fetch(`${link.origin}/incorrect-token`)).status, 404);
  assert.equal((await fetch(first.url, { method: 'HEAD' })).headers.get('Content-Length'), String(video.bytes.length));

  const download = await fetch(first.url);
  assert.equal(download.headers.get('Content-Type'), 'video/mp4');
  assert.equal(download.headers.get('Content-Disposition'), `attachment; filename="${video.filename}"`);
  assert.equal(await download.text(), video.bytes);

  const second = await (await share(other, authorized)).json();
  assert.equal(new URL(second.url).origin, link.origin);
  assert.notEqual(second.url, first.url);
  const old = await fetch(first.url).catch(() => null);
  assert(!old || old.status === 404);
  assert.equal(await (await fetch(second.url)).text(), other.bytes);
  await delay(second.expiresAt - Date.now() + 25);
  const expired = await fetch(second.url).catch(() => null);
  assert(!expired || expired.status === 404);
});
