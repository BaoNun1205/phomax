import assert from 'node:assert/strict';
import test from 'node:test';
import { SalesVideoQueue } from '../src/sales-video-queue.js';

function product(id, status, videoQueue) {
  return { id, name: id, status, videoQueue, videos: Array.from({ length: 3 }, () => ({ status: 'pending' })) };
}

test('a new project runs when Flow is free even with two unfinished stopped projects', async () => {
  const stopped = product('stopped', 'cancelled', { order: 1, started: true });
  const partial = product('partial', 'partial', { order: 2, started: true });
  const next = product('new', 'writingVideos');
  const generated = [];
  let flowBusy = true;
  const queue = new SalesVideoQueue({
    save: async () => {},
    async generateVideos(job) {
      generated.push(job.id);
      for (const video of job.videos) video.status = 'success';
    }
  }, async () => ({ release() {} }), () => flowBusy);

  queue.restore([stopped, partial]);
  await queue.enqueue(next, new AbortController().signal);
  assert.equal(queue.active, null);
  assert.equal(queue.stage(next), next.stage);
  flowBusy = false;
  queue.kick();
  assert.equal(queue.active?.product, next);
  await queue.active.done;

  assert.deepEqual(generated, ['new']);
  assert.equal(next.status, 'success');
  assert.equal(stopped.status, 'cancelled');
  assert.equal(partial.status, 'partial');
});

test('stopping a running project releases Flow for the next queued project', async () => {
  const first = product('first', 'writingVideos');
  const next = product('next', 'writingVideos');
  const generated = [];
  let began;
  const started = new Promise(resolve => { began = resolve; });
  const queue = new SalesVideoQueue({
    save: async () => {},
    async generateVideos(job, _flow, signal) {
      generated.push(job.id);
      if (job === first) {
        job.videoQueue.started = true;
        began();
        await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
      }
      for (const video of job.videos) video.status = 'success';
    }
  }, async () => ({ release() {} }), () => false);

  await queue.enqueue(first, new AbortController().signal);
  await started;
  const running = queue.active;
  await queue.enqueue(next, new AbortController().signal);
  assert.equal(queue.active, running);
  running.controller.abort();
  await running.done;
  await queue.active?.done;

  assert.equal(first.status, 'cancelled');
  assert.deepEqual(generated, ['first', 'next']);
  assert.equal(next.status, 'success');
});
