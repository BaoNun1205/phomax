export class SalesVideoQueue {
  constructor(workflow, reserveFlow, flowBusy) {
    Object.assign(this, { workflow, reserveFlow, flowBusy });
    this.entries = new Map();
    this.order = 0;
    this.active = null;
    this.closing = false;
  }

  restore(products) {
    for (const product of products) {
      const order = product.videoQueue?.order;
      if (!Number.isSafeInteger(order) || product.status === 'success') continue;
      this.entries.set(product.id, { order, product });
      this.order = Math.max(this.order, order);
    }
    this.kick();
  }

  nextQueued() {
    let first;
    for (const entry of this.entries.values()) {
      if (entry.product.status === 'queuedVideos' && (!first || entry.order < first.order)) first = entry;
    }
    return first?.product;
  }

  stage(product) {
    if (product.status === 'queuedVideos' && this.active?.product.id === product.id) return 'Đang chuẩn bị lượt tạo video trên Flow…';
    return product.stage;
  }

  async enqueue(product, signal, index) {
    signal.throwIfAborted();
    const previous = product.videoQueue;
    const order = previous?.order ?? ++this.order;
    product.videoQueue = { order, ...(previous?.started && { started: true }), ...(index !== undefined && { index }) };
    product.status = 'queuedVideos';
    product.stage = 'Đã chuẩn bị đủ ảnh và prompt. Đang chờ lượt Flow.';
    try {
      await this.workflow.save(product);
      signal.throwIfAborted();
    } catch (error) {
      if (previous) product.videoQueue = previous;
      else delete product.videoQueue;
      throw error;
    }
    this.entries.set(product.id, { order, product });
    this.kick();
  }

  kick() {
    if (this.closing || this.active || this.flowBusy()) return;
    const product = this.nextQueued();
    if (!product) return;
    const handle = { product, controller: new AbortController(), done: null };
    this.active = handle;
    handle.done = this.run(handle).catch(error => console.error('Không lưu được trạng thái hàng chờ video:', error.message));
  }

  async run({ product, controller: { signal } }) {
    const queued = product.videoQueue;
    let flow;
    try {
      if (product.videos.length !== 3) throw new Error('Dự án cần đủ 3 prompt để tạo video.');
      if (queued.index !== undefined || product.videos.some(item => item.status !== 'success')) {
        flow = await this.reserveFlow(product.settings);
        signal.throwIfAborted();
        await this.workflow.generateVideos(product, flow, signal, queued.index);
      }
      const finished = product.videos.every(item => item.status === 'success') && !product.error;
      if (finished) {
        product.status = 'success';
        product.stage = 'Đã hoàn tất 7 ảnh và 3 video.';
        delete product.videoQueue;
      } else if (queued.index !== undefined && !product.error) {
        delete queued.index;
      }
      await this.workflow.save(product);
      if (finished) this.entries.delete(product.id);
    } catch (error) {
      product.videoQueue = queued;
      product.status = signal.aborted ? 'cancelled' : 'error';
      product.stage = signal.aborted ? 'Đã dừng lượt tạo video.' : 'Đã dừng hàng chờ video.';
      product.error = String(error.message ?? 'Flow chưa hoàn tất tác vụ.').slice(0, 700);
      await this.workflow.save(product);
    } finally {
      flow?.release();
      this.active = null;
      this.kick();
    }
  }

  async cancel(id) {
    const product = this.entries.get(id)?.product;
    if (product?.status !== 'queuedVideos') return;
    const { videoQueue, ...result } = product;
    product.status = result.status = 'cancelled';
    result.stage = 'Đã rời hàng chờ video.';
    if (videoQueue.started) result.videoQueue = videoQueue;
    try { await this.workflow.save(result); }
    catch (error) { product.status = 'queuedVideos'; this.kick(); throw error; }
    if (result.videoQueue) this.entries.get(id).product = result;
    else this.entries.delete(id);
    this.kick();
    return result;
  }

  remove(id) {
    this.entries.delete(id);
    this.kick();
  }

  close() {
    this.closing = true;
    this.active?.controller.abort();
    return this.active?.done;
  }
}
