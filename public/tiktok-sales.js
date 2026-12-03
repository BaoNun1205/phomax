import { defaultSalesChannel, salesChannels } from './sales-channels.js';
import { updateProjectAction } from './compose.js';

const $ = id => document.getElementById(id);
const queued = product => ['queuedPreparation', 'queuedImages', 'queuedVideoPrompts', 'queuedVideos'].includes(product?.status);
const active = product => queued(product) || ['writing', 'generating', 'writingVideos', 'generatingVideos'].includes(product?.status);
const photoRatios = ['1:1', '16:9', '9:16', '3:2', '2:3'];

export function initTikTokSales({ api, readFileData, loadReferenceFiles, icon, onBusy, onProductChange, onSettingsChange, closeSidebar }) {
  const form = $('product-form');
  const referencePanel = $('product-drop');
  const referenceButtons = [$('product-choose-images'), $('product-add-images')];
  const historyList = $('sales-project-list');
  const kolDialog = $('sales-kol-dialog');
  const kolEndpoint = '/api/sales/kol-images';
  let kolImages = [], kolImageId, libraryKolImageId, updatingKol = false;
  const kolPreviewUrls = new Map();
  const deleteDialog = $('delete-product-dialog');
  const editDialog = $('sales-image-edit-dialog');
  const selectionKey = 'studio-tiktok-product';
  const requestKey = 'studio-tiktok-request';
  const paneKey = id => `studio-tiktok-pane:${id}`;
  let product, guide, models = [], accounts = [], attachments = [], timer, pollingId, submitting = false, reading = false;
  let loading, requestedProductId, opening = false, configuringLegacy = false;
  let deleteTarget, deleting = false, historyVersion = 0;
  let projectActivity;
  let editIndex, savingEdit = false, stopping = false;
  let draft, draftTimer;
  let selectedChannel = defaultSalesChannel;
  options($('product-channel'), salesChannels.map(channel => [channel.id, channel.name]), defaultSalesChannel);
  const remembered = (() => { try { return JSON.parse(localStorage.getItem('studio-tiktok-settings')) ?? {}; } catch { return {}; } })();
  const navigationLocked = () => submitting || reading || opening || deleting || stopping;
  const formLocked = () => navigationLocked() || active(product);

  function status(message = '', error = false) {
    $('product-status').textContent = message;
    $('product-status').className = message ? `message${error ? ' error' : ''}` : '';
  }

  function controls() {
    const busy = submitting || active(product);
    const locked = formLocked();
    onBusy(busy);
    for (const panel of [form, $('product-settings')]) {
      for (const field of panel.querySelectorAll('input:not(.kol-card-input), textarea, select')) field.disabled = locked;
    }
    $('product-kol-picker').disabled = locked;
    $('sales-kol-use').disabled = locked || updatingKol || !libraryKolImageId;
    $('product-submit').disabled = locked || !attachments.length || !guide?.templates.length || !models.length;
    $('product-submit').textContent = product && product.status !== 'draft' ? 'Tạo bộ mới từ thông tin này' : 'Tạo 7 ảnh';
    for (const button of referenceButtons) button.disabled = locked;
    $('product-add-images').disabled ||= attachments.length >= 7;
    for (const button of $('product-attachments').querySelectorAll('button')) button.disabled = locked;
    $('product-cancel').hidden = !active(product);
    $('product-cancel').disabled = stopping;
    $('product-cancel').textContent = queued(product) ? 'Rời hàng chờ' : 'Dừng';
    $('product-new').disabled = navigationLocked();
    for (const button of historyList.querySelectorAll('[data-new-channel]')) button.disabled = navigationLocked();
    updateHistorySelection();
    const hasRevisions = product?.items.some(item => item.revision);
    $('product-resume').hidden = locked || !product || product.status === 'success' && !!product.settings && !hasRevisions || !product.settings && product.completed !== 7;
    const rewriteVideoPrompts = $('product-rewrite-video-prompts');
    rewriteVideoPrompts.hidden = locked || !product?.settings || product.completed !== 7 || product.videos?.length !== 3 || hasRevisions;
    $('sales-task-actions').hidden = $('product-cancel').hidden && $('product-resume').hidden && rewriteVideoPrompts.hidden;
  }

  function options(element, choices, preferred) {
    element.replaceChildren(...choices.map(([id, label]) => new Option(label, id)));
    if (choices.some(([id]) => String(id) === String(preferred))) element.value = String(preferred);
  }

  function renderModel(previousDuration, previousResolution) {
    const model = models.find(item => item.aliases[0] === $('product-model').value);
    const duration = model?.durations.includes(Number(previousDuration)) ? previousDuration : model?.durations.includes(10) ? 10 : model?.durations.at(-1);
    options($('product-duration'), (model?.durations ?? []).map(value => [value, `${value} giây`]), duration);
    const resolutions = [['auto', 'Mặc định của Flow']];
    if (/^omni/i.test($('product-model').value)) resolutions.push(['720p', '720p'], ['360p', '360p']);
    options($('product-resolution'), resolutions, previousResolution);
  }

  async function loadFlow() {
    const [catalog, result] = await Promise.all([api('/api/flow/models'), api('/api/flow/accounts')]);
    const previous = settings();
    models = catalog.video.models.filter(item => item.ref_cap >= 3 && item.durations?.length);
    accounts = result.accounts;
    const model = previous.model || remembered.model || models.find(item => item.durations.includes(10))?.aliases[0];
    options($('product-model'), models.map(item => [item.aliases[0], item.label ?? item.name]), model);
    options($('product-aspect'), catalog.video.aspects.filter(item => photoRatios.includes(item.ratio)).map(item => [item.ratio, item.label ?? item.ratio]), previous.aspect || remembered.aspect || '9:16');
    const accountOptions = [['auto', 'Tự chuyển tài khoản Flow'], ...accounts.filter(item => item.enabled).map(item => [item.id, `${item.name}${item.email ? ' · ' + item.email : ''}`])];
    options($('product-account'), accountOptions, previous.accountId || remembered.accountId);
    renderModel(previous.duration || remembered.duration, previous.resolution || remembered.resolution);
    onSettingsChange(settings());
    controls();
  }

  function settings() {
    return { accountId: $('product-account').value, model: $('product-model').value, aspect: $('product-aspect').value, duration: Number($('product-duration').value), resolution: $('product-resolution').value };
  }

  function setGuide(value) {
    guide = value;
    $('sales-instructions').value = value.instructions;
    $('sales-master').value = value.master;
    $('sales-template-file').value = value.templateFile;
    const rules = value.productScaleRules ?? [];
    $('sales-size-guide').hidden = !rules.length;
    $('sales-size-rules').replaceChildren(...rules.map(rule => {
      const item = document.createElement('li');
      item.textContent = rule;
      return item;
    }));
    options($('product-template'), value.templates.map(item => [item.index, `Mẫu ${item.index} · ${item.name}`]), $('product-template').value || remembered.templateIndex);
    controls();
  }

  function updateHistorySelection() {
    const visible = location.hash.startsWith('#/ban-hang-tiktok');
    const locked = navigationLocked();
    for (const link of historyList.querySelectorAll('[data-product-id]')) {
      const current = link.dataset.productId === product?.id;
      link.classList.toggle('active', visible && current);
      if (visible && current) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
      if (locked && !current) link.setAttribute('aria-disabled', 'true');
      else link.removeAttribute('aria-disabled');
    }
    updateHistoryActions();
  }

  function updateHistoryActions() {
    for (const button of historyList.querySelectorAll('[data-delete-product-id]')) {
      const id = button.dataset.deleteProductId, current = id === product?.id;
      const task = projectActivity?.products[id];
      const linked = projectActivity?.flow[button.dataset.videoProjectId] ?? projectActivity?.images[button.dataset.imageProjectId];
      const fallback = current ? product.status : !projectActivity ? button.dataset.productStatus : null;
      const status = task && task !== 'updating' && linked !== 'enhancingVideo' ? task : linked ?? task ?? fallback;
      updateProjectAction(button, status, deleting || (current && (formLocked() || savingEdit)));
    }
  }

  async function loadHistory() {
    const version = ++historyVersion;
    const { products } = await api('/api/products');
    if (version !== historyVersion) return products;
    historyList.replaceChildren(...salesChannels.map(channel => {
      const group = document.createElement('details');
      group.className = 'sales-channel';
      group.dataset.channelId = channel.id;
      group.open = localStorage.getItem(`studio-sales-channel-open:${channel.id}`) !== '0';
      const heading = document.createElement('summary');
      const label = document.createElement('span');
      label.textContent = channel.name;
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'nav-action-btn';
      add.dataset.newChannel = channel.id;
      add.title = `Tạo dự án trong ${channel.name}`;
      add.setAttribute('aria-label', add.title);
      add.append(icon('plus'));
      add.addEventListener('click', event => {
        event.preventDefault();
        newProduct(channel.id).catch(error => status(error.message, true));
      });
      heading.append(label, add);
      group.append(heading);
      group.addEventListener('toggle', () => localStorage.setItem(`studio-sales-channel-open:${channel.id}`, group.open ? '1' : '0'));
      const entries = products.filter(item => (item.channelId ?? defaultSalesChannel) === channel.id).map(item => {
        const row = document.createElement('div');
        const link = document.createElement('a');
        const remove = document.createElement('button');
        const complete = document.createElement('span');
        row.className = 'project-entry';
        link.className = 'subnav-item project-link';
        link.href = '#/ban-hang-tiktok/' + item.id;
        link.dataset.productId = item.id;
        link.textContent = item.name;
        link.title = active(item) ? `${item.name} · ${item.stage}` : item.name;
        complete.className = 'project-complete-mark';
        complete.title = 'Hoàn tất 3/3 video · Xóa logo + Ultra HD 1080p';
        complete.setAttribute('role', 'img');
        complete.setAttribute('aria-label', complete.title);
        complete.hidden = item.finishedVideoCount !== 3;
        complete.append(icon('check'));
        remove.type = 'button';
        remove.className = 'icon-button delete-project-button';
        remove.dataset.deleteProductId = item.id;
        remove.dataset.productStatus = item.status;
        remove.dataset.deleteLabel = 'Xóa bộ ' + item.name;
        if (item.projectId) remove.dataset.imageProjectId = item.projectId;
        if (item.flowProjectId) remove.dataset.videoProjectId = item.flowProjectId;
        remove.addEventListener('click', () => {
          deleteTarget = item.id;
          $('delete-product-description').textContent = `Xóa “${item.name}” cùng ảnh tham chiếu, ảnh và video đã lưu trên máy? Thao tác này không thể hoàn tác.`;
          deleteProductError();
          deleteDialog.showModal();
        });
        row.append(link, complete, remove);
        return row;
      });
      group.append(...entries);
      return group;
    }));
    updateHistorySelection();
    return products;
  }

  function render(value) {
    const previousId = product?.id;
    product = value;
    if (previousId !== value.id || value.settings) configuringLegacy = false;
    const revisions = value.items.filter(item => item.revision).length;
    $('product-resume').textContent = value.settings
      ? revisions ? `Tiếp tục · Chỉnh ${revisions} ảnh` : value.completed === 7 ? 'Tiếp theo · Tạo video' : 'Tiếp tục · Tạo ảnh'
      : configuringLegacy ? 'Bắt đầu tạo 3 video' : 'Tạo 3 video từ bộ ảnh này';
    status(value.error ? `${value.stage} ${value.error}` : value.status === 'success' && !value.stage?.startsWith('Đã viết lại ') ? '' : value.stage, Boolean(value.error) && value.status !== 'cancelled');
    controls();
    onProductChange();
  }

  function selectOption(id, value) {
    const select = $(id);
    if (typeof value === 'string' && [...select.options].some(option => option.value === value)) {
      select.value = value;
      if (id === 'product-channel') selectedChannel = value;
    }
  }

  function fillForm(value) {
    selectOption('product-channel', value.channelId ?? defaultSalesChannel);
    $('product-description').value = value.description;
    $('product-price').value = String(value.price ?? '');
    selectOption('product-background', value.background ?? 'default');
    $('product-tet').checked = Boolean(value.tet);
    selectOption('product-template', String(value.template?.index ?? value.templateIndex ?? 1));
    kolImageId = value.kolImageId;
    if (kolImageId === undefined && value.status !== 'draft') kolImageId = value.kolReference ? 'legacy' : null;
    renderKolSelection();
    if (value.settings) {
      selectOption('product-account', value.settings.accountId);
      selectOption('product-model', value.settings.model);
      selectOption('product-aspect', value.settings.aspect);
      renderModel(value.settings.duration, value.settings.resolution);
      onSettingsChange(settings());
    }
  }

  function productFields() {
    return {
      channelId: $('product-channel').value,
      description: $('product-description').value.trim(), price: $('product-price').value,
      background: $('product-background').value, tet: $('product-tet').checked,
      templateIndex: Number($('product-template').value) || 1,
      kolImageId: kolImageId === undefined ? kolImages[0]?.id : kolImageId
    };
  }

  function readProductImages(entries) {
    return Promise.all(entries.map(async ({ name, file }) => ({ name, dataUrl: await readFileData(file) })));
  }

  function draftRecord(id, name, saved, images = []) {
    return { id, name, saved, images, pending: Promise.resolve() };
  }

  function saveFormDraft() {
    clearTimeout(draftTimer); draftTimer = undefined;
    if (product && product.status !== 'draft') return;
    const fields = productFields();
    if (!fields.description) return draft?.pending;
    const current = draft ??= draftRecord(crypto.randomUUID());
    const saved = JSON.stringify(fields), images = [...attachments];
    current.pending = current.pending.then(async () => {
      const imagesChanged = images.length !== current.images.length || images.some((image, index) => image !== current.images[index]);
      if (saved === current.saved && !imagesChanged) return;
      const body = imagesChanged ? { ...fields, images: await readProductImages(images) } : fields;
      const { product: next } = await api(`/api/products/${current.id}/draft`, { method: 'PUT', body: JSON.stringify(body) });
      const renamed = current.name !== next.name;
      const changedChannel = product?.channelId !== next.channelId;
      Object.assign(current, { name: next.name, saved, images });
      if (draft === current) {
        localStorage.setItem(selectionKey, next.id);
        if (submitting) product = next;
        else render(next);
      }
      if (renamed || changedChannel) loadHistory().catch(error => {
        if (draft === current && !submitting) status(`Đã lưu bản nháp. ${error.message}`, true);
      });
    }).catch(error => {
      if (draft === current && !submitting) status(`Chưa lưu bản nháp. ${error.message}`, true);
      return false;
    });
    return current.pending;
  }

  function scheduleDraftSave() {
    if (product && product.status !== 'draft') return;
    if (!draft) { saveFormDraft(); return; }
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveFormDraft, 250);
  }

  function watch(id) {
    if (pollingId === id) return;
    pollingId = id;
    async function poll() {
      try {
        const { product: next } = await api('/api/products/' + id);
        if (pollingId !== id) return;
        const changedStage = next.status !== product?.status;
        render(next);
        if (!active(next)) { pollingId = null; await loadHistory(); return; }
        if (changedStage) loadHistory().catch(() => {});
      } catch (error) { if (pollingId !== id) return; status(`${error.message} Đang thử đọc lại tiến độ.`, true); }
      if (pollingId === id) timer = setTimeout(poll, 1200);
    }
    timer = setTimeout(poll, 500);
  }

  async function openProduct(id) {
    if (opening) return;
    opening = true; controls();
    try {
      if (await saveFormDraft() === false) return;
      const { product: next } = await api('/api/products/' + id);
      clearTimeout(timer); pollingId = null;
      fillForm(next);
      clearAttachments();
      localStorage.setItem(selectionKey, id); render(next);
      if (active(next)) watch(id);
      try {
        attachments = makeAttachments(await loadReferenceFiles(id));
        showAttachments();
      } catch (error) { referenceMessage(error.message); }
      draft = next.status === 'draft' ? draftRecord(next.id, next.name, JSON.stringify(productFields()), [...attachments]) : undefined;
    } finally { opening = false; controls(); }
  }

  async function action(suffix, body) {
    if (submitting || active(product)) return;
    const videoUpload = body instanceof File;
    submitting = true; controls();
    try {
      const options = videoUpload ? { body, headers: { 'Content-Type': 'video/mp4' } } : { body: JSON.stringify(body) };
      const { product: next } = await api(`/api/products/${product.id}${suffix}`, { method: 'POST', ...options });
      render(next);
      if (videoUpload) await loadHistory();
      else watch(next.id);
    } catch (error) {
      status(error.message, true);
      if (videoUpload) throw error;
    }
    finally { submitting = false; controls(); onProductChange(); }
  }

  function editError(text = '') {
    const element = $('sales-image-edit-error');
    element.textContent = text;
    element.className = text ? 'message error' : '';
  }

  async function saveRevision(request) {
    if (savingEdit || formLocked() || !product?.settings || editIndex === undefined) return;
    savingEdit = submitting = true; controls(); editError();
    $('sales-image-edit-request').disabled = $('sales-image-edit-save').disabled = $('sales-image-edit-remove').disabled = true;
    try {
      const { product: next } = await api(`/api/products/${product.id}/image-revisions/${editIndex}`, { method: 'PUT', body: JSON.stringify({ request }) });
      render(next);
      editDialog.close();
    } catch (error) { editError(error.message); }
    finally {
      savingEdit = submitting = false;
      $('sales-image-edit-request').disabled = $('sales-image-edit-save').disabled = $('sales-image-edit-remove').disabled = false;
      controls(); onProductChange();
    }
  }
  $('sales-image-edit-form').addEventListener('submit', event => {
    event.preventDefault();
    const request = $('sales-image-edit-request').value;
    if (request.trim()) saveRevision(request);
    else editError('Nhập yêu cầu chỉnh sửa ảnh.');
  });
  $('sales-image-edit-remove').addEventListener('click', () => saveRevision(''));
  editDialog.addEventListener('cancel', event => { if (savingEdit) event.preventDefault(); });

  function referenceMessage(message = '') {
    const element = $('product-reference-message');
    element.textContent = message;
    element.className = message ? 'message error' : '';
  }

  function showAttachments() {
    const count = attachments.length;
    referencePanel.classList.toggle('has-images', count > 0);
    referencePanel.classList.toggle('single-image', count === 1);
    $('product-reference-empty').hidden = count > 0;
    for (const id of ['product-add-images', 'product-reference-count', 'product-reference-paste-hint']) $(id).hidden = !count;
    $('product-reference-count').textContent = `${count} ảnh`;
    $('product-attachments').replaceChildren(...attachments.map((image, index) => {
      const tile = document.createElement('div'), preview = document.createElement('img'), label = document.createElement('span'), remove = document.createElement('button');
      tile.className = 'reference-card'; preview.src = image.url; preview.alt = image.name;
      label.textContent = count > 1 ? `${index + 1}. ${image.name}` : image.name;
      label.title = image.name;
      remove.type = 'button'; remove.className = 'icon-button'; remove.setAttribute('aria-label', `Bỏ ảnh ${index + 1}`); remove.append(icon('close'));
      remove.addEventListener('click', () => {
        URL.revokeObjectURL(image.url);
        attachments.splice(index, 1); referenceMessage(); showAttachments(); controls(); scheduleDraftSave();
      });
      tile.append(preview, label, remove); return tile;
    }));
  }

  function makeAttachments(files) {
    return files.map((file, index) => ({
      name: file.name || `anh-${attachments.length + index + 1}.${file.type.split('/')[1]}`,
      file,
      url: URL.createObjectURL(file)
    }));
  }

  function clearAttachments() {
    for (const image of attachments) URL.revokeObjectURL(image.url);
    attachments = [];
    referenceMessage(); showAttachments();
  }

  async function addImages(list) {
    if (reading || opening || submitting || active(product)) return;
    const files = [...list]; if (!files.length) return;
    reading = true; controls(); referenceMessage();
    try {
      const total = [...attachments.map(image => image.file), ...files].reduce((sum, file) => sum + file.size, 0);
      if (attachments.length + files.length > 7 || total > 10 * 1024 * 1024 || files.some(file => !file.size || file.size > 5 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type))) throw new Error('Chọn tối đa 7 ảnh PNG, JPG hoặc WebP. Giới hạn 5 MB mỗi ảnh và 10 MB tổng cộng.');
      for (const file of files) {
        let bitmap;
        try { bitmap = await createImageBitmap(file); } catch { throw new Error(`Không đọc được ảnh ${file.name}.`); }
        bitmap.close();
      }
      attachments.push(...makeAttachments(files)); showAttachments(); scheduleDraftSave();
    } catch (error) { referenceMessage(error.message); }
    finally { $('product-images-input').value = ''; reading = false; controls(); }
  }

  for (const button of referenceButtons) button.addEventListener('click', () => $('product-images-input').click());
  $('product-images-input').addEventListener('change', event => addImages(event.target.files));
  $('product-settings').addEventListener('change', event => {
    if (event.target.id === 'product-model') renderModel($('product-duration').value, $('product-resolution').value);
    const config = settings();
    Object.assign(remembered, config);
    localStorage.setItem('studio-tiktok-settings', JSON.stringify(remembered));
    onSettingsChange(config);
  });
  referencePanel.addEventListener('click', event => { if (!event.target.closest('button')) referencePanel.focus(); });
  document.addEventListener('paste', event => {
    if ($('sales-page').hidden || opening || submitting || active(product) || document.querySelector('dialog[open]')) return;
    const files = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith('image/'));
    if (!files.length) return;
    event.preventDefault(); addImages(files);
  });
  for (const name of ['dragenter', 'dragover']) referencePanel.addEventListener(name, event => {
    event.preventDefault();
    if (!reading && !submitting) referencePanel.classList.add('dragging');
  });
  for (const name of ['dragleave', 'drop']) referencePanel.addEventListener(name, event => {
    event.preventDefault(); referencePanel.classList.remove('dragging');
    if (name === 'drop') addImages(event.dataTransfer.files);
  });
  form.addEventListener('input', event => {
    if (event.target.matches('#product-description, #product-price, #product-background, #product-tet, #product-template')) scheduleDraftSave();
  });
  $('product-kol-image').addEventListener('change', event => {
    kolImageId = event.target.value || null;
    scheduleDraftSave();
  });
  form.addEventListener('focusout', () => { if (draftTimer) saveFormDraft(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && draftTimer) saveFormDraft(); });
  form.addEventListener('submit', async event => {
    event.preventDefault(); if (submitting || reading || opening || active(product) || !attachments.length) return;
    submitting = true; controls(); status('Đang kiểm tra cài đặt và lưu bộ sản phẩm…');
    const config = settings(), fields = productFields();
    try {
      await saveFormDraft();
      const requestId = draft?.id ?? localStorage.getItem(requestKey) ?? crypto.randomUUID();
      localStorage.setItem(requestKey, requestId);
      const images = await readProductImages(attachments);
      const { product: next } = await api('/api/products', { method: 'POST', body: JSON.stringify({ requestId, ...fields, images, settings: config }) });
      draft = undefined;
      localStorage.removeItem(requestKey); localStorage.setItem(selectionKey, next.id);
      Object.assign(remembered, config, { templateIndex: fields.templateIndex });
      localStorage.setItem('studio-tiktok-settings', JSON.stringify(remembered));
      fillForm(next); render(next); watch(next.id); await loadHistory();
    } catch (error) { if (error.status) localStorage.removeItem(requestKey); status(error.message, true); }
    finally { submitting = false; controls(); }
  });
  historyList.addEventListener('click', event => {
    const link = event.target.closest('a[data-product-id]');
    if (link?.getAttribute('aria-disabled') === 'true') event.preventDefault();
    else if (link?.hash === location.hash && link.dataset.productId !== product?.id && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      openProduct(link.dataset.productId).catch(error => status(error.message, true));
    }
  });
  function resetProduct() {
    clearTimeout(timer); pollingId = null; product = null; configuringLegacy = false; clearAttachments();
    clearTimeout(draftTimer); draftTimer = undefined; draft = undefined;
    for (const id of ['product-description', 'product-price']) $(id).value = '';
    $('product-background').value = 'default';
    $('product-tet').checked = false;
    kolImageId = undefined;
    renderKolSelection();
    localStorage.removeItem(selectionKey); status(); controls();
  }
  async function newProduct(channelId = $('product-channel').value) {
    if (navigationLocked()) return;
    await loading;
    if (navigationLocked()) return;
    opening = true; controls();
    try {
      if (await saveFormDraft() === false) return;
      const nextTemplate = await nextChannelTemplate(channelId);

      resetProduct();
      selectOption('product-channel', channelId);
      if (nextTemplate !== undefined) selectOption('product-template', String(nextTemplate));
      const channelGroup = historyList.querySelector(`[data-channel-id="${channelId}"]`);
      if (channelGroup) channelGroup.open = true;
      localStorage.removeItem(requestKey);
      window.__expandNav?.('nav-sales');
      const focusForm = () => $('product-description').focus();
      if (location.hash !== '#/ban-hang-tiktok') {
        window.addEventListener('hashchange', focusForm, { once: true });
        location.hash = '#/ban-hang-tiktok';
      } else focusForm();
      closeSidebar();
      onProductChange();
    } finally { opening = false; controls(); }
  }
  async function nextChannelTemplate(channelId) {
    const [{ channels }] = await Promise.all([
      api('/api/sales/channel-templates'),
      guide ? Promise.resolve() : api('/api/sales/guide').then(setGuide)
    ]);
    const templates = guide.templates.map(template => template.index);
    const previousTemplate = channels[channelId]?.templateIndex;
    return templates[templates.indexOf(previousTemplate) + 1] ?? templates[0];
  }
  $('product-new').addEventListener('click', () => newProduct().catch(error => status(error.message, true)));
  $('product-channel').addEventListener('change', async event => {
    const channelId = event.target.value, previousChannel = selectedChannel;
    clearTimeout(draftTimer); draftTimer = undefined;
    opening = true; controls();
    status('Đang chọn mẫu mới nhất của kênh…');
    try {
      await draft?.pending;
      const nextTemplate = await nextChannelTemplate(channelId);
      if (nextTemplate !== undefined) selectOption('product-template', String(nextTemplate));
      selectedChannel = channelId;
      scheduleDraftSave();
      status();
    } catch (error) {
      selectOption('product-channel', previousChannel);
      status(error.message, true);
    } finally { opening = false; controls(); }
  });
  function deleteProductError(text = '') {
    const element = $('delete-product-error');
    element.textContent = text;
    element.className = text ? 'message error' : '';
  }
  $('cancel-delete-product').addEventListener('click', () => deleteDialog.close());
  deleteDialog.addEventListener('cancel', event => { if (deleting) event.preventDefault(); });
  $('confirm-delete-product').addEventListener('click', async () => {
    if (!deleteTarget || deleting || (deleteTarget === product?.id && (formLocked() || savingEdit))) return;
    const id = deleteTarget;
    deleting = $('confirm-delete-product').disabled = $('cancel-delete-product').disabled = true;
    deleteProductError();
    controls();
    try {
      if (draft?.id === id) {
        clearTimeout(draftTimer); draftTimer = undefined;
        await draft.pending;
      }
      await api('/api/products/' + id, { method: 'DELETE' });
      historyVersion++;
      historyList.querySelector(`[data-product-id="${id}"]`)?.closest('.project-entry').remove();
      for (const key of [selectionKey, requestKey]) if (localStorage.getItem(key) === id) localStorage.removeItem(key);
      localStorage.removeItem(paneKey(id));
      const current = product?.id === id;
      if (current) resetProduct();
      if ((current || requestedProductId === id) && location.hash.startsWith('#/ban-hang-tiktok')) {
        location.hash = '#/ban-hang-tiktok';
      }
      if (current) onProductChange();
      deleteDialog.close();
    } catch (error) {
      deleteProductError(error.message);
    } finally {
      deleting = $('confirm-delete-product').disabled = $('cancel-delete-product').disabled = false;
      controls();
    }
  });
  async function stop() {
    if (stopping || !active(product)) return;
    stopping = true; controls();
    const id = product.id;
    const wasQueued = queued(product);
    try {
      const { product: next } = await api(`/api/products/${id}/cancel`, { method: 'POST' });
      if (wasQueued || !active(next)) render(next);
      if (!wasQueued && next.items.length) location.hash = '#/ban-hang-tiktok/anh';
      if (active(next)) watch(id);
      else { clearTimeout(timer); pollingId = null; await loadHistory(); }
    } catch (error) { status(error.message, true); }
    finally { stopping = false; controls(); }
  }
  $('product-cancel').addEventListener('click', stop);
  $('product-rewrite-video-prompts').addEventListener('click', () => action('/video-prompts', {}));
  $('product-resume').addEventListener('click', () => {
    if (!product.settings && !configuringLegacy) {
      configuringLegacy = true;
      location.hash = '#/ban-hang-tiktok/video';
      $('product-settings').open = true;
      $('product-resume').textContent = 'Bắt đầu tạo 3 video';
      status('Chọn cài đặt cho 3 video. Bạn có thể đổi mẫu trong tab Thông tin sản phẩm.'); return;
    }
    const config = settings();
    action('/resume', { settings: config, templateIndex: Number($('product-template').value), accountId: config.accountId });
  });
  function renderKolSelection() {
    const choices = [{ id: '', name: 'Không dùng ảnh KOL' }, ...kolImages];
    const selected = kolImageId === undefined ? kolImages[0]?.id : kolImageId;
    if (selected && !kolImages.some(image => image.id === selected)) choices.push({ id: selected, name: 'Ảnh đã gỡ khỏi thư viện', missing: true });
    renderKolCards($('product-kol-image'), choices, selected ?? '');
  }

  function loadKolPreview(id) {
    if (!kolPreviewUrls.has(id)) {
      const pending = api(kolEndpoint + '/' + id).then(({ image }) => {
        const [header, encoded] = image.dataUrl.split(',');
        const bytes = Uint8Array.from(atob(encoded), value => value.charCodeAt(0));
        return URL.createObjectURL(new Blob([bytes], { type: header.slice(5, header.indexOf(';')) }));
      }).catch(error => {
        if (kolPreviewUrls.get(id) === pending) kolPreviewUrls.delete(id);
        throw error;
      });
      kolPreviewUrls.set(id, pending);
    }
    return kolPreviewUrls.get(id);
  }

  const kolPreviewObserver = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !target.isConnected) continue;
      kolPreviewObserver.unobserve(target);
      loadKolPreview(target.dataset.kolId).then(url => {
        if (target.isConnected) target.src = url;
      }).catch(() => {
        const name = target.closest('.kol-card')?.querySelector('.kol-card-name');
        if (target.isConnected && name) name.title = `${name.textContent} · Không tải được ảnh`;
      });
    }
  });

  function renderKolCards(container, images, selected) {
    for (const photo of container.querySelectorAll('img')) kolPreviewObserver.unobserve(photo);
    if (!images.length) {
      const empty = document.createElement('p');
      empty.className = 'muted small';
      empty.textContent = 'Chưa có ảnh KOL.';
      container.replaceChildren(empty);
      return;
    }
    container.replaceChildren(...images.map(image => {
      const card = document.createElement('label'), input = document.createElement('input');
      const preview = document.createElement('span'), name = document.createElement('span'), mark = document.createElement('span');
      card.className = 'kol-card';
      input.type = 'radio';
      input.className = 'kol-card-input';
      input.name = container.id;
      input.value = image.id;
      input.checked = image.id === selected;
      input.disabled = Boolean(image.missing);
      preview.className = 'kol-card-preview';
      preview.append(icon(image.id ? 'image' : 'user'));
      if (image.id && !image.missing) {
        const photo = document.createElement('img');
        photo.alt = '';
        photo.decoding = 'async';
        photo.dataset.kolId = image.id;
        preview.append(photo);
      }
      name.className = 'kol-card-name';
      name.textContent = name.title = image.name;
      mark.className = 'kol-card-mark';
      mark.append(icon('check'));
      card.append(input, preview, name, mark);
      return card;
    }));
    for (const photo of container.querySelectorAll('img')) kolPreviewObserver.observe(photo);
  }

  function setKolImages(images, preferred = libraryKolImageId) {
    const available = new Set(images.map(image => image.id));
    for (const [id, pending] of kolPreviewUrls) {
      if (available.has(id)) continue;
      kolPreviewUrls.delete(id);
      pending.then(url => URL.revokeObjectURL(url), () => {});
    }
    kolImages = images;
    libraryKolImageId = available.has(preferred) ? preferred : images[0]?.id;
    renderKolSelection();
    renderKolCards($('sales-kol-library'), images, libraryKolImageId);
    updateKolControls();
  }

  async function loadKolImages(preferred) {
    const { images } = await api(kolEndpoint);
    setKolImages(images, preferred);
  }

  function updateKolControls() {
    const hasImage = Boolean(libraryKolImageId);
    $('sales-kol-picker').disabled = updatingKol;
    $('sales-kol-choose').disabled = updatingKol;
    $('sales-kol-remove').hidden = $('sales-kol-use').hidden = !hasImage;
    $('sales-kol-remove').disabled = updatingKol || !hasImage;
    $('sales-kol-use').disabled = updatingKol || formLocked() || !hasImage;
  }

  async function updateKolLibrary(request) {
    if (updatingKol) return;
    updatingKol = true;
    updateKolControls();
    const notice = $('sales-kol-status');
    notice.textContent = 'Đang xử lý…';
    try { notice.textContent = await request(); }
    catch (error) { notice.textContent = error.message; }
    finally { updatingKol = false; updateKolControls(); }
  }

  $('sales-kol-open').addEventListener('click', () => {
    kolDialog.showModal();
    updateKolLibrary(async () => { await loadKolImages(kolImageId ?? libraryKolImageId); return ''; });
  });
  $('sales-kol-library').addEventListener('change', event => {
    libraryKolImageId = event.target.value;
    $('sales-kol-status').textContent = '';
    updateKolControls();
  });
  $('sales-kol-choose').addEventListener('click', () => $('sales-kol-file').click());
  $('sales-kol-file').addEventListener('change', event => {
    const files = [...event.target.files];
    event.target.value = '';
    if (!files.length) return;
    updateKolLibrary(async () => {
      const failures = [];
      let lastImage, count = 0;
      for (const file of files) {
        try {
          if (!file.size || file.size > 5 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('Cần ảnh PNG, JPG hoặc WebP tối đa 5 MB.');
          const { image } = await api(kolEndpoint, { method: 'POST', body: JSON.stringify({ name: file.name, dataUrl: await readFileData(file) }) });
          lastImage = image;
          count++;
        } catch (error) { failures.push(`${file.name}: ${error.message}`); }
      }
      const { images } = await api(kolEndpoint);
      setKolImages(images, lastImage?.id);
      return [count ? `Đã thêm ${count} ảnh.` : '', ...failures].filter(Boolean).join(' ');
    });
  });
  $('sales-kol-use').addEventListener('click', () => {
    const id = libraryKolImageId;
    if (formLocked() || updatingKol || !id) return;
    kolImageId = id;
    renderKolSelection();
    scheduleDraftSave();
    kolDialog.close();
  });
  $('sales-kol-remove').addEventListener('click', () => {
    const id = libraryKolImageId;
    if (!id) return;
    updateKolLibrary(async () => {
      const { images } = await api(kolEndpoint + '/' + id, { method: 'DELETE' });
      if (kolImageId === id && (!product || product.status === 'draft')) kolImageId = null;
      setKolImages(images);
      scheduleDraftSave();
      return 'Đã gỡ ảnh khỏi thư viện.';
    });
  });

  $('sales-guide-open').addEventListener('click', () => $('sales-guide-dialog').showModal());
  $('sales-guide-form').addEventListener('submit', async event => {
    event.preventDefault(); const button = $('sales-guide-save'); button.disabled = true;
    try {
      const saved = await api('/api/sales/guide', { method: 'PUT', body: JSON.stringify({ instructions: $('sales-instructions').value, master: $('sales-master').value, templateFile: $('sales-template-file').value }) });
      setGuide(saved); $('sales-guide-status').textContent = 'Đã lưu hướng dẫn cho các bộ mới.';
    } catch (error) { $('sales-guide-status').textContent = error.message; }
    finally { button.disabled = false; }
  });
  return {
    get product() { return product; },
    get busy() { return submitting || active(product); },
    rememberedPane(id) {
      try {
        const selectedId = id ?? product?.id ?? localStorage.getItem(selectionKey);
        return selectedId ? localStorage.getItem(paneKey(selectedId)) : null;
      } catch { return null; }
    },
    rememberPane(id, pane) {
      try { localStorage.setItem(paneKey(id), pane); } catch { }
    },
    settings,
    editImage(index) {
      const item = product?.items[index];
      if (!product?.settings || !item?.filename || formLocked() || editDialog.open) return;
      editIndex = index;
      $('sales-image-edit-title').textContent = `Chỉnh sửa ảnh ${index + 1}`;
      $('sales-image-edit-request').value = item.revision?.request ?? '';
      $('sales-image-edit-remove').hidden = !item.revision || !!item.revision.rewritten;
      editError();
      editDialog.showModal();
    },
    retry(group, index, prompt) {
      return action(`/${group}/${index}`, { prompt, accountId: settings().accountId });
    },
    rewriteVideoPrompt(index) {
      return action(`/video-prompts/${index + 1}`, {});
    },
    uploadVideo(index, file) {
      return action(`/video-upload/${index}`, file);
    },
    async refreshAfterVideo(projectId) {
      const previous = product;
      if (!previous?.error || previous.flowProjectId !== projectId || submitting || active(previous)) return;
      const result = await api('/api/products/' + previous.id).catch(() => null);
      if (result && product === previous && !submitting && result.product.error !== previous.error) render(result.product);
    },
    loadHistory,
    updateHistorySelection,
    setProjectActivity(value) {
      const previous = projectActivity;
      projectActivity = value;
      updateHistoryActions();
      if (previous && (previous.galleryRevision !== value.galleryRevision ||
          Object.keys(previous.products).some(id => !value.products[id]))) loadHistory().catch(() => {});
    },
    route(id, entering) {
      requestedProductId = id;
      if (loading) return loading;
      if (!entering && product && (!id || id === product.id)) return;
      loading = load().finally(() => { loading = null; });
      return loading;
    }
  };

  async function load() {
    const results = await Promise.allSettled([
      loadFlow(),
      guide ? Promise.resolve() : api('/api/sales/guide').then(setGuide),
      loadHistory(),
      loadKolImages()
    ]);
    const history = results[2];
    if (history.status === 'fulfilled') {
      let requested;
      do {
        if (navigationLocked()) break;
        requested = requestedProductId;
        const pendingId = localStorage.getItem(requestKey);
        const selectedId = requested ?? (!product ? localStorage.getItem(selectionKey) : null);
        const existing = history.value.find(item => item.id === selectedId) ?? (!requested && history.value.find(item => item.id === pendingId));
        if (existing && existing.id !== product?.id) await openProduct(existing.id).catch(error => status(error.message, true));
        else if (!existing && requested) status('Không tìm thấy bộ sản phẩm này.', true);
      } while (requested !== requestedProductId);
    }
    const failed = results.find(result => result.status === 'rejected');
    if (failed) status(failed.reason.message, true);
    controls();
  }
}

