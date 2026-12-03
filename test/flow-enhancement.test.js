import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { once } from 'node:events';
import { completedSalesVideoCount, FlowMedia } from '../src/flow-media.js';
import { isCleanedVideo, isUpscaledVideo } from '../public/upscale-settings.js';
import { createApp } from '../src/server.js';

test('video processing waits across projects and continues after a failed operation', async t => {
  const tempRoot = await realpath(os.tmpdir());
  const directory = await mkdtemp(path.join(tempRoot, 'phomax-enhance-test-'));
  const capability = 'c'.repeat(64);
  const firstStarted = Promise.withResolvers(), releaseFirst = Promise.withResolvers();
  const secondStarted = Promise.withResolvers(), releaseSecond = Promise.withResolvers();
  const started = [];
  t.mock.method(FlowMedia.prototype, 'enhanceVideo', async projectId => {
    started.push(projectId);
    firstStarted.resolve();
    await releaseFirst.promise;
    throw new Error('Encoder failure');
  });
  t.mock.method(FlowMedia.prototype, 'removeWatermarks', async projectId => {
    started.push(projectId);
    secondStarted.resolve();
    await releaseSecond.promise;
    return [];
  });
  t.mock.method(FlowMedia.prototype, 'upscaleVideos', async projectId => { started.push(projectId); return []; });
  const app = createApp({ directory, uiCapability: capability });
  t.after(async () => {
    releaseFirst.resolve(); releaseSecond.resolve();
    await app.close();
    const target = await realpath(directory);
    assert.equal(path.dirname(target), tempRoot);
    assert.match(path.basename(target), /^phomax-enhance-test-/u);
    await rm(target, { recursive: true });
  });
  await once(app.server.listen(0, '127.0.0.1'), 'listening');
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  const headers = { 'X-Studio-Session': capability, 'Content-Type': 'application/json' };
  const store = new FlowMedia(directory).projects;
  const projects = await Promise.all(['One', 'Two', 'Three'].map(name => store.create(name)));
  const post = (route, projectId, stream = false) => fetch(origin + '/api/flow/' + route, {
    method: 'POST', headers: { ...headers, ...(stream && { Accept: 'text/event-stream' }) },
    body: JSON.stringify({ projectId, mediaId: randomUUID(), mediaIds: [randomUUID()] })
  });
  const first = post('enhance-video', projects[0].id);
  await firstStarted.promise;
  const second = await post('remove-watermark', projects[1].id, true);
  const secondReader = second.body.getReader();
  assert.match(new TextDecoder().decode((await secondReader.read()).value), /"stage":"queued"/u);
  const third = await post('upscale-video', projects[2].id, true);
  const thirdReader = third.body.getReader();
  assert.match(new TextDecoder().decode((await thirdReader.read()).value), /"stage":"queued"/u);
  assert.deepEqual(started, [projects[0].id]);
  const activity = await (await fetch(origin + '/api/project-activity', { headers })).json();
  assert.equal(activity.flow[projects[1].id], 'queuedVideoEnhancement');
  assert.equal(activity.flow[projects[2].id], 'queuedVideoEnhancement');
  const deletion = await fetch(origin + '/api/flow/projects/' + projects[1].id, { method: 'DELETE', headers });
  assert.equal(deletion.status, 409);
  releaseFirst.resolve();
  assert.equal((await first).status, 400);
  await secondStarted.promise;
  assert.deepEqual(started, projects.slice(0, 2).map(project => project.id));
  releaseSecond.resolve();
  const finish = async reader => { while (!(await reader.read()).done) {} };
  await Promise.all([finish(secondReader), finish(thirdReader)]);
  assert.deepEqual(started, projects.map(project => project.id));
});

test('video enhancement keeps the intermediate outside the gallery and runs only missing steps', async t => {
  const tempRoot = await realpath(os.tmpdir());
  const directory = await mkdtemp(path.join(tempRoot, 'phomax-enhance-test-'));
  t.after(async () => {
    const target = await realpath(directory);
    assert.equal(path.dirname(target), tempRoot);
    assert.match(path.basename(target), /^phomax-enhance-test-/u);
    await rm(target, { recursive: true });
  });
  const media = new FlowMedia(directory);
  const id = randomUUID();
  const source = { metadata: { id, kind: 'video', filename: id + '.mp4', model: 'veo', duration: 10 }, file: 'original.mp4' };
  media.get = async () => source;
  const stages = [];
  let failures = 0;
  const { promise: pending, resolve: release } = Promise.withResolvers();
  media.cleanVideoFile = async (item, work, report) => {
    assert.equal(item, source);
    await pending;
    report(90);
    const file = path.join(work, 'lossless.mp4');
    await writeFile(file, 'cleaned');
    return file;
  };
  media.upscaleVideoItems = async (_projectId, [item], options, report) => {
    assert.equal(item.metadata.cleaned, true);
    assert.equal(options.cas, 0.4);
    assert.equal(item.metadata.duration, 10);
    if (failures++ === 0) throw new Error('Encoder failure');
    report({ percent: 100 });
    return [{ upscaled: true, cleaned: true, file: item.file }];
  };
  const options = { cas: 0.4 };
  const report = event => stages.push([event.stage, event.percent]);
  const inFlight = media.enhanceVideo('default', id, options, report);
  try {
    await assert.rejects(media.enhanceVideo('default', id), /đang được xử lý/u);
    await assert.rejects(media.remove('default', id), /đang được xử lý/u);
  } finally { release(); }
  await assert.rejects(inFlight, /Encoder failure/u);
  assert.deepEqual(await readdir(path.join(media.root, 'work')), []);
  stages.length = 0;
  const [result] = await media.enhanceVideo('default', id, options, report);
  assert(result.file.startsWith(path.join(media.root, 'work') + path.sep));
  assert.deepEqual(stages, [['logo', 0], ['logo', 45], ['upscale', 50], ['upscale', 100]]);
  assert.deepEqual(await readdir(path.join(media.root, 'work')), []);

  source.metadata.cleaned = true;
  stages.length = 0;
  await media.enhanceVideo('default', id, options, report);
  assert.deepEqual(stages, [['upscale', 100]]);
  source.metadata.cleaned = false;
  source.metadata.upscaled = true;
  media.removeWatermarks = async (_projectId, ids, progress) => {
    assert.deepEqual(ids, [id]);
    progress({ percent: 100 });
    return [{ ...source.metadata, cleaned: true }];
  };
  stages.length = 0;
  const [final] = await media.enhanceVideo('default', id, options, report);
  assert(final.cleaned && final.upscaled);
  assert.deepEqual(stages, [['logo', 100]]);
  delete source.metadata.cleaned;
  source.metadata.prompt = '[1080p] [Đã xóa logo] Prompt cũ';
  assert(isCleanedVideo(source.metadata));
  assert(isUpscaledVideo(source.metadata));
  assert.deepEqual(await media.enhanceVideo('default', id, options), [source.metadata]);
});

test('the latest video per slot uses its own source and current approved images', () => {
  const original = { id: 'first', prompt: 'Thoại riêng', jobId: 'old', createdAt: '2026-11-30T00:00:00.000Z' };
  const legacyDone = { id: 'finished', prompt: '[1080p] [Đã xóa logo] Thoại riêng' };
  const item = { filename: 'approved.png' };
  const video = { index: 1, status: 'success', references: [1], media: original };
  const product = { items: [item], videos: [video] };
  assert.equal(completedSalesVideoCount(product, [legacyDone, original]), 1);
  const newer = { id: 'second', prompt: original.prompt, jobId: 'new', createdAt: '2026-11-30T01:00:00.000Z',
    salesVideoIndex: 1, salesReferenceFiles: ['approved.png'] };
  assert.equal(completedSalesVideoCount(product, [original, legacyDone, newer]), 0);
  const final = { id: 'done-second', cleaned: true, upscaled: true, sourceVideoId: newer.id,
    sourceVideoCreatedAt: newer.createdAt, salesVideoIndex: 1, salesReferenceFiles: ['approved.png'] };
  assert.equal(completedSalesVideoCount(product, [original, final]), 1);
  item.filename = 'approved-new.png';
  video.status = 'pending';
  assert.equal(completedSalesVideoCount(product, [original, final]), 0);
});

test('a processed merged video counts only its distinct original clips, including legacy merges', () => {
  const sources = ['KOL giới thiệu', 'Giá bán\n\nChi tiết', 'Tính năng'].map((prompt, index) => ({
    id: `source-${index}`, prompt, jobId: 'job'
  }));
  const product = { items: [], videos: sources.map(media => ({ status: 'success', media })) };
  const makeLegacy = clips => ({
    cleaned: true, upscaled: true,
    prompt: `[1080p] [Đã xóa logo] [Video gộp ${clips.length} đoạn]\n` +
      clips.map(({ prompt }, index) => `${index + 1}. ${prompt}`).join('\n\n')
  });
  assert.equal(completedSalesVideoCount(product, [...sources, makeLegacy(sources)]), 3);
  assert.equal(completedSalesVideoCount(product, [...sources, makeLegacy([sources[0], sources[0], sources[1]])]), 2);
  assert.equal(completedSalesVideoCount(product, [{ cleaned: true, upscaled: true,
    mergedSources: sources.map(({ id }) => ({ sourceVideoId: id })) }]), 3);
});
