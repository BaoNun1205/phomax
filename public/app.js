import { updateProjectAction, validatePrompts } from './compose.js';
import { initTikTokSales } from './tiktok-sales.js';
import { initFlowAccounts } from './flow.js';

const $ = id => document.getElementById(id);
const capability = document.querySelector('meta[name="studio-session"]').content;
let session = { connected: false }, busy = false, jobId = null, selected = null;
const imageCache = new Map();
const references = [];
let referenceMode = 'shared', addingReferences = false, previewFilename = null, deletingImages = false, pendingDeletes = [];
const markedImages = new Set();
let projects = [], projectId = null, watchedJob = null, startingImageProject = null, galleryVersion = 0, creatingProject = false, deletingProject = false, pendingProjectDelete = null;
const drafts = new Map();
let sales = null, flowAccounts = null, salesWorking = false, lastView = 'images';
let imageProjectActivity = {};
let codexSession = null, codexBusy = false, scriptBackend = null;
let imageBackend = null, imageBackendBusy = false;
const accountTabs = ['flow', 'gpt', 'codex'];
const salesTabs = { product: 'thong-tin', images: 'anh', videos: 'video' };
const salesRoute = /^#\/ban-hang-tiktok(?:\/([0-9a-f-]{36}))?(?:\/([^/]+))?\/?$/;
const salesImagePrompts = new Map();
let salesPane = '', salesWorkspaceKey = '', salesWorkspaceUpdate = Promise.resolve(), routeVersion = 0;

async function api(route, options = {}) {
  const response = await fetch(route, {
    ...options, headers: { 'X-Studio-Session': capability, ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers },
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error ?? `HTTP ${response.status}`); error.status = response.status; throw error;
  }
  return result;
}
function message(id, text, error = false) {
  $(id).className = text ? `message${error ? ' error' : ''}` : '';
  $(id).textContent = text;
}
function updateImageProjectAction(button) {
  const id = button.dataset.deleteProjectId;
  const local = startingImageProject === id || (busy && watchedJob?.projectId === id && watchedJob.status === 'running');
  updateProjectAction(button, imageProjectActivity[id] ?? (local ? 'generating' : null), deletingProject);
}

function updateImageProjectActions() {
  for (const button of document.querySelectorAll('[data-delete-project-id]')) updateImageProjectAction(button);
}

function renderSession() {
  const locked = busy || salesWorking;
  const usable = session.connected && !session.expired;
  const status = session.expired ? 'Hết hạn' : session.verifiedAt ? 'Đã đăng nhập' : session.connected ? 'Chưa xác minh' : 'Chưa đăng nhập';
  $('badge').textContent = status;
  $('badge').classList.toggle('connected', usable && !!session.verifiedAt);
  $('badge').classList.toggle('expired', !!session.expired);
  $('header-status').textContent = status;
  $('header-status').parentElement.classList.toggle('connected', usable && !!session.verifiedAt);
  $('account-count').textContent = `${session.connected ? 1 : 0} tài khoản`;
  $('tab-gpt-badge').textContent = session.connected ? '1' : '0';
  $('account-empty').hidden = !!session.connected;
  $('account-row').hidden = !session.connected;
  $('account-name').textContent = session.name || 'Tài khoản GPT';
  $('account').textContent = session.email || 'Phiên ChatGPT đã lưu trên máy';
  $('account-plan').hidden = !session.plan;
  $('account-plan').textContent = session.plan || '';
  $('account-checked').textContent = session.verifiedAt ? `Kiểm tra lúc ${new Date(session.verifiedAt).toLocaleString('vi-VN')}` : 'Chưa kiểm tra trạng thái với ChatGPT.';
  $('add-session').hidden = session.connected;
  if ($('footer-account')) $('footer-account').textContent = usable ? 'Quản lý tài khoản GPT' : 'Đăng nhập GPT';
  for (const id of ['add-session', 'edit-session', 'save-session', 'confirm-remove']) $(id).disabled = locked;
  for (const id of ['check-session', 'refresh-account']) $(id).disabled = locked || !usable;
  $('logout').disabled = locked || !session.connected;
  $('account-image-model').value = session.imageModel ?? 'gpt-image-2';
  $('account-image-model').disabled = locked || !session.connected || !session.imageModel;
  $('ratio').disabled = busy;
  $('cancel').hidden = !jobId || watchedJob?.projectId !== projectId;
  $('cancel').disabled = false;
  $('job-progress').hidden = $('cancel').hidden;
  updateImageProjectActions();
  renderCodexAccount();
  renderImageBackend();
  renderComposer();
}

function filledPromptFields() { return [...$('prompt-list').querySelectorAll('.prompt-input')].filter(input => input.value.trim()); }
function prompts() { return validatePrompts(filledPromptFields().map(input => input.value)); }
function isSalesImageProject() {
  return salesPane === 'images' && sales?.product?.projectId === projectId;
}
function renderComposer() {
  let count = 0, problem = '';
  const salesImages = isSalesImageProject();
  const flowImages = salesImages && sales.product.settings && imageBackend?.provider === 'flow';
  const usable = session.connected && !session.expired;
  $('generation-account').options[0].textContent = flowImages ? 'Tài khoản Google Flow số 1'
    : session.connected ? session.name || session.email || 'Tài khoản GPT' : 'Chưa có tài khoản GPT';
  $('account-needed').hidden = flowImages || usable;
  const ratio = $('ratio');
  for (const option of ratio.options) {
    option.hidden = option.disabled = flowImages && imageBackend.flowAspects.length
      ? !imageBackend.flowAspects.includes(option.value) : option.hasAttribute('data-flow-only');
  }
  if (ratio.selectedOptions[0]?.disabled) ratio.value = flowImages ? sales.product.settings.aspect : 'auto';
  const cards = [...$('prompt-list').children];
  try { count = prompts().length; } catch (error) { if (cards.some(card => card.querySelector('textarea').value.trim())) problem = error.message; }
  $('prompt-count').textContent = `${count} prompt hợp lệ`;
  $('prompt-validation').textContent = problem;
  cards.forEach((card, index) => {
    const input = card.querySelector('textarea'), label = card.querySelector('label');
    input.id = index === 0 ? 'prompt' : 'prompt-' + (index + 1); input.disabled = busy;
    label.htmlFor = input.id;
    label.textContent = salesImages && input.dataset.salesImageIndex !== undefined
      ? `Cảnh ${Number(input.dataset.salesImageIndex) + 1}` : `Prompt ${index + 1}`;
    card.querySelector('.prompt-length').textContent = `${input.value.length.toLocaleString('vi-VN')} / 100.000`;
    card.querySelector('.remove-prompt').disabled = busy || cards.length === 1;
    const retry = card.querySelector('.retry-prompt');
    if (retry) {
      const scene = salesImages ? sales.product.items[Number(input.dataset.salesImageIndex)] : undefined;
      retry.hidden = !scene;
      retry.disabled = !scene?.prompt || busy || salesWorking || sales?.busy || !!scene.revision || (!flowImages && !usable);
    }
  });
  $('add-prompt').disabled = busy || cards.length >= 50;
  const mismatch = !salesImages && referenceMode === 'one-to-one' && references.length !== count;
  $('reference-pairing-options').hidden = salesImages;
  $('pairing-hint').textContent = salesImages ? 'Mỗi cảnh dùng các ảnh sản phẩm ghi ở dòng “Ảnh tham chiếu bắt buộc” trong mục B.'
    : referenceMode === 'shared' ? 'Mỗi prompt sử dụng toàn bộ ảnh tham chiếu đã chọn.'
      : `Ảnh số 1 ghép prompt số 1, theo thứ tự. ${references.length} ảnh / ${count} prompt${mismatch ? ' — cần số lượng bằng nhau.' : '.'}`;
  $('pairing-hint').classList.toggle('input-error', mismatch);
  $('generate').disabled = busy || salesWorking || addingReferences || !projectId || (!flowImages && !usable) || !count || !!problem || mismatch;
  $('generate-label').textContent = jobId && watchedJob?.projectId === projectId ? 'Đang tạo ảnh…' : `Tạo ${count || 0} prompt`;
  for (const id of ['pair-shared', 'pair-one-to-one', 'choose-references', 'choose-first-reference', 'reference-files']) $(id).disabled = busy || addingReferences;
  for (const button of $('reference-list').querySelectorAll('button')) button.disabled = busy || addingReferences;
}
function addPrompt(value = '', focus = true, salesIndex) {
  const card = document.createElement('section'), header = document.createElement('div'), label = document.createElement('label'), length = document.createElement('span'), remove = document.createElement('button'), input = document.createElement('textarea');
  card.className = 'prompt-card'; header.className = 'section-line'; length.className = 'prompt-length muted';
  input.className = 'prompt-input'; input.maxLength = 100_000; input.rows = 6; input.value = value;
  if (salesIndex !== undefined) input.dataset.salesImageIndex = salesIndex;
  input.placeholder = 'Nhập mô tả đầy đủ cho một ảnh. Bạn có thể xuống dòng và viết nhiều đoạn trong ô này…';
  input.addEventListener('input', renderComposer);
  remove.type = 'button'; remove.className = 'icon-button remove-prompt'; remove.title = 'Bỏ ô prompt này'; remove.setAttribute('aria-label', 'Bỏ ô prompt này'); remove.append(icon('close'));
  remove.addEventListener('click', () => { card.remove(); renderComposer(); });
  header.append(label, length);
  if (salesIndex !== undefined) {
    const retry = document.createElement('button');
    const index = Number(salesIndex);
    retry.type = 'button';
    retry.className = 'icon-button retry-prompt';
    retry.title = `Tạo lại cảnh ${index + 1} bằng prompt đã lưu`;
    retry.setAttribute('aria-label', retry.title);
    retry.append(icon('refresh'));
    retry.addEventListener('click', () => sales.retry('images', index));
    header.append(retry);
  }
  header.append(remove); card.append(header, input); $('prompt-list').append(card);
  renderComposer(); if (focus) input.focus();
}
$('add-prompt').addEventListener('click', () => addPrompt());
addPrompt('', false);
for (const mode of ['shared', 'one-to-one']) $('pair-' + mode).addEventListener('click', () => {
  referenceMode = mode;
  for (const value of ['shared', 'one-to-one']) $('pair-' + value).setAttribute('aria-pressed', String(mode === value));
  renderComposer();
});
$('preview-prompts').addEventListener('click', () => {
  try {
    const salesImages = isSalesImageProject();
    const rows = prompts().map((prompt, index) => {
      const row = document.createElement('li');
      row.textContent = salesImages ? prompt : `${prompt}\n${referenceMode === 'one-to-one' ? (references[index]?.file.name || 'Chưa có ảnh ghép') : `${references.length} ảnh tham chiếu dùng chung`}`;
      return row;
    });
    $('prompts-preview').replaceChildren(...rows); $('prompts-dialog').showModal();
  } catch (error) { message('job-status', error.message, true); }
});
function renderReferences() {
  const filled = references.length > 0;
  const salesImages = isSalesImageProject();
  $('reference-drop').classList.toggle('has-images', filled);
  $('reference-drop').classList.toggle('single-image', references.length === 1);
  $('reference-empty').hidden = filled || salesImages;
  $('choose-references').hidden = !filled || salesImages;
  $('reference-paste-hint').hidden = !filled || salesImages;
  $('reference-count').hidden = !filled;
  $('reference-count').textContent = `${references.length} ảnh`;
  const cards = references.map((reference, index) => {
    const card = document.createElement('div'), image = document.createElement('img'), caption = document.createElement('span');
    card.className = 'reference-card'; image.src = reference.url; image.alt = reference.file.name;
    caption.textContent = salesImages || references.length > 1 ? `${index + 1}. ${reference.file.name}` : reference.file.name; caption.title = reference.file.name;
    card.append(image, caption);
    if (!salesImages) {
      const remove = document.createElement('button');
      remove.type = 'button'; remove.className = 'icon-button'; remove.setAttribute('aria-label', 'Bỏ ảnh ' + (index + 1)); remove.append(icon('close'));
      remove.addEventListener('click', () => { URL.revokeObjectURL(reference.url); references.splice(index, 1); renderReferences(); });
      card.append(remove);
    }
    return card;
  });
  $('reference-list').replaceChildren(...cards); renderComposer();
}
async function addReferences(files) {
  if (busy || addingReferences || isSalesImageProject() || !files.length) return;
  const targetProject = projectId;
  addingReferences = true; renderComposer(); message('reference-message', '');
  try {
    const incoming = [...files];
    if (references.length + incoming.length > 8) throw new Error('Chọn tối đa 8 ảnh tham chiếu.');
    if ([...references.map(reference => reference.file), ...incoming].reduce((size, file) => size + file.size, 0) > 20 * 1024 * 1024) throw new Error('Tổng ảnh tham chiếu tối đa 20 MB.');
    for (const file of incoming) {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || !file.size || file.size > 10 * 1024 * 1024) throw new Error('Chọn PNG, JPEG hoặc WebP hợp lệ, tối đa 10 MB mỗi ảnh.');
      let bitmap;
      try { bitmap = await createImageBitmap(file); } catch { throw new Error(`Không đọc được ảnh: ${file.name}`); }
      bitmap.close();
    }
    if (targetProject !== projectId) return;
    references.push(...incoming.map(file => ({ file, url: URL.createObjectURL(file) })));
    renderReferences();
  } catch (error) { message('reference-message', error.message, true); }
  finally { addingReferences = false; $('reference-files').value = ''; renderComposer(); }
}
for (const id of ['choose-references', 'choose-first-reference']) $(id).addEventListener('click', () => $('reference-files').click());
$('reference-files').addEventListener('change', event => addReferences(event.target.files));
$('reference-drop').addEventListener('click', event => { if (!event.target.closest('button')) $('reference-drop').focus(); });
document.addEventListener('paste', event => {
  if ($('images-page').hidden || isSalesImageProject() || document.querySelector('dialog[open]') || !event.clipboardData?.files.length) return;
  event.preventDefault(); addReferences(event.clipboardData.files);
});
for (const name of ['dragenter', 'dragover']) $('reference-drop').addEventListener(name, event => {
  event.preventDefault(); if (!busy && !isSalesImageProject()) $('reference-drop').classList.add('dragging');
});
for (const name of ['dragleave', 'drop']) $('reference-drop').addEventListener(name, event => {
  event.preventDefault(); $('reference-drop').classList.remove('dragging');
  if (name === 'drop') addReferences(event.dataTransfer.files);
});
function readReference(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Không đọc được ảnh tham chiếu. Hãy chọn lại ảnh.'));
    reader.readAsDataURL(file);
  });
}
function saveDraft() {
  if (!projectId) return;
  const inputs = [...$('prompt-list').querySelectorAll('.prompt-input')];
  drafts.set(projectId, { prompts: inputs.map(input => input.value), salesIndices: inputs.map(input => input.dataset.salesImageIndex), references: [...references], ratio: $('ratio').value, referenceMode });
}
function restoreDraft() {
  const draft = drafts.get(projectId);
  $('prompt-list').replaceChildren();
  references.splice(0, references.length, ...(draft?.references ?? []));
  referenceMode = draft?.referenceMode ?? 'shared'; $('ratio').value = draft?.ratio ?? 'auto';
  (draft?.prompts ?? ['']).forEach((value, index) => addPrompt(value, false, draft?.salesIndices?.[index]));
  for (const mode of ['shared', 'one-to-one']) $('pair-' + mode).setAttribute('aria-pressed', String(referenceMode === mode));
  renderReferences();
}
function renderProjects() {
  $('project-list').replaceChildren(...projects.map(project => {
    const row = document.createElement('div'); row.className = 'project-entry';
    const link = document.createElement('a');
    link.className = 'subnav-item project-link'; link.href = '#/gpt-images/' + project.id;
    link.dataset.projectId = project.id; link.textContent = project.name; link.title = project.name;
    const active = project.id === projectId && document.body.dataset.page === 'images';
    link.classList.toggle('active', active); if (active) link.setAttribute('aria-current', 'page');
    const remove = document.createElement('button');
    remove.type = 'button'; remove.className = 'icon-button delete-project-button'; remove.dataset.deleteProjectId = project.id;
    if (project.id !== 'default') {
      remove.dataset.deleteLabel = 'Xóa dự án ' + project.name;
      remove.addEventListener('click', () => askDeleteProject(project));
    }
    updateImageProjectAction(remove);
    row.append(link, remove);
    return row;
  }));
}
async function askDeleteProject(project) {
  pendingProjectDelete = project;
  $('delete-project-description').textContent = `Đang đọc số ảnh trong dự án “${project.name}”…`;
  $('confirm-delete-project').disabled = true; message('delete-project-error', '');
  $('delete-project-dialog').showModal();
  try {
    const { images } = await api('/api/images?projectId=' + encodeURIComponent(project.id));
    if (pendingProjectDelete?.id !== project.id || !$('delete-project-dialog').open) return;
    $('delete-project-description').textContent = `Xóa dự án “${project.name}” và toàn bộ ${images.length} ảnh trên máy? Thao tác không thể hoàn tác trong ứng dụng và không xóa ảnh trên ChatGPT.`;
    $('confirm-delete-project').disabled = false;
  } catch (error) { message('delete-project-error', error.message, true); }
}
$('delete-project-dialog').addEventListener('cancel', event => { if (deletingProject) event.preventDefault(); });
$('confirm-delete-project').addEventListener('click', async () => {
  const id = pendingProjectDelete.id;
  deletingProject = true; $('confirm-delete-project').disabled = true; $('cancel-delete-project').disabled = true; renderSession();
  try {
    await api('/api/projects/' + encodeURIComponent(id), { method: 'DELETE' });
    for (const reference of new Set([...(drafts.get(id)?.references ?? []), ...(projectId === id ? references : [])])) URL.revokeObjectURL(reference.url);
    drafts.delete(id);
    for (const [key, { url }] of imageCache) if (key.startsWith(id + '/')) { URL.revokeObjectURL(url); imageCache.delete(key); }
    projects = projects.filter(project => project.id !== id); renderProjects();
    if (watchedJob?.projectId === id) watchedJob = null;
    $('delete-project-dialog').close(); pendingProjectDelete = null;
    if (projectId === id) location.hash = '#/gpt-images/default';
  } catch (error) { message('delete-project-error', error.message, true); }
  finally { deletingProject = false; $('cancel-delete-project').disabled = false; renderSession(); }
});
async function loadProjects() { ({ projects } = await api('/api/projects')); renderProjects(); }
async function loadProductReferenceFiles(id) {
  const { images } = await api(`/api/products/${id}/references`);
  return images.map(image => {
    const [header, data] = image.dataUrl.split(','), bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
    return new File([bytes], image.name, { type: /^data:([^;]+)/.exec(header)[1] });
  });
}
async function prepareProductImages(product) {
  const files = (await loadProductReferenceFiles(product.id)).map(file => ({ file, url: URL.createObjectURL(file) }));
  const previous = drafts.get(product.projectId);
  for (const reference of previous?.references ?? []) URL.revokeObjectURL(reference.url);
  drafts.set(product.projectId, { prompts: product.items.map(item => item.prompt), salesIndices: product.items.map(item => item.index - 1), references: files, ratio: product.settings?.aspect ?? '9:16', referenceMode: 'shared' });
  if (projectId === product.projectId) restoreDraft();
}
function showImageProject(project, remember = true) {
  $('workspace-label').textContent = project.name;
  if (projectId === project.id) return;
  saveDraft(); projectId = project.id; galleryVersion++;
  for (const { url } of imageCache.values()) URL.revokeObjectURL(url);
  imageCache.clear();
  selected = null; markedImages.clear(); previewFilename = null; $('preview-dialog').close();
  $('gallery').replaceChildren(); $('gallery-count').textContent = '…'; $('empty-gallery').hidden = true;
  $('download-selected').removeAttribute('href'); $('download-selected').classList.add('disabled'); $('download-selected').setAttribute('aria-disabled', 'true');
  $('queue-panel').hidden = true;
  for (const id of ['job-status', 'gallery-message', 'reference-message']) message(id, '');
  restoreDraft(); updateSelection();
  if (remember) try { localStorage.setItem('phoma-project', projectId); } catch { }
}

function salesTabHash(pane, id) {
  return `#/ban-hang-tiktok${id ? '/' + id : ''}/${salesTabs[pane]}`;
}

function rememberedSalesPane(id) {
  const pane = sales?.rememberedPane(id);
  return Object.hasOwn(salesTabs, pane) ? pane : 'product';
}

function renderSalesTabs(id) {
  for (const name of Object.keys(salesTabs)) {
    const tab = $('sales-tab-' + name);
    tab.href = salesTabHash(name, id);
    if (name === salesPane) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
}

function updateSalesWorkspace() {
  salesWorkspaceUpdate = salesWorkspaceUpdate.then(syncSalesWorkspace).catch(error => {
    if (salesPane) message('product-status', error.message, true);
  });
  return salesWorkspaceUpdate;
}

async function syncSalesWorkspace() {
  const hash = location.hash, pane = salesPane, product = sales?.product;
  const requested = salesRoute.exec(hash)?.[1];
  if (!pane || pane === 'product' || (requested && requested !== product?.id)) return;
  const id = pane === 'images' ? product?.projectId : product?.flowProjectId;
  const workspace = $(pane === 'images' ? 'images-page' : 'flow-page');
  const empty = $('sales-workspace-empty');
  const isCurrent = () => location.hash === hash && salesPane === pane && sales?.product?.id === product?.id;
  if ((['queuedPreparation', 'writing', 'queuedImages'].includes(product?.status) && (pane === 'videos' || !product.items.length)) ||
      (['queuedVideoPrompts', 'writingVideos'].includes(product?.status) && pane === 'videos' && !id)) {
    workspace.hidden = true;
    empty.hidden = false;
    empty.textContent = product.stage;
    return;
  }
  if (!id) {
    workspace.hidden = true;
    empty.hidden = false;
    empty.textContent = product ? 'Tab này sẽ mở khi quy trình chuẩn bị xong prompt và ảnh tham chiếu.' : 'Tạo hoặc chọn một bộ sản phẩm để mở dự án của bộ đó.';
    return;
  }
  const items = pane === 'images' ? product.items : product.videos;
  const key = JSON.stringify([pane, id, sales.busy, product.status, product.status === 'queuedVideos' && product.stage, items.map(item => [item.prompt, item.status, item.filename, item.media?.id, item.error, item.warning, item.revision?.request]), pane === 'videos' && product.items.map(item => [item.filename, item.revision?.request])]);
  if (key === salesWorkspaceKey && !workspace.hidden) return;
  if (pane === 'images') {
    const promptsKey = JSON.stringify(items.map(item => item.prompt));
    if (items.length && salesImagePrompts.get(id) !== promptsKey) {
      await prepareProductImages(product);
      salesImagePrompts.set(id, promptsKey);
    }
    if (!isCurrent()) return;
    showImageProject({ id, name: product.name }, false);
    const kolHint = $('sales-kol-project-image');
    kolHint.hidden = !product.kolReference;
    kolHint.textContent = product.kolReference ? `Chỉ ảnh số 1 dùng ảnh KOL · ${product.kolReference.name}` : '';
    renderSession();
    if (items.length) renderJob(product, (index, prompt) => sales.retry('images', index, prompt));
    await loadGallery();
  } else {
    await flowAccounts?.showSales(product, {
      isCurrent,
      busy: sales.busy,
      sharedSettings: sales.settings,
      loadImage: async filename => {
        const response = await fetch(imageRoute(filename, product.projectId), { headers: { 'X-Studio-Session': capability } });
        if (response.status === 404) return null;
        if (!response.ok) throw new Error('Không đọc được ảnh đã tạo cho video.');
        const blob = await response.blob();
        return new File([blob], filename, { type: blob.type });
      },
      retry: (index, prompt) => sales.retry('videos', index, prompt),
      rewritePrompt: index => sales.rewriteVideoPrompt(index),
      uploadVideo: (index, file) => sales.uploadVideo(index, file)
    });
  }
  if (!isCurrent()) return;
  empty.hidden = true;
  workspace.hidden = false;
  salesWorkspaceKey = key;
}
$('create-project').addEventListener('click', event => {
  event?.preventDefault?.();
  event?.stopPropagation?.();
  $('project-name').value = ''; message('project-error', ''); $('project-dialog').showModal();
});
$('project-dialog').addEventListener('cancel', event => { if (creatingProject) event.preventDefault(); });
$('project-form').addEventListener('submit', async event => {
  event.preventDefault(); creatingProject = true;
  $('save-project').disabled = true; $('cancel-create-project').disabled = true;
  try {
    const { project } = await api('/api/projects', { method: 'POST', body: JSON.stringify({ name: $('project-name').value }) });
    await loadProjects(); $('project-dialog').close(); location.hash = '#/gpt-images/' + project.id;
    window.__expandNav?.('nav-gpt-images');
  } catch (error) { message('project-error', error.message, true); }
  finally { creatingProject = false; $('save-project').disabled = false; $('cancel-create-project').disabled = false; }
});
function closeSidebar() {
  $('sidebar').classList.remove('mobile-open');
  $('sidebar-backdrop').hidden = true;
  $('toggle-sidebar').setAttribute('aria-expanded', String(innerWidth > 768 && !document.body.classList.contains('sidebar-collapsed')));
}
function switchAccountTab(tabName) {
  if (!accountTabs.includes(tabName)) tabName = 'gpt';
  for (const name of accountTabs) {
    const selected = name === tabName;
    const tab = $('account-tab-' + name);
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    $('account-panel-' + name).hidden = !selected;
  }
  try { localStorage.setItem('phoma-account-tab', tabName); } catch { }
  return tabName;
}
for (const [index, name] of accountTabs.entries()) {
  const tab = $('account-tab-' + name);
  tab.addEventListener('click', () => { location.hash = '#/account/' + name; });
  tab.addEventListener('keydown', event => {
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: accountTabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = $('account-tab-' + accountTabs.at(next % accountTabs.length));
    target.focus();
    target.click();
  });
}

function renderCodexAccount() {
  const locked = busy || salesWorking || codexBusy;
  $('codex-connect').disabled = locked || !codexSession;
  $('codex-connect').classList.toggle('primary', !!codexSession && !codexSession.connected);
  $('codex-connect').classList.toggle('secondary', !codexSession || codexSession.connected);
  $('codex-connect-label').textContent = codexSession?.connected ? 'Cập nhật phiên' : 'Kết nối Codex';
  $('codex-connect').querySelector('use').setAttribute('href', codexSession?.connected ? '#i-edit' : '#i-plus');
  $('codex-save').disabled = locked;
  $('codex-remove').disabled = locked || !codexSession?.connected;
  $('codex-account-state').textContent = codexSession?.expired ? 'Hết hạn'
    : codexSession?.connected ? 'Đã kết nối' : codexSession ? 'Chưa kết nối' : 'Chưa kiểm tra';
  $('codex-account-state').classList.toggle('connected', !!codexSession?.connected && !codexSession.expired);
  $('codex-account-state').classList.toggle('expired', !!codexSession?.expired);

  $('script-backend-mode').disabled = locked || !scriptBackend;
  $('script-agy-model').disabled = locked || !scriptBackend;
  const codexModel = $('script-codex-model');
  codexModel.disabled = locked || !scriptBackend?.codexModels;
  $('script-connections-check').disabled = locked;

  if (scriptBackend && !codexBusy) {
    $('script-backend-mode').value = scriptBackend.mode;
    $('script-agy-model').value = scriptBackend.agyModel;
    $('script-agy-field').hidden = scriptBackend.mode === 'codex';
    $('script-codex-field').hidden = scriptBackend.mode !== 'codex';
    if (!codexModel.options.length && scriptBackend.codexModels) {
      for (const [id, name] of Object.entries(scriptBackend.codexModels)) codexModel.add(new Option(name, id));
    }
    codexModel.value = scriptBackend.codexModel ?? '';
    $('script-mode-hint').hidden = scriptBackend.mode !== 'auto';
  }
  const agy = scriptBackend?.agy;
  $('agy-cli-badge').textContent = !agy ? 'Chưa kiểm tra' : agy.ready ? 'Sẵn sàng' : 'Chưa tìm thấy';
  $('agy-cli-badge').classList.toggle('connected', !!agy?.ready);
  $('agy-cli-description').textContent = agy && !agy.ready ? 'Cài đặt Antigravity CLI để sử dụng dịch vụ này.'
    : 'Dùng tài khoản Antigravity đang đăng nhập trên máy.';
  $('agy-cli-path').textContent = agy?.executable || '';
  $('agy-cli-path').hidden = !agy?.executable;
  $('agy-cli-version').textContent = agy?.version ? `v${agy.version}` : '';
  $('agy-cli-version').hidden = !agy?.version;
}

async function refreshCodexAccount(report = false) {
  if (codexBusy) return;
  codexBusy = true; renderCodexAccount();
  message('script-connections-message', report || !scriptBackend ? 'Đang kiểm tra trạng thái…' : '');
  try {
    const next = await api('/api/script-backend');
    scriptBackend = next;
    codexSession = next.codex;
    message('script-connections-message', report ? 'Đã kiểm tra trạng thái.' : '');
  } catch (error) { message('script-connections-message', error.message, true); }
  finally { codexBusy = false; renderCodexAccount(); }
}

async function updateScriptBackend(patch) {
  codexBusy = true; renderCodexAccount();
  message('script-backend-message', 'Đang lưu cấu hình…');
  try {
    const next = await api('/api/script-backend', { method: 'PUT', body: JSON.stringify(patch) });
    scriptBackend = next;
    codexSession = next.codex;
    message('script-connections-message', '');
    message('script-backend-message', 'Đã lưu cấu hình.');
  } catch (error) { message('script-backend-message', error.message, true); }
  finally { codexBusy = false; renderCodexAccount(); }
}

$('script-backend-mode')?.addEventListener('change', event => updateScriptBackend({ mode: event.target.value }));
$('script-agy-model')?.addEventListener('change', event => updateScriptBackend({ agyModel: event.target.value }));
$('script-codex-model').addEventListener('change', event => updateScriptBackend({ codexModel: event.target.value }));
$('script-connections-check').addEventListener('click', () => refreshCodexAccount(true));

function renderImageBackend() {
  const locked = busy || salesWorking || imageBackendBusy;
  const provider = $('image-backend-provider');
  provider.disabled = locked || !imageBackend;
  $('image-gpt-model').disabled = locked || !session.connected || !session.imageModel;
  $('image-flow-model').disabled = locked || !imageBackend?.flowModels.length;
  const flow = imageBackend?.provider === 'flow';
  $('image-gpt-field').hidden = flow;
  $('image-flow-field').hidden = !flow;
  if (!imageBackendBusy) {
    provider.value = imageBackend?.provider ?? 'gpt';
    $('image-gpt-model').value = session.imageModel ?? 'gpt-image-2';
    $('image-flow-model').value = imageBackend?.flowModel ?? '';
  }
}

async function refreshImageBackend() {
  if (imageBackendBusy) return;
  imageBackendBusy = true;
  renderImageBackend();
  try {
    imageBackend = await api('/api/sales/image-backend');
    $('image-flow-model').replaceChildren(...imageBackend.flowModels.map(model => new Option(model.label, model.id)));
    $('image-backend-provider').options[1].disabled = !imageBackend.flowModels.length;
    if (!imageBackend.flowModels.length) message('image-backend-message', 'Chưa tải được danh sách mô hình Google Flow.', true);
  } catch (error) { message('image-backend-message', error.message, true); }
  finally { imageBackendBusy = false; renderSession(); }
}

async function updateImageBackend(patch) {
  imageBackendBusy = true;
  renderImageBackend();
  message('image-backend-message', 'Đang lưu cấu hình…');
  try {
    const next = await api('/api/sales/image-backend', { method: 'PUT', body: JSON.stringify(patch) });
    imageBackend = { ...imageBackend, ...next };
    message('image-backend-message', 'Đã lưu cấu hình.');
  } catch (error) { message('image-backend-message', error.message, true); }
  finally { imageBackendBusy = false; renderSession(); }
}

$('image-backend-provider').addEventListener('change', event => updateImageBackend({ provider: event.target.value }));
$('image-flow-model').addEventListener('change', event => updateImageBackend({ flowModel: event.target.value }));

$('codex-connect').addEventListener('click', () => {
  $('codex-title').textContent = codexSession?.connected ? 'Cập nhật phiên Codex' : 'Kết nối Codex';
  $('codex-dialog').showModal();
});
$('codex-close').addEventListener('click', () => $('codex-dialog').close());
$('codex-dialog').addEventListener('close', () => {
  $('codex-json').value = '';
  $('codex-file').value = '';
  message('codex-status', '');
});
$('codex-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    if (file.size > 100000) throw new Error('Tệp phiên tối đa 100 KB.');
    $('codex-json').value = await file.text();
    message('codex-status', '');
  } catch (error) { message('codex-status', error.message, true); }
});
async function changeCodexSession(method, body) {
  codexBusy = true; renderCodexAccount();
  try {
    codexSession = await api('/api/codex-session', { method, body });
    message('script-connections-message', method === 'DELETE' ? 'Đã xóa phiên Codex.' : 'Đã lưu phiên Codex.');
    $('codex-dialog').close();
  } catch (error) { message('codex-status', error.message, true); }
  finally { codexBusy = false; renderCodexAccount(); }
}
$('codex-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!$('codex-save').disabled) changeCodexSession('POST', JSON.stringify({ session: $('codex-json').value }));
});
$('codex-remove').addEventListener('click', () => {
  if (!$('codex-remove').disabled && confirm('Xóa phiên Codex đã lưu trên máy?')) changeCodexSession('DELETE');
});

async function route() {
  const version = ++routeVersion;
  if (location.hash.startsWith('#/chatbots')) history.replaceState(null, '', '#/ban-hang-tiktok');
  const hash = location.hash || '';
  const isAccountFlow = hash === '#/account/flow' || hash === '#/account?tab=flow' || hash === '#/flow-accounts';
  const isAccountGpt = hash === '#/account/gpt' || hash === '#/account?tab=gpt';
  const isAccountCodex = hash === '#/account/codex' || hash === '#/account?tab=codex';
  const account = hash.startsWith('#/account') || isAccountFlow || isAccountGpt;
  const salesView = hash.startsWith('#/ban-hang-tiktok');
  const [, requestedProduct, tabSegment] = salesRoute.exec(hash) ?? [];
  const requestedPane = Object.keys(salesTabs).find(name => salesTabs[name] === tabSegment);
  const previousPane = salesPane;
  salesPane = salesView ? requestedPane ?? rememberedSalesPane(requestedProduct) : '';
  if (previousPane !== salesPane) {
    salesWorkspaceKey = '';
    if (previousPane === 'videos') flowAccounts?.leaveSales();
  }
  const flowView = hash.startsWith('#/veo3');
  const videoPane = flowView || salesPane === 'videos';
  document.body.dataset.page = account ? 'account' : salesView ? 'sales' : flowView ? 'flow' : 'images';
  $('accounts-page').hidden = !account;
  $('images-page').hidden = account || salesView || flowView;
  $('sales-kol-project-image').hidden = true;
  $('sales-page').hidden = salesPane !== 'product';
  $('sales-video-settings').hidden = !salesView;
  $('flow-settings-details').hidden = salesView;
  $('sales-navigation').hidden = !salesView;
  $('sales-workspace-empty').hidden = !salesView || salesPane === 'product';
  if (salesPane && salesPane !== 'product') $('sales-workspace-empty').textContent = 'Đang mở dự án của bộ sản phẩm…';
  $('flow-page').hidden = true;
  $('gpt-provider-status').hidden = videoPane; $('flow-provider-status').hidden = !videoPane; $('refresh-account').hidden = videoPane || account;
  $('page-title').textContent = account ? 'Tài khoản' : salesView ? 'KOL Review' : flowView ? 'Tạo Video' : 'Dự án ảnh GPT';
  $('workspace-label').hidden = account || salesView;
  for (const link of document.querySelectorAll('[data-nav]')) {
    const active = link.dataset.nav === (account ? 'account' : salesView ? 'sales' : flowView ? 'flow' : 'gpt-images');
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
  }
  sales?.updateHistorySelection();
  if (salesView) {
    renderSalesTabs(requestedProduct ?? sales?.product?.id);
    await sales?.route(requestedProduct, !previousPane);
    if (version !== routeVersion || location.hash !== hash) return;
    const id = sales?.product?.id;
    if (id && (!requestedProduct || id === requestedProduct)) {
      const pane = requestedPane ?? rememberedSalesPane(id);
      const target = salesTabHash(pane, id);
      if (target !== hash) history.replaceState(null, '', target);
      if (pane !== salesPane) return route();
      sales.rememberPane(id, pane);
      renderSalesTabs(id);
    } else if (requestedProduct && salesPane !== 'product') {
      $('sales-workspace-empty').textContent = 'Không mở được dự án của bộ sản phẩm này.';
    }
    await updateSalesWorkspace();
    if (version !== routeVersion) return;
  }
  if (flowView && flowAccounts) {
    try { await flowAccounts.route(hash); }
    catch (error) {
      if (version !== routeVersion) return;
      const empty = $('sales-workspace-empty');
      empty.textContent = 'Không mở được dự án tạo video. ' + error.message;
      empty.hidden = false;
      return;
    }
    if (version !== routeVersion) return;
    $('flow-page').hidden = false;
  }
  if (account) {
    let desiredTab = 'gpt';
    if (isAccountFlow) desiredTab = 'flow';
    else if (isAccountGpt) desiredTab = 'gpt';
    else if (isAccountCodex) desiredTab = 'codex';
    else if (lastView === 'flow') desiredTab = 'flow';
    else {
      try { desiredTab = localStorage.getItem('phoma-account-tab') || 'gpt'; } catch { }
    }
    if (switchAccountTab(desiredTab) === 'codex') {
      refreshCodexAccount();
      refreshImageBackend();
    }
    else flowAccounts?.refresh();
  } else {
    if (flowView) lastView = 'flow';
    else if (salesView) lastView = 'sales';
    else lastView = 'images';
  }
  if (!account && !salesView && !flowView && projects.length) {
    let remembered;
    try { remembered = localStorage.getItem('phoma-project'); } catch { }
    const requested = hash.split('/')[2] || remembered || 'default';
    const project = projects.find(project => project.id === requested) ?? projects.find(project => project.id === remembered) ?? projects.find(project => project.id === 'default');
    if (requested !== project.id) history.replaceState(null, '', '#/gpt-images/' + project.id);
    showImageProject(project);
    if (watchedJob?.projectId === projectId) renderJob(watchedJob);
    renderSession();
    loadGallery().catch(error => message('gallery-message', error.message, true));
  }
  renderProjects();
  closeSidebar();
}
window.addEventListener('hashchange', route);
$('toggle-sidebar').addEventListener('click', () => {
  if (innerWidth <= 768) {
    const open = $('sidebar').classList.toggle('mobile-open');
    $('sidebar-backdrop').hidden = !open;
    $('toggle-sidebar').setAttribute('aria-expanded', String(open));
  } else {
    const collapsed = document.body.classList.toggle('sidebar-collapsed');
    $('toggle-sidebar').setAttribute('aria-expanded', String(!collapsed));
  }
});
$('sidebar-backdrop').addEventListener('click', closeSidebar);
$('sidebar').addEventListener('click', event => { if (!event.defaultPrevented && event.target.closest('a')) closeSidebar(); });
window.addEventListener('resize', closeSidebar);
document.addEventListener('keydown', event => { if (event.key === 'Escape') closeSidebar(); });
function theme(value) {
  document.documentElement.dataset.theme = value;
  for (const mode of ['light', 'dark']) $('theme-' + mode).setAttribute('aria-pressed', String(value === mode));
  try { localStorage.setItem('phoma-theme', value); } catch { }
}
for (const mode of ['light', 'dark']) $('theme-' + mode).addEventListener('click', () => theme(mode));
try { theme(localStorage.getItem('phoma-theme') === 'light' ? 'light' : 'dark'); } catch { theme('dark'); }
route();
initCollapsibleNav();

function initCollapsibleNav() {
  const sections = [
    {
      navId: 'nav-flow',
      subnavId: 'flow-project-navigation',
      storageKey: 'phomai-nav-flow-collapsed',
      isCurrent: () => location.hash.startsWith('#/veo3')
    },
    {
      navId: 'nav-gpt-images',
      subnavId: 'gpt-project-navigation',
      storageKey: 'phomai-nav-gpt-collapsed',
      isCurrent: () => document.body.dataset.page === 'images'
    },
    {
      navId: 'nav-sales',
      subnavId: 'sales-project-navigation',
      storageKey: 'phomai-nav-sales-collapsed',
      isCurrent: () => location.hash.startsWith('#/ban-hang-tiktok')
    }
  ];

  const navMap = {};
  for (const item of sections) {
    const nav = $(item.navId);
    const subnav = $(item.subnavId);
    if (!nav || !subnav) continue;
    const chevron = nav.querySelector('.chevron');
    let collapsed = false;

    function updateState(value, save = true) {
      collapsed = value;
      const empty = !subnav.querySelector('.project-link, .sales-channel');
      const hidden = collapsed || empty;
      subnav.hidden = hidden;
      subnav.classList.toggle('collapsed', hidden);
      nav.classList.toggle('collapsed', hidden);
      if (chevron) {
        chevron.hidden = empty;
        if (chevron.tagName === 'BUTTON') chevron.disabled = empty;
        chevron.textContent = hidden ? '›' : '⌄';
        chevron.setAttribute('aria-expanded', String(!hidden));
      }
      nav.setAttribute('aria-expanded', String(!hidden));
      if (save) {
        try { localStorage.setItem(item.storageKey, collapsed ? '1' : '0'); } catch { }
      }
    }
    navMap[item.navId] = updateState;

    let saved = false;
    try { saved = localStorage.getItem(item.storageKey) === '1'; } catch { }
    updateState(saved, false);
    new MutationObserver(() => updateState(collapsed, false)).observe(subnav, { childList: true, subtree: true });

    if (chevron) {
      chevron.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        updateState(!subnav.hidden);
      });
    }

    nav.addEventListener('click', e => {
      if (e.target.closest('.chevron') || e.target.closest('.nav-action-btn')) return;
      if (item.isCurrent() && subnav.querySelector('.project-link')) {
        e.preventDefault();
        updateState(!subnav.hidden);
      } else {
        updateState(false);
      }
    });
  }
  window.__expandNav = navId => navMap[navId]?.(false);
}

for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => {
  if (button.dataset.close === 'delete-images-dialog') { if (!deletingImages) $('delete-images-dialog').close(); }
  else if (button.dataset.close === 'delete-project-dialog') { if (!deletingProject) $('delete-project-dialog').close(); }
  else if (button.dataset.close === 'project-dialog') { if (!creatingProject) $('project-dialog').close(); }
  else if (button.dataset.close === 'flow-project-dialog') { $('flow-project-dialog').close(); }
  else if (button.dataset.close === 'choose-flow-project-dialog') { $('choose-flow-project-dialog').close(); }
  else if (button.dataset.close === 'flow-gpt-picker-dialog') { $('flow-gpt-picker-dialog').close(); }
  else if (button.dataset.close === 'flow-tray-picker-dialog') { $('flow-tray-picker-dialog').close(); }
  else if (button.dataset.close === 'sales-image-edit-dialog') { if (!$('sales-image-edit-save').disabled) $('sales-image-edit-dialog').close(); }
  else if (!busy || ['preview-dialog', 'prompts-dialog'].includes(button.dataset.close)) $(button.dataset.close).close();
});
for (const id of ['session-dialog', 'remove-dialog']) $(id).addEventListener('cancel', event => { if (busy) event.preventDefault(); });
$('session-dialog').addEventListener('close', () => { $('session').value = ''; message('session-error', ''); });
function editSession() {
  $('session-dialog-title').textContent = session.connected ? 'Cập nhật phiên ChatGPT' : 'Thêm tài khoản ChatGPT';
  $('session-dialog-description').textContent = 'Dán Session JSON từ tài khoản ChatGPT của bạn để sử dụng.';
  $('save-session-label').textContent = session.connected ? 'Lưu thay đổi' : 'Thêm tài khoản';
  $('account-label').value = session.name || '';
  $('session').value = '';
  message('session-error', '');
  $('session-dialog').showModal();
}
$('add-session').addEventListener('click', editSession);
$('edit-session').addEventListener('click', editSession);
async function updateGptImageModel(event) {
  const select = event.currentTarget, model = select.value;
  const target = select.id === 'image-gpt-model' ? 'image-backend-message' : 'session-message';
  const label = select.selectedOptions[0].textContent;
  busy = true; renderSession(); select.value = model;
  message(target, 'Đang lưu model tạo ảnh…');
  try {
    session = await api('/api/session/model', { method: 'PUT', body: JSON.stringify({ model }) });
    message(target, `Đã chọn ${label} để tạo ảnh.`);
  } catch (error) { message(target, error.message, true); }
  finally { busy = false; renderSession(); }
}
$('image-gpt-model').replaceChildren(...Array.from($('account-image-model').options, option => option.cloneNode(true)));
for (const id of ['account-image-model', 'image-gpt-model']) $(id).addEventListener('change', updateGptImageModel);
$('session-form').addEventListener('submit', async event => {
  event.preventDefault(); busy = true; renderSession();
  try {
    session = await api('/api/session', { method: 'POST', body: JSON.stringify({ name: $('account-label').value, session: $('session').value }) });
    $('session').value = '';
    $('session-dialog').close();
    message('session-message', 'Đã lưu phiên ChatGPT.');
  } catch (error) { message('session-error', error.message, true); }
  finally { busy = false; renderSession(); }
});
async function checkSession() {
  const target = $('account-panel-gpt').hidden ? 'job-status' : 'session-message';
  busy = true; renderSession(); message(target, 'Đang kiểm tra với ChatGPT…');
  try {
    session = await api('/api/session/check', { method: 'POST' });
    message(target, 'Phiên ChatGPT hợp lệ.');
  } catch (error) { message(target, error.message, true); }
  finally { busy = false; renderSession(); }
}
for (const id of ['check-session', 'refresh-account']) $(id).addEventListener('click', checkSession);
$('logout').addEventListener('click', () => { message('remove-error', ''); $('remove-dialog').showModal(); });
$('confirm-remove').addEventListener('click', async () => {
  busy = true; renderSession();
  try {
    session = await api('/api/session', { method: 'DELETE' });
    $('remove-dialog').close();
    message('session-message', 'Đã xóa tài khoản GPT khỏi ứng dụng.');
  } catch (error) { message('remove-error', error.message, true); }
  finally { busy = false; renderSession(); }
});

function imageRoute(filename, project = projectId) { return '/images/' + encodeURIComponent(filename) + '?projectId=' + encodeURIComponent(project); }
async function imageUrl(filename, project = projectId) {
  const key = project + '/' + filename;
  if (imageCache.has(key)) return imageCache.get(key).url;
  const response = await fetch(imageRoute(filename, project), { headers: { 'X-Studio-Session': capability } });
  if (!response.ok) throw new Error('Không đọc được ảnh đã lưu.');
  const blob = await response.blob(), url = URL.createObjectURL(blob);
  imageCache.set(key, { blob, url });
  return url;
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  svg.classList.add('icon'); svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', '#i-' + name); svg.append(use);
  return svg;
}
function selectImage(filename, url) {
  selected = filename;
  for (const card of $('gallery').children) card.classList.toggle('selected', card.dataset.filename === filename);
  $('download-selected').href = url;
  $('download-selected').download = filename;
  $('download-selected').classList.remove('disabled');
  $('download-selected').setAttribute('aria-disabled', 'false');
}
async function pngForClipboard(filename) {
  const project = projectId;
  await imageUrl(filename, project);
  const { blob } = imageCache.get(project + '/' + filename);
  if (blob.type === 'image/png') return blob;
  const bitmap = await createImageBitmap(blob), canvas = document.createElement('canvas');
  canvas.width = bitmap.width; canvas.height = bitmap.height;
  canvas.getContext('2d').drawImage(bitmap, 0, 0); bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Không chuyển được ảnh sang clipboard.')), 'image/png'));
}
async function copyImage(filename, target, button) {
  button.disabled = true;
  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('Trình duyệt chưa hỗ trợ sao chép ảnh. Bạn có thể nhấp phải vào ảnh và chọn Sao chép hình ảnh.');
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngForClipboard(filename) })]);
    message(target, 'Đã sao chép ảnh. Bạn có thể Ctrl+V vào ô tham chiếu hoặc ứng dụng khác.');
  } catch (error) {
    message(target, error.name === 'NotAllowedError' ? 'Trình duyệt chưa cho ghi clipboard. Hãy cho phép hoặc nhấp phải vào ảnh để sao chép.' : error.message, true);
  } finally { button.disabled = false; }
}
$('preview-copy').addEventListener('click', () => { if (previewFilename) copyImage(previewFilename, 'preview-message', $('preview-copy')); });
function updateSelection() {
  const cards = [...$('gallery').children];
  const markedArr = [...markedImages];
  for (const card of cards) {
    const filename = card.dataset.filename;
    const isMarked = markedImages.has(filename);
    const cb = card.querySelector('.image-selection input');
    if (cb) cb.checked = isMarked;
    card.classList.toggle('selected', isMarked);
    const badge = card.querySelector('.image-select-badge');
    if (badge) {
      const order = markedArr.indexOf(filename) + 1;
      if (order > 0) {
        badge.textContent = String(order);
        badge.classList.add('selected');
        if (badge.parentElement) badge.parentElement.title = `Thứ tự #${order}. Click để bỏ chọn.`;
      } else {
        badge.textContent = '';
        badge.classList.remove('selected');
        if (badge.parentElement) badge.parentElement.title = 'Click để chọn';
      }
    }
  }
  $('select-all-images').disabled = !cards.length || deletingImages;
  $('select-all-images').checked = !!cards.length && markedImages.size === cards.length;
  $('select-all-images').indeterminate = markedImages.size > 0 && markedImages.size < cards.length;
  $('delete-selected-images').disabled = !markedImages.size || deletingImages;
  $('delete-selected-label').textContent = markedImages.size ? `Xóa đã chọn (${markedImages.size})` : 'Xóa đã chọn';
  const sendFlowBtn = $('send-to-flow-reference');
  if (sendFlowBtn) {
    sendFlowBtn.disabled = !markedImages.size;
    const label = $('send-to-flow-reference-label');
    if (label) label.textContent = markedImages.size ? `Dùng làm tham chiếu video (${markedImages.size})` : 'Dùng làm tham chiếu video';
  }
}
$('select-all-images').addEventListener('change', event => {
  markedImages.clear();
  if (event.target.checked) for (const card of $('gallery').children) markedImages.add(card.dataset.filename);
  updateSelection();
});
function askDeleteImages(filenames) {
  pendingDeletes = filenames;
  $('delete-images-description').textContent = `Xóa ${filenames.length} ảnh khỏi thư viện và tệp trên máy? Thao tác này không xóa ảnh trên ChatGPT và không thể hoàn tác trong ứng dụng.`;
  $('confirm-delete-images').textContent = `Xóa ${filenames.length} ảnh`;
  message('delete-images-error', ''); $('delete-images-dialog').showModal();
}
$('delete-selected-images').addEventListener('click', () => askDeleteImages([...markedImages]));
$('delete-images-dialog').addEventListener('cancel', event => { if (deletingImages) event.preventDefault(); });
$('confirm-delete-images').addEventListener('click', async () => {
  const project = projectId;
  deletingImages = true;
  $('confirm-delete-images').disabled = true; $('cancel-delete-images').disabled = true; updateSelection();
  let removed = 0;
  try {
    for (const filename of pendingDeletes) { await api(imageRoute(filename, project), { method: 'DELETE' }); removed++; }
    $('delete-images-dialog').close();
    message('gallery-message', `Đã xóa ${removed} ảnh khỏi máy.`);
  } catch (error) { message('delete-images-error', `Đã xóa ${removed} ảnh. ${error.message}`, true); }
  finally {
    deletingImages = false; $('confirm-delete-images').disabled = false; $('cancel-delete-images').disabled = false;
    try { await loadGallery(); } catch (error) { message('gallery-message', error.message, true); }
    updateSelection();
  }
});
$('send-to-flow-reference')?.addEventListener('click', async () => {
  if (markedImages.size === 0) return;
  try {
    const { projects: flowProjects } = await api('/api/flow/projects');
    const targetSelect = $('target-flow-project');
    const rememberedFlow = localStorage.getItem('studio-flow-project') || 'default';
    targetSelect.replaceChildren(...flowProjects.map(p => {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      return opt;
    }));
    if (flowProjects.some(p => p.id === rememberedFlow)) {
      targetSelect.value = rememberedFlow;
    }
    $('choose-flow-project-count').textContent = `Đang chọn ${markedImages.size} ảnh theo thứ tự.`;
    message('choose-flow-project-error', '');
    $('choose-flow-project-dialog').showModal();
  } catch (error) {
    message('gallery-message', error.message, true);
  }
});
$('choose-flow-project-dialog')?.addEventListener('cancel', event => {
  if ($('confirm-send-to-flow').disabled) event.preventDefault();
});
$('choose-flow-project-form')?.addEventListener('submit', async event => {
  event.preventDefault();
  const targetId = $('target-flow-project').value || 'default';
  const confirmBtn = $('confirm-send-to-flow');
  confirmBtn.disabled = true;
  confirmBtn.textContent = 'Đang chuyển ảnh…';
  try {
    const markedArr = [...markedImages];
    const files = [];
    for (const filename of markedArr) {
      await imageUrl(filename, projectId);
      const { blob } = imageCache.get(projectId + '/' + filename);
      files.push(new File([blob], filename, { type: blob.type || 'image/png' }));
    }
    if (flowAccounts?.addReferences) {
      await flowAccounts.addReferences(targetId, files);
    }
    $('choose-flow-project-dialog').close();
    markedImages.clear();
    updateSelection();
    location.hash = targetId === 'default' ? '#/veo3' : '#/veo3/' + targetId;
  } catch (error) {
    message('choose-flow-project-error', error.message, true);
  } finally {
    confirmBtn.disabled = false;
    confirmBtn.textContent = 'Thêm vào dự án video';
  }
});
async function loadGallery(first = selected) {
  if (!projectId) return;
  const project = projectId, version = ++galleryVersion;
  const salesProduct = salesPane === 'images' && sales?.product?.projectId === project ? sales.product : null;
  const promptPositions = new Map(salesProduct?.items.map((item, index) => [item.filename, index]));
  const previous = new Set(salesProduct?.items.flatMap(item => (item.previousFilenames ?? []).filter(filename => filename !== item.filename)));
  const result = await api('/api/images?projectId=' + encodeURIComponent(project));
  const images = result.images.filter(filename => !previous.has(filename));
  if (salesProduct) {
    const afterPrompts = salesProduct.items.length;
    images.sort((left, right) => (promptPositions.get(left) ?? afterPrompts) - (promptPositions.get(right) ?? afterPrompts));
  }
  const cards = [];
  for (const filename of images) {
    if (project !== projectId || version !== galleryVersion) return;
    const url = await imageUrl(filename, project);
    const card = document.createElement('article'), open = document.createElement('button'), image = document.createElement('img');
    card.className = 'image-card'; card.dataset.filename = filename;
    open.type = 'button'; open.className = 'image-open'; open.setAttribute('aria-label', 'Xem ảnh ' + filename);
    image.src = url; image.alt = 'Ảnh đã tạo bằng GPT'; image.loading = 'lazy'; open.append(image);
    open.addEventListener('click', () => {
      previewFilename = filename; message('preview-message', '');
      selectImage(filename, url);
      $('preview-image').src = url;
      $('preview-download').href = url; $('preview-download').download = filename;
      $('preview-dialog').showModal();
    });
    const selection = document.createElement('label'), checkbox = document.createElement('input'), selectBadge = document.createElement('span');
    selection.className = 'image-selection'; checkbox.type = 'checkbox'; checkbox.setAttribute('aria-label', 'Chọn ảnh ' + filename);
    checkbox.checked = markedImages.has(filename);
    selectBadge.className = 'image-select-badge';
    const markedArr = [...markedImages];
    const order = markedArr.indexOf(filename) + 1;
    if (order > 0) {
      selectBadge.classList.add('selected');
      selectBadge.textContent = String(order);
      card.classList.add('selected');
    }
    checkbox.addEventListener('change', () => { if (checkbox.checked) markedImages.add(filename); else markedImages.delete(filename); updateSelection(); });
    selection.append(checkbox, selectBadge);
    const index = promptPositions.get(filename);
    const meta = document.createElement('div'), label = document.createElement('div'), title = document.createElement('strong'), detail = document.createElement('p'), download = document.createElement('a'), actions = document.createElement('div'), copy = document.createElement('button'), remove = document.createElement('button');
    meta.className = 'image-meta'; title.textContent = index === undefined ? 'Ảnh GPT' : `Ảnh ${index + 1}`; detail.textContent = filename.split('.').pop().toUpperCase();
    label.append(title, detail);
    download.href = url; download.download = filename; download.className = 'icon-button'; download.title = 'Tải ảnh'; download.setAttribute('aria-label', 'Tải ảnh ' + filename); download.append(icon('download'));
    actions.className = 'image-actions'; copy.type = 'button'; copy.className = 'icon-button copy-image'; copy.title = 'Sao chép ảnh'; copy.setAttribute('aria-label', 'Sao chép ảnh'); copy.append(icon('copy'));
    copy.addEventListener('click', () => copyImage(filename, 'gallery-message', copy));
    remove.type = 'button'; remove.className = 'icon-button delete-image'; remove.title = 'Xóa ảnh'; remove.setAttribute('aria-label', 'Xóa ảnh'); remove.append(icon('trash'));
    remove.addEventListener('click', () => askDeleteImages([filename]));
    if (index !== undefined && salesProduct.settings && !sales.busy) {
      const edit = document.createElement('button');
      edit.type = 'button'; edit.className = 'icon-button sales-image-edit';
      const queued = !!salesProduct.items[index].revision;
      edit.title = queued ? `Sửa yêu cầu đã lưu cho ảnh ${index + 1}` : `Chỉnh sửa ảnh ${index + 1}`;
      edit.setAttribute('aria-label', edit.title); edit.append(icon('edit'));
      edit.addEventListener('click', () => sales.editImage(index));
      actions.append(edit);
    }
    actions.append(copy, download, remove); meta.append(label, actions); card.append(selection, open, meta); cards.push(card);
  }
  if (project !== projectId || version !== galleryVersion) return;
  for (const filename of markedImages) if (!images.includes(filename)) markedImages.delete(filename);
  if (previewFilename && !images.includes(previewFilename)) { $('preview-dialog').close(); $('preview-image').removeAttribute('src'); previewFilename = null; }
  for (const [key, { url }] of imageCache) if (key.startsWith(project + '/') && !images.includes(key.slice(project.length + 1))) { URL.revokeObjectURL(url); imageCache.delete(key); }
  $('gallery').replaceChildren(...cards);
  $('gallery-count').textContent = `${images.length} ảnh`;
  $('empty-gallery').hidden = images.length > 0;
  if (images.length) selectImage(images.includes(first) ? first : images[0], imageCache.get(project + '/' + (images.includes(first) ? first : images[0])).url);
  else {
    selected = null; $('download-selected').removeAttribute('href'); $('download-selected').removeAttribute('download');
    $('download-selected').classList.add('disabled'); $('download-selected').setAttribute('aria-disabled', 'true');
  }
  updateSelection();
}
for (const mode of ['grid', 'list']) $('view-' + mode).addEventListener('click', () => {
  $('gallery').dataset.layout = mode;
  for (const value of ['grid', 'list']) {
    $('view-' + value).classList.toggle('selected', mode === value);
    $('view-' + value).setAttribute('aria-pressed', String(mode === value));
  }
});
function rememberJob(id) { try { if (id) localStorage.setItem('phoma-active-job', id); else localStorage.removeItem('phoma-active-job'); } catch { } }
function renderJob(job, retry) {
  if (job.projectId !== projectId) return;
  message('job-status', job.error ?? job.stage, job.status === 'error' || job.status === 'cancelled');
  $('queue-panel').hidden = false;
  $('queue-count').textContent = `${job.completed}/${job.total} ảnh`;
  const labels = { pending: 'Chờ gửi', running: 'Đang tạo', success: 'Hoàn tất', error: 'Lỗi', cancelled: 'Đã dừng', skipped: 'Chưa gửi', interrupted: 'Gián đoạn' };
  $('job-items').replaceChildren(...job.items.map((item, index) => {
    const row = document.createElement('li'), name = document.createElement('span'), state = document.createElement('span');
    name.textContent = `${index + 1}. ${item.prompt}`; name.title = item.prompt;
    state.textContent = labels[item.status]; state.className = `queue-state ${item.status}`;
    row.append(name, state);
    if (retry) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'text-link text-button sales-image-retry';
      button.textContent = 'Tạo lại ảnh ' + (index + 1);
      button.disabled = sales.busy || !!item.revision;
      button.addEventListener('click', () => retry(index, $('prompt-list').querySelector(`[data-sales-image-index="${item.index - 1}"]`)?.value || item.prompt));
      row.append(button);
    }
    if (item.error || item.warning) { const detail = document.createElement('p'); detail.textContent = item.error ?? item.warning; row.append(detail); }
    return row;
  }));
}
async function watchJob(id) {
  jobId = id; busy = true; renderSession();
  let completed = -1;
  try {
    for (; ;) {
      const { job } = await api('/api/jobs/' + id);
      watchedJob = job; renderSession();
      renderJob(job);
      if (job.completed !== completed) {
        completed = job.completed;
        if (job.projectId === projectId) try { await loadGallery(job.filename); } catch (error) { message('gallery-message', error.message, true); }
      }
      if (job.status !== 'running') { rememberJob(null); break; }
      await new Promise(resolve => setTimeout(resolve, 1200));
    }
  } catch (error) {
    if (error.status === 404) rememberJob(null);
    message('job-status', `${error.message} ${error.status === 404 ? 'Máy chủ có thể đã khởi động lại; ảnh đã lưu vẫn ở thư viện.' : 'Tải lại trang để đọc tiếp tiến độ; không tự gửi lại yêu cầu tạo ảnh.'}`, true);
  } finally { jobId = null; busy = false; renderSession(); }
}
$('image-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || salesWorking || addingReferences) return;
  let list;
  try { list = prompts(); } catch (error) { message('job-status', error.message, true); return; }
  const targetProject = projectId;
  const salesImages = isSalesImageProject();
  const sceneIndices = salesImages ? filledPromptFields().map(input => input.dataset.salesImageIndex === undefined
    ? null : Number(input.dataset.salesImageIndex) + 1) : null;
  busy = true; startingImageProject = targetProject; renderSession();
  const files = references.map(reference => reference.file), ratio = $('ratio').value, pairing = referenceMode;
  message('job-status', 'Đang bắt đầu…');
  try {
    const images = [];
    if (!salesImages) for (const file of files) images.push(await readReference(file));
    const sources = salesImages ? { sceneIndices, referenceMode: 'by-scene' } : { references: images, referenceMode: pairing };
    const started = await api('/api/jobs', { method: 'POST', body: JSON.stringify({ projectId: targetProject, prompts: list, ratio, ...sources }) });
    watchedJob = started.job;
    startingImageProject = null;
    rememberJob(started.job.id);
    await watchJob(started.job.id);
  } catch (error) {
    message('job-status', error.status ? error.message : `${error.message} Kiểm tra trạng thái tác vụ trước khi gửi yêu cầu mới.`, true);
  } finally { startingImageProject = null; jobId = null; busy = false; renderSession(); }
});
$('cancel').addEventListener('click', async () => {
  if (!jobId) return;
  $('cancel').disabled = true;
  try { await api('/api/jobs/' + jobId, { method: 'DELETE' }); }
  catch (error) { $('cancel').disabled = false; message('job-status', error.message, true); }
});
sales = initTikTokSales({ api, icon, readFileData: readReference, loadReferenceFiles: loadProductReferenceFiles, onProductChange() {
  if (salesPane) renderSalesTabs(salesRoute.exec(location.hash)?.[1] ?? sales?.product?.id);
  updateSalesWorkspace();
}, onSettingsChange: config => flowAccounts?.updateSalesSettings(config), closeSidebar, onBusy(value) {
  if (salesWorking === value) return;
  salesWorking = value; renderSession();
} });
if (!location.hash.startsWith('#/ban-hang-tiktok')) sales.loadHistory().catch(() => {});
flowAccounts = initFlowAccounts({ api, readFileData: readReference, onVideoComplete: projectId => sales.refreshAfterVideo(projectId) });
async function watchProjectActivity() {
  try {
    if (!document.hidden) {
      const activity = await api('/api/project-activity');
      imageProjectActivity = activity.images;
      updateImageProjectActions();
      sales.setProjectActivity(activity);
      flowAccounts.setProjectActivity(activity.flow);
    }
  } catch {} finally {
    setTimeout(watchProjectActivity, document.hidden ? 3500 : 1200);
  }
}
watchProjectActivity();
api('/api/session').then(value => { session = value; renderSession(); }).catch(error => message('job-status', error.message, true));
refreshImageBackend();
loadProjects().then(route).catch(error => message('gallery-message', error.message, true));
try { const previous = localStorage.getItem('phoma-active-job'); if (previous && /^[0-9a-f-]{36}$/.test(previous)) watchJob(previous); } catch { }
renderComposer();
let toastTimer = null, reloadingCode = false;
function hideAppToast() {
  clearTimeout(toastTimer);
  toastTimer = null;
  const toast = $('app-toast');
  if (!toast) return;
  toast.hidden = true;
  toast.className = 'app-toast';
  toast.replaceChildren();
}
function showAppToast(text, { tone = 'info', duration = 5000, actionLabel, onAction } = {}) {
  const toast = $('app-toast');
  if (!toast) return;
  clearTimeout(toastTimer);
  toastTimer = null;
  toast.className = `app-toast${tone && tone !== 'info' ? ` ${tone}` : ''}`;
  const label = document.createElement('span');
  label.className = 'app-toast-text';
  label.textContent = text;
  const children = [label];
  if (actionLabel && typeof onAction === 'function') {
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'button secondary app-toast-action';
    action.textContent = actionLabel;
    action.addEventListener('click', () => onAction());
    children.push(action);
  }
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'app-toast-close';
  close.setAttribute('aria-label', 'Đóng thông báo');
  close.textContent = '×';
  close.addEventListener('click', hideAppToast);
  children.push(close);
  toast.replaceChildren(...children);
  toast.hidden = false;
  if (duration > 0) toastTimer = setTimeout(hideAppToast, duration);
}
async function triggerServerReload(previousBootAt) {
  if (reloadingCode) return;
  reloadingCode = true;
  showAppToast('Phát hiện code mới, đang tự nạp lại máy chủ…', { tone: 'info', duration: 0 });
  try {
    const res = await api('/api/reload', { method: 'POST' });
    const prevBoot = previousBootAt ?? res.bootAt;
    sessionStorage.setItem('phomax-code-reloaded', '1');
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 250));
      try {
        const next = await api('/api/status');
        if (next.bootAt && next.bootAt !== prevBoot) {
          location.reload();
          return;
        }
      } catch (error) {
        if (error?.status === 403) {
          location.reload();
          return;
        }
      }
    }
    sessionStorage.removeItem('phomax-code-reloaded');
    showAppToast('Không tự nạp lại được máy chủ. Hãy chạy lại start.cmd.', { tone: 'error', duration: 8000 });
  } catch (error) {
    sessionStorage.removeItem('phomax-code-reloaded');
    if (error?.status === 409) {
      showAppToast('Có code mới nhưng máy chủ đang chạy tác vụ, chưa tự nạp lại để tránh gián đoạn.', {
        tone: 'warning',
        duration: 9000,
        actionLabel: 'Thử nạp lại',
        onAction: () => triggerServerReload(previousBootAt)
      });
    } else {
      showAppToast(error.message || 'Không tự nạp lại được máy chủ.', { tone: 'error', duration: 8000 });
    }
  } finally {
    reloadingCode = false;
  }
}
async function checkServerCodeReload() {
  try {
    if (sessionStorage.getItem('phomax-code-reloaded')) {
      sessionStorage.removeItem('phomax-code-reloaded');
      showAppToast('Đã nạp lại code mới cho máy chủ.', { tone: 'success', duration: 5000 });
    }
  } catch {}
  try {
    const status = await api('/api/status');
    if (!status.codeUpdated || !status.canReload) return;
    if (status.busy) {
      showAppToast('Có code mới nhưng máy chủ đang chạy tác vụ, chưa tự nạp lại để tránh gián đoạn.', {
        tone: 'warning',
        duration: 9000,
        actionLabel: 'Thử nạp lại',
        onAction: () => triggerServerReload(status.bootAt)
      });
      return;
    }
    await triggerServerReload(status.bootAt);
  } catch {}
}
window.addEventListener('beforeunload', () => {
  for (const { url } of imageCache.values()) URL.revokeObjectURL(url);
  for (const reference of references) URL.revokeObjectURL(reference.url);
  for (const draft of drafts.values()) for (const reference of draft.references) URL.revokeObjectURL(reference.url);
});
checkServerCodeReload();
