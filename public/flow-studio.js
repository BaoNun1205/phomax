import { isFlowVideoDownloadError, updateProjectAction, validatePrompts, videoDialogueWordCount } from './compose.js';
import { DEFAULT_UPSCALE_SETTINGS, isCleanedVideo, isUpscaledVideo, UPSCALE_PROFILE } from './upscale-settings.js';

const $ = id => document.getElementById(id);

const videoLabels = {
  omni_flash: 'Omni Flash',
  omni_1_2_flash: 'Omni 1.2 Flash',
  veo_3_1_lite: 'Veo 3.1 Lite',
  veo_3_1_fast: 'Veo 3.1 Fast',
  veo_3_1_quality: 'Veo 3.1 Quality',
  veo_3_1_lite_lower_priority: 'Veo 3.1 Lite · ưu tiên thấp'
};

const SETTINGS_KEY = 'phoma-flow-settings';

function loadSavedSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return JSON.parse(raw);
  } catch { }
  return {
    kind: 'video',
    model: 'veo-lite',
    aspect: '9:16',
    duration: '',
    resolution: '720p',
    mode: 'text',
    count: '1',
    accountId: 'auto',
    layout: 'grid'
  };
}

export function initFlowStudio({ api, readFileData, onComplete = async () => { }, onVideoComplete = async () => { } }) {
  let catalog, projects = [], projectId = 'default', accounts = [], refs = [], selectedRefIds = [], frames = { start: null, end: null }, frameTarget = 'start';
  let assetTray = [], videoCards = [], pickerTarget = null;
  let job = null, polling = null, starting = false, startingProject = null, adding = false, initialized = false, media = [], visible = 24, version = 0, previewId = null, confirmation = null;
  let flowProjectActivity = null;
  let galleryLayout = 'grid';
  let watermarkJob = null;
  const videoEnhancements = new Map();
  const selectedMedia = new Set();
  const drafts = new Map(), cache = new Map();
  const salesDraftKeys = new Map();
  const attemptedVideoCards = new Set();
  let videoSubmission = null;
  let salesContext = null;
  let uploadingVideo = false;

  const active = () => starting || polling !== null || job?.status === 'running' || Boolean(salesContext?.busy);
  function flowProjectStatus(id) {
    if (flowProjectActivity?.[id]) return flowProjectActivity[id];
    if ([...videoEnhancements.values()].includes(id)) return 'enhancingVideo';
    if (startingProject?.id === id) return startingProject.status;
    if (job?.projectId === id && job.status === 'running' && (!flowProjectActivity || polling === job.id)) {
      return job.kind === 'image' ? 'generating' : 'generatingVideos';
    }
    return watermarkJob?.projectId === id ? 'videoWork' : null;
  }
  const projectBusy = id => Boolean(flowProjectStatus(id));

  function updateFlowProjectActions() {
    for (const button of document.querySelectorAll('[data-flow-delete-project-id]')) {
      updateProjectAction(button, flowProjectStatus(button.dataset.flowDeleteProjectId));
    }
    const action = $('flow-project-delete');
    if (action) {
      action.dataset.deleteLabel = projectId === 'default' ? '' : 'Xóa dự án Flow';
      updateProjectAction(action, flowProjectStatus(projectId));
      action.hidden ||= Boolean(salesContext);
    }
  }
  const model = () => catalog?.[$('flow-kind').value]?.models.find(item => item.aliases.includes($('flow-model').value));
  const getSelectedRefs = () => selectedRefIds.map(id => refs.find(item => item.id === id)).filter(Boolean);

  function persistSettings(overrides = {}) {
    if (salesContext || salesDraftKeys.has(projectId)) return;
    try {
      const current = loadSavedSettings();
      const updated = {
        ...current,
        kind: $('flow-kind')?.value || current.kind || 'video',
        model: $('flow-model')?.value || current.model || 'veo-lite',
        aspect: $('flow-aspect')?.value || current.aspect || '9:16',
        duration: $('flow-duration')?.value ?? current.duration ?? '',
        mode: $('flow-mode')?.value || current.mode || 'text',
        count: $('flow-count')?.value || current.count || '1',
        accountId: $('flow-generation-account')?.value || current.accountId || 'auto',
        layout: galleryLayout || current.layout || 'grid',
        ...overrides
      };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(updated));
      return updated;
    } catch { }
  }

  function message(id, text = '', error = false) {
    const element = $(id);
    if (!element) return;
    element.textContent = text;
    element.className = text ? `message${error ? ' error' : ''}` : '';
  }

  const usbDialog = $('flow-phone-usb-dialog');
  const usbDevice = $('flow-phone-usb-device');
  let usbItem = null, usbBusy = false;

  function updateUsbControls(busy = usbBusy) {
    usbBusy = busy;
    $('flow-phone-usb-close').disabled = busy;
    $('flow-phone-usb-refresh').disabled = busy || !usbItem;
    usbDevice.disabled = busy || !usbItem || usbDevice.options.length < 2;
    $('flow-phone-usb-send').disabled = busy || !usbItem || !usbDevice.value;
  }

  async function refreshUsbDevices() {
    usbDevice.replaceChildren(new Option('Chọn điện thoại', ''));
    updateUsbControls(true);
    message('flow-phone-usb-status', 'Đang tìm thiết bị USB…');
    try {
      const { devices } = await api('/api/phone-usb');
      usbDevice.append(...devices.map(device => new Option(device.name, device.id)));
      if (devices.length === 1) usbDevice.value = devices[0].id;
      message('flow-phone-usb-status', devices.length ? '' : 'Chưa thấy thiết bị ở chế độ Truyền tệp. Chọn chế độ này trên điện thoại rồi bấm Quét lại.');
    } catch (error) {
      const status = error.status === 404
        ? 'Máy chủ chưa nạp tính năng USB. Hãy tải lại Phomax khi các tác vụ đang chạy đã xong.'
        : error.message;
      message('flow-phone-usb-status', status, true);
    } finally { updateUsbControls(false); }
  }

  $('flow-phone-usb-refresh').addEventListener('click', refreshUsbDevices);
  $('flow-phone-usb-close').addEventListener('click', () => usbDialog.close());
  usbDevice.addEventListener('change', () => updateUsbControls());
  usbDialog.addEventListener('cancel', event => { if (usbBusy) event.preventDefault(); });
  $('flow-phone-usb-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (usbBusy || !usbItem || !usbDevice.value) return;
    const { projectId, id } = usbItem;
    updateUsbControls(true);
    message('flow-phone-usb-status', 'Đang chép video qua USB…');
    try {
      const result = await api(`/api/flow/media/${projectId}/${id}/phone-usb`, {
        method: 'POST', body: JSON.stringify({ deviceId: usbDevice.value })
      });
      usbItem = null;
      message('flow-phone-usb-status', `Video đã có trên điện thoại tại ${result.path}.`);
    } catch (error) {
      message('flow-phone-usb-status', error.message, true);
    } finally { updateUsbControls(false); }
  });

  const wifiDialog = $('flow-phone-wifi-dialog');
  const wifiNetwork = $('flow-phone-wifi-network');
  const wifiCopy = $('flow-phone-wifi-copy');
  const wifiRefresh = $('flow-phone-wifi-refresh');
  let wifiItem, wifiLink, wifiQrUrl, wifiExpiry, wifiRequest = 0;

  function clearWifiCode() {
    clearTimeout(wifiExpiry);
    if (wifiQrUrl) URL.revokeObjectURL(wifiQrUrl);
    wifiLink = wifiQrUrl = null;
    $('flow-phone-wifi-qr').removeAttribute('src');
    $('flow-phone-wifi-preview').hidden = true;
    wifiCopy.disabled = true;
  }

  async function showWifiCode(address) {
    const { projectId, id } = wifiItem;
    const request = ++wifiRequest;
    clearWifiCode();
    wifiNetwork.disabled = true;
    wifiRefresh.disabled = true;
    message('flow-phone-wifi-status', 'Đang tạo mã QR…');
    try {
      const share = await api(`/api/flow/media/${projectId}/${id}/phone-wifi`, {
        method: 'POST', body: JSON.stringify({ address })
      });
      if (request !== wifiRequest) return;
      wifiLink = share.url;
      wifiQrUrl = URL.createObjectURL(new Blob([share.qrSvg], { type: 'image/svg+xml' }));
      wifiNetwork.replaceChildren(...share.networks.map(({ name, address }) => new Option(`${name} · ${address}`, address)));
      wifiNetwork.value = share.address;
      $('flow-phone-wifi-network-field').hidden = share.networks.length < 2;
      $('flow-phone-wifi-qr').src = wifiQrUrl;
      $('flow-phone-wifi-expiry').textContent = `Mã có hiệu lực đến ${new Date(share.expiresAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}.`;
      $('flow-phone-wifi-preview').hidden = false;
      wifiCopy.disabled = false;
      message('flow-phone-wifi-status');
      wifiExpiry = setTimeout(() => {
        clearWifiCode();
        message('flow-phone-wifi-status', 'Mã QR đã hết hạn. Bấm Tạo mã mới để tải video.');
      }, Math.max(0, share.expiresAt - Date.now()));
    } catch (error) {
      if (request === wifiRequest) {
        const text = error.status === 404 && error.message === 'Không tìm thấy đường dẫn.'
          ? 'Máy chủ chưa nạp tính năng QR. Hãy tải lại Phomax khi các tác vụ đang chạy đã xong.'
          : error.message;
        message('flow-phone-wifi-status', text, true);
      }
    } finally {
      if (request === wifiRequest) wifiNetwork.disabled = wifiRefresh.disabled = false;
    }
  }

  wifiNetwork.addEventListener('change', () => showWifiCode(wifiNetwork.value));
  wifiRefresh.addEventListener('click', () => showWifiCode(wifiNetwork.value || undefined));
  wifiCopy.addEventListener('click', async () => {
    if (!wifiLink) return;
    try {
      await navigator.clipboard.writeText(wifiLink);
      message('flow-phone-wifi-status', 'Đã sao chép liên kết tải video.');
    } catch (error) { message('flow-phone-wifi-status', error.message, true); }
  });
  wifiDialog.addEventListener('close', () => {
    wifiRequest++;
    clearWifiCode();
    wifiNetwork.replaceChildren();
    $('flow-phone-wifi-network-field').hidden = true;
  });

  function prompts() {
    return [...$('flow-prompts').querySelectorAll('textarea')].map(element => element.value).filter(value => value.trim());
  }

  function updateSelectionUI() {
    const total = media.length;
    const selectedCount = selectedMedia.size;
    const selectAllCheckbox = $('flow-select-all');
    if (selectAllCheckbox) {
      selectAllCheckbox.checked = total > 0 && selectedCount === total;
      selectAllCheckbox.indeterminate = selectedCount > 0 && selectedCount < total;
    }
    const deleteBtn = $('flow-delete-selected');
    if (deleteBtn) {
      deleteBtn.disabled = selectedCount === 0 || active();
      const label = $('flow-delete-selected-label');
      if (label) label.textContent = selectedCount > 0 ? `Xóa đã chọn (${selectedCount})` : 'Xóa đã chọn';
    }
    const downloadBtn = $('flow-download-selected');
    if (downloadBtn) {
      downloadBtn.classList.toggle('disabled', selectedCount === 0);
      downloadBtn.setAttribute('aria-disabled', String(selectedCount === 0));
    }
    const mergeBtn = $('flow-merge-selected');
    if (mergeBtn) {
      const selectedVideos = [...selectedMedia].filter(id => media.find(m => m.id === id)?.kind === 'video');
      const canMerge = selectedVideos.length >= 2 && !active();
      mergeBtn.disabled = !canMerge;
      const label = $('flow-merge-selected-label');
      if (label) label.textContent = selectedVideos.length >= 2 ? `Gộp video (${selectedVideos.length})` : 'Gộp video';
      mergeBtn.title = canMerge ? `Gộp ${selectedVideos.length} video theo thứ tự đã chọn` : 'Chọn ít nhất 2 video theo thứ tự để gộp';
    }
    const cleanBtn = $('flow-remove-watermark-selected');
    if (cleanBtn) {
      const selectedVideos = [...selectedMedia].filter(id => {
        const m = media.find(item => item.id === id);
        return m?.kind === 'video' && !isCleanedVideo(m);
      });
      const canClean = selectedVideos.length >= 1 && !active() && !watermarkJob;
      cleanBtn.disabled = !canClean;
      const label = $('flow-remove-watermark-selected-label');
      if (label) label.textContent = watermarkJob ? 'Đang xóa logo…' : selectedVideos.length >= 1 ? `Xóa logo (${selectedVideos.length})` : 'Xóa logo';
      cleanBtn.title = canClean ? `Xóa logo cho ${selectedVideos.length} video đã chọn` : 'Chọn ít nhất 1 video chưa xóa logo';
    }
    const upscaleBtn = $('flow-upscale-selected');
    if (upscaleBtn) {
      const selectedVideos = [...selectedMedia].filter(id => {
        const m = media.find(item => item.id === id);
        return m?.kind === 'video' && !isUpscaledVideo(m);
      });
      const canUpscale = selectedVideos.length >= 1 && !active();
      upscaleBtn.disabled = !canUpscale;
      const label = $('flow-upscale-selected-label');
      if (label) label.textContent = selectedVideos.length >= 1 ? `Upscale 1080p (${selectedVideos.length})` : 'Upscale 1080p';
      upscaleBtn.title = canUpscale ? `Upscale Lanczos 1080p cho ${selectedVideos.length} video đã chọn` : 'Chọn ít nhất 1 video chưa upscale 1080p';
    }
    renderWatermarkProgress();
  }

  function updateBadges() {
    const selectedArr = [...selectedMedia];
    for (const card of $('flow-gallery').querySelectorAll('.flow-result')) {
      const id = card.dataset.flowMedia;
      const isSelected = selectedMedia.has(id);
      card.classList.toggle('selected', isSelected);
      const cb = card.querySelector('.flow-selection input');
      if (cb) cb.checked = isSelected;
      const badge = card.querySelector('.flow-select-badge');
      if (badge) {
        const order = selectedArr.indexOf(id) + 1;
        if (order > 0) {
          badge.textContent = String(order);
          badge.classList.add('selected');
          if (badge.parentElement) badge.parentElement.title = `Thứ tự #${order}. Click để bỏ chọn.`;
        } else {
          badge.textContent = '';
          badge.classList.remove('selected');
          if (badge.parentElement) badge.parentElement.title = 'Click để chọn theo thứ tự';
        }
      }
    }
    updateSelectionUI();
  }

  function renderAssetTray() {
    const list = $('flow-tray-list');
    const empty = $('flow-tray-empty');
    const count = $('flow-tray-count');
    if (!list) return;

    if (count) {
      count.hidden = assetTray.length === 0;
      count.textContent = `${assetTray.length} ảnh`;
    }
    if (empty) empty.hidden = assetTray.length > 0;
    list.innerHTML = '';

    for (const item of assetTray) {
      const tile = document.createElement('div');
      tile.className = 'flow-tray-item';
      tile.draggable = true;
      tile.title = item.file.name + ' · Nhấp hoặc kéo thả để gán vào video';

      const img = document.createElement('img');
      img.src = item.url;
      img.alt = item.file.name;

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'flow-tray-del';
      delBtn.title = 'Bỏ khỏi khay';
      delBtn.setAttribute('aria-label', 'Bỏ ảnh khỏi khay');
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', event => {
        event.stopPropagation();
        removeFromAssetTray(item.id);
      });

      tile.addEventListener('dragstart', event => {
        event.dataTransfer.setData('text/plain', JSON.stringify({ type: 'tray-image', id: item.id }));
      });

      tile.append(img, delBtn);
      list.append(tile);
    }
  }

  async function addToAssetTray(files) {
    if (active() || adding) return;
    const incoming = [...files];
    if (!incoming.length) return;
    if (incoming.some(file => !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024)) {
      message('flow-generation-status', 'Chọn PNG/JPG/WebP, tối đa 10 MB mỗi ảnh.', true);
      return;
    }
    for (const file of incoming) {
      assetTray.push({
        id: crypto.randomUUID(),
        file,
        url: URL.createObjectURL(file),
        name: file.name
      });
    }
    renderAssetTray();
    saveDraft();
    controls();
  }

  function removeFromAssetTray(id) {
    const idx = assetTray.findIndex(item => item.id === id);
    if (idx >= 0) {
      URL.revokeObjectURL(assetTray[idx].url);
      assetTray.splice(idx, 1);
      renderAssetTray();
      saveDraft();
      controls();
    }
  }

  function openTrayPicker(target) {
    pickerTarget = target;
    const dialog = $('flow-tray-picker-dialog');
    const grid = $('flow-tray-picker-grid');
    const empty = $('flow-tray-picker-empty');
    const hint = $('flow-tray-picker-hint');
    if (!dialog || !grid) return;

    const isEmpty = assetTray.length === 0;
    if (empty) empty.hidden = !isEmpty;
    if (hint) hint.hidden = isEmpty;
    grid.hidden = isEmpty;
    grid.innerHTML = '';

    if (!isEmpty) {
      for (const item of assetTray) {
        const tile = document.createElement('div');
        tile.className = 'flow-tray-picker-item';
        tile.title = item.file.name;

        const img = document.createElement('img');
        img.src = item.url;
        img.alt = item.file.name;
        tile.append(img);

        tile.addEventListener('click', () => {
          assignImageFromTray(item, pickerTarget);
          dialog.close();
        });

        grid.append(tile);
      }
    }
    dialog.showModal();
  }

  function assignImageFromTray(trayItem, target) {
    if (!target) return;
    const card = videoCards.find(c => c.id === target.cardId);
    if (!card) return;

    const fileClone = {
      id: crypto.randomUUID(),
      file: trayItem.file,
      url: trayItem.url,
      name: trayItem.file.name
    };

    if (target.type === 'slot') {
      if (target.slot === 'start') card.startImage = fileClone;
      else if (target.slot === 'end') card.endImage = fileClone;
    } else if (target.type === 'ref') {
      const cap = model()?.ref_cap ?? 3;
      if (card.references.length >= cap) {
        message('flow-generation-status', `Model chỉ cho phép tối đa ${cap} ảnh tham chiếu.`, true);
        return;
      }
      card.references.push(fileClone);
    }
    renderCardSlots(card);
    saveDraft();
    controls();
  }

  function createCardData(initial = {}) {
    return {
      id: initial.id || crypto.randomUUID(),
      salesIndex: initial.salesIndex,
      prompt: initial.prompt || '',
      mode: initial.mode || 'frames',
      duration: initial.duration !== undefined ? initial.duration : '',
      model: initial.model || '',
      startImage: initial.startImage || null,
      endImage: initial.endImage || null,
      references: initial.references ? [...initial.references] : []
    };
  }

  function validVideoCard(card) {
    return Boolean(card.prompt.trim() && (card.mode !== 'frames' || card.startImage) &&
      (card.mode !== 'reference' || card.references.length));
  }

  function usesApprovedSalesImages(card, context) {
    const references = context?.job.items[card.salesIndex]?.references;
    return card.mode === 'reference' && references?.length === card.references.length &&
      references.every((number, index) => context.imageItems[number - 1]?.filename === card.references[index].file.name);
  }

  function usesSalesVideoQueue(card) {
    if (!salesContext?.savedSettings || !usesApprovedSalesImages(card, salesContext)) return false;
    const { settings, savedSettings } = salesContext;
    return (card.model || settings.model) === savedSettings.model &&
      Number(card.duration || settings.duration) === Number(savedSettings.duration) &&
      settings.aspect === savedSettings.aspect && settings.resolution === savedSettings.resolution;
  }

  function videoNumber(item) {
    const submitted = job?.id === videoSubmission?.id ? videoSubmission?.cards[item.index]?.number : undefined;
    return submitted ?? item.salesVideoIndex ?? item.index + 1;
  }

  function getEffectiveModelForCard(card) {
    const alias = card?.model || $('flow-model')?.value || 'veo-lite';
    return catalog?.['video']?.models.find(m => m.aliases.includes(alias)) || null;
  }

  function getGeneralDurationText() {
    const val = $('flow-duration')?.value;
    return val ? `${val}s` : '8s - Mặc định';
  }

  function populateCardDurations(durSelect, card) {
    const effectiveModel = getEffectiveModelForCard(card);
    const durations = effectiveModel?.durations || [4, 6, 8];
    const genText = getGeneralDurationText();

    durSelect.innerHTML = '';
    const defOpt = document.createElement('option');
    defOpt.value = '';
    defOpt.textContent = `Theo cài đặt chung (${genText})`;
    durSelect.append(defOpt);

    for (const d of durations) {
      const opt = document.createElement('option');
      opt.value = String(d);
      opt.textContent = `${d} giây`;
      durSelect.append(opt);
    }

    if (card.duration && durations.includes(Number(card.duration))) {
      durSelect.value = String(card.duration);
    } else {
      card.duration = '';
      durSelect.value = '';
    }
  }

  function updateAllCardDurationOptions() {
    const container = $('flow-prompts');
    if (!container || $('flow-kind')?.value !== 'video') return;
    const cards = container.querySelectorAll('.flow-video-card');
    cards.forEach(cardEl => {
      const id = cardEl.dataset.cardId;
      const card = videoCards.find(c => c.id === id);
      const durSelect = cardEl.querySelector('.flow-card-duration');
      if (card && durSelect) {
        populateCardDurations(durSelect, card);
      }
    });
  }

  function renderVideoCards() {
    if ($('flow-kind')?.value !== 'video') return;
    const container = $('flow-prompts');
    if (!container) return;
    container.innerHTML = '';

    if (videoCards.length === 0) {
      videoCards.push(createCardData());
    }

    videoCards.forEach((card, index) => {
      const cardEl = createVideoCardElement(card, index);
      container.append(cardEl);
    });

    renumber();
    controls();
  }

  function createVideoCardElement(card, index) {
    const el = document.createElement('div');
    el.className = 'flow-video-card';
    el.dataset.cardId = card.id;

    const header = document.createElement('div');
    header.className = 'flow-card-header';
    header.innerHTML = `
      <div class="flow-card-title-group">
        <span class="flow-card-badge">#${index + 1}</span>
        <strong class="flow-card-title">Video ${index + 1}</strong>
      </div>
      <div class="flow-card-actions">
        <button type="button" class="button secondary flow-card-generate" disabled><svg class="icon" aria-hidden="true"><use href="#i-video" /></svg><span>Tạo video</span></button>
        <button type="button" class="text-link text-button flow-card-clone" title="Nhân bản video này">Sao chép</button>
        <button type="button" class="icon-button flow-card-delete" title="Xóa video này" aria-label="Xóa video"><svg class="icon"><use href="#i-close" /></svg></button>
      </div>
    `;

    const generate = header.querySelector('.flow-card-generate');
    generate.addEventListener('click', () => {
      if (generate.disabled) return;
      if (usesSalesVideoQueue(card)) {
        salesContext.retry(card.salesIndex, card.prompt.trim());
      } else {
        generateOnFlow([card]);
      }
    });

    header.querySelector('.flow-card-clone').addEventListener('click', () => {
      const idx = videoCards.indexOf(card);
      const clone = {
        id: crypto.randomUUID(),
        prompt: card.prompt,
        mode: card.mode,
        duration: card.duration,
        model: card.model,
        startImage: card.startImage ? { ...card.startImage } : null,
        endImage: card.endImage ? { ...card.endImage } : null,
        references: card.references.map(r => ({ ...r, id: crypto.randomUUID() }))
      };
      videoCards.splice(idx + 1, 0, clone);
      renderVideoCards();
      saveDraft();
    });

    header.querySelector('.flow-card-delete').addEventListener('click', () => {
      attemptedVideoCards.delete(card.id);
      if (videoCards.length <= 1) {
        card.prompt = '';
        card.startImage = null;
        card.endImage = null;
        card.references = [];
        renderVideoCards();
        saveDraft();
        return;
      }
      const idx = videoCards.indexOf(card);
      if (idx >= 0) videoCards.splice(idx, 1);
      renderVideoCards();
      saveDraft();
    });

    const modeRow = document.createElement('div');
    modeRow.className = 'flow-card-mode-row';
    const modes = [
      { id: 'frames', label: 'Khung hình' },
      { id: 'reference', label: 'Thành phần' },
      { id: 'text', label: 'Chỉ dùng chữ' }
    ];
    modes.forEach(m => {
      const opt = document.createElement('label');
      opt.className = 'flow-card-mode-option' + (card.mode === m.id ? ' active' : '');
      opt.innerHTML = `<input type="radio" name="mode-${card.id}" value="${m.id}" ${card.mode === m.id ? 'checked' : ''}><span>${m.label}</span>`;
      opt.addEventListener('click', () => {
        if (card.mode === m.id) return;
        card.mode = m.id;
        modeRow.querySelectorAll('.flow-card-mode-option').forEach(o => o.classList.remove('active'));
        opt.classList.add('active');
        renderCardSlots(card);
        saveDraft();
        controls();
      });
      modeRow.append(opt);
    });

    const settingsRow = document.createElement('div');
    settingsRow.className = 'flow-card-settings-row';

    const durWrap = document.createElement('div');
    durWrap.className = 'flow-card-setting';
    durWrap.innerHTML = `<label>Thời lượng:</label>`;
    const durSelect = document.createElement('select');
    durSelect.className = 'flow-card-duration';
    populateCardDurations(durSelect, card);
    durSelect.addEventListener('change', () => {
      card.duration = durSelect.value;
      saveDraft();
      controls();
    });
    durWrap.append(durSelect);

    const modWrap = document.createElement('div');
    modWrap.className = 'flow-card-setting';
    modWrap.innerHTML = `<label>Model:</label>`;
    const modSelect = document.createElement('select');
    modSelect.className = 'flow-card-model';
    const optDef = document.createElement('option');
    optDef.value = '';
    optDef.textContent = 'Theo cài đặt chung';
    modSelect.append(optDef);
    const videoModels = catalog?.['video']?.models || [];
    for (const vm of videoModels) {
      if (!vm.aliases.length) continue;
      const opt = document.createElement('option');
      opt.value = vm.aliases[0];
      opt.textContent = videoLabels[vm.name] || vm.name;
      modSelect.append(opt);
    }
    modSelect.value = card.model || '';
    modSelect.addEventListener('change', () => {
      card.model = modSelect.value;
      populateCardDurations(durSelect, card);
      saveDraft();
      controls();
    });
    modWrap.append(modSelect);
    settingsRow.append(durWrap, modWrap);

    const promptRow = document.createElement('div');
    promptRow.className = 'flow-card-prompt-row';
    const promptBar = document.createElement('div');
    promptBar.className = 'flow-card-prompt-bar';
    const promptLabel = document.createElement('label');
    promptLabel.textContent = 'Nội dung / Chuyển động';
    const promptActions = document.createElement('div');
    promptActions.className = 'flow-card-prompt-actions';
    const wordCount = document.createElement('span');
    wordCount.className = 'flow-card-word-count';
    promptActions.append(wordCount);
    if (salesContext && card.salesIndex !== undefined) {
      const rewrite = document.createElement('button');
      rewrite.type = 'button';
      rewrite.className = 'icon-button flow-card-rewrite-prompt';
      rewrite.title = 'Tạo lại prompt';
      rewrite.setAttribute('aria-label', rewrite.title);
      rewrite.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-redo" /></svg>';
      rewrite.addEventListener('click', () => salesContext?.rewritePrompt(card.salesIndex));
      promptActions.append(rewrite);
    }
    const view = document.createElement('button');
    view.type = 'button';
    view.className = 'icon-button flow-card-view-prompt';
    view.title = 'Xem rõ prompt';
    view.setAttribute('aria-label', view.title);
    view.setAttribute('aria-haspopup', 'dialog');
    view.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-expand" /></svg>';
    view.addEventListener('click', () => {
      const prompt = $('flow-video-prompt-text');
      $('flow-video-prompt-title').textContent = `Prompt Video ${videoCards.indexOf(card) + 1}`;
      prompt.textContent = card.prompt;
      $('flow-video-prompt-dialog').showModal();
      prompt.scrollTop = 0;
    });
    promptActions.append(view);
    promptBar.append(promptLabel, promptActions);

    const textarea = document.createElement('textarea');
    textarea.id = 'flow-video-prompt-' + card.id;
    promptLabel.htmlFor = textarea.id;
    textarea.className = 'flow-card-prompt';
    textarea.rows = 3;
    textarea.placeholder = 'Mô tả nội dung, hành động, góc máy hoặc chuyển động cho video này…';
    textarea.value = card.prompt || '';
    const updatePromptTools = () => {
      const words = videoDialogueWordCount(card.prompt);
      wordCount.textContent = words ? `${words} từ` : '';
      view.disabled = !card.prompt.trim();
    };
    updatePromptTools();
    textarea.addEventListener('input', () => {
      card.prompt = textarea.value;
      updatePromptTools();
      controls();
      saveDraft();
    });
    promptRow.append(promptBar, textarea);

    const slots = document.createElement('div');
    slots.className = 'flow-card-slots';
    slots.id = 'flow-slots-' + card.id;

    el.append(header, modeRow, settingsRow, promptRow, slots);
    setTimeout(() => renderCardSlots(card), 0);
    return el;
  }

  function renderCardSlots(card) {
    const slots = $('flow-slots-' + card.id);
    if (!slots) return;
    slots.innerHTML = '';

    if (card.mode === 'frames') {
      const grid = document.createElement('div');
      grid.className = 'flow-frame-slots';
      grid.append(createFrameSlotElement(card, 'startImage', 'Ảnh đầu', 'Bắt buộc'));
      grid.append(createFrameSlotElement(card, 'endImage', 'Ảnh cuối', 'Tùy chọn'));
      slots.append(grid);
    } else if (card.mode === 'reference') {
      slots.append(createRefSlotElement(card));
    } else if (card.mode === 'text') {
      const note = document.createElement('div');
      note.className = 'flow-text-mode-note';
      note.textContent = 'Chỉ tạo video từ mô tả prompt, không sử dụng ảnh tham chiếu.';
      slots.append(note);
    }
  }

  function createFrameSlotElement(card, key, title, note) {
    const box = document.createElement('div');
    box.className = 'flow-slot-box' + (card[key] ? ' has-image' : '');

    box.addEventListener('dragover', e => { e.preventDefault(); box.classList.add('drag-over'); });
    box.addEventListener('dragleave', () => box.classList.remove('drag-over'));
    box.addEventListener('drop', e => {
      e.preventDefault();
      box.classList.remove('drag-over');
      const textData = e.dataTransfer.getData('text/plain');
      if (textData) {
        try {
          const parsed = JSON.parse(textData);
          if (parsed.type === 'tray-image') {
            const trayItem = assetTray.find(it => it.id === parsed.id);
            if (trayItem) {
              card[key] = { id: crypto.randomUUID(), file: trayItem.file, url: trayItem.url, name: trayItem.file.name };
              renderCardSlots(card);
              saveDraft();
              controls();
              return;
            }
          }
        } catch {}
      }
      if (e.dataTransfer.files?.length) {
        const file = e.dataTransfer.files[0];
        if (['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
          card[key] = { id: crypto.randomUUID(), file, url: URL.createObjectURL(file), name: file.name };
          renderCardSlots(card);
          saveDraft();
          controls();
        }
      }
    });

    const header = document.createElement('div');
    header.className = 'flow-slot-header';
    header.innerHTML = `<span>${title} <span class="muted">(${note})</span></span>`;

    const body = document.createElement('div');
    body.className = 'flow-slot-body';

    if (card[key]) {
      const thumb = document.createElement('div');
      thumb.className = 'flow-slot-thumb-container';
      const img = document.createElement('img');
      img.src = card[key].url;
      img.alt = card[key].name;

      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'flow-slot-clear';
      clearBtn.title = 'Bỏ ảnh';
      clearBtn.textContent = '✕';
      clearBtn.addEventListener('click', () => {
        card[key] = null;
        renderCardSlots(card);
        saveDraft();
        controls();
      });

      thumb.append(img, clearBtn);
      const nameSpan = document.createElement('span');
      nameSpan.className = 'flow-slot-name';
      nameSpan.textContent = card[key].name;
      nameSpan.title = card[key].name;

      body.append(thumb, nameSpan);
    } else {
      const btns = document.createElement('div');
      btns.className = 'flow-slot-btns';

      const trayBtn = document.createElement('button');
      trayBtn.type = 'button';
      trayBtn.className = 'button secondary small-btn';
      trayBtn.textContent = '+ Từ khay';
      trayBtn.addEventListener('click', () => {
        openTrayPicker({ type: 'slot', cardId: card.id, slot: key === 'startImage' ? 'start' : 'end' });
      });

      const gptBtn = document.createElement('button');
      gptBtn.type = 'button';
      gptBtn.className = 'button secondary small-btn';
      gptBtn.innerHTML = '<img class="provider-icon flow-gpt-btn-icon" src="/assets/gpt.png" alt="">+ Ảnh GPT';
      gptBtn.addEventListener('click', () => {
        pickerTarget = { type: 'slot', cardId: card.id, slot: key === 'startImage' ? 'start' : 'end' };
        openGptPickerDialog();
      });

      const uploadBtn = document.createElement('button');
      uploadBtn.type = 'button';
      uploadBtn.className = 'button secondary small-btn';
      uploadBtn.textContent = '+ Tải ảnh';
      const fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = 'image/png,image/jpeg,image/webp';
      fileInput.hidden = true;
      fileInput.addEventListener('change', () => {
        if (fileInput.files?.length) {
          const file = fileInput.files[0];
          card[key] = { id: crypto.randomUUID(), file, url: URL.createObjectURL(file), name: file.name };
          renderCardSlots(card);
          saveDraft();
          controls();
        }
      });
      uploadBtn.addEventListener('click', () => fileInput.click());

      btns.append(trayBtn, gptBtn, uploadBtn, fileInput);
      body.append(btns);
    }

    box.append(header, body);
    return box;
  }

  function createRefSlotElement(card) {
    const box = document.createElement('div');
    const cap = model()?.ref_cap ?? 3;
    box.className = 'flow-ref-slots' + (card.references.length ? ' has-refs' : '');

    box.addEventListener('dragover', e => { e.preventDefault(); box.classList.add('drag-over'); });
    box.addEventListener('dragleave', () => box.classList.remove('drag-over'));
    box.addEventListener('drop', e => {
      e.preventDefault();
      box.classList.remove('drag-over');
      const textData = e.dataTransfer.getData('text/plain');
      if (textData) {
        try {
          const parsed = JSON.parse(textData);
          if (parsed.type === 'tray-image') {
            const trayItem = assetTray.find(it => it.id === parsed.id);
            if (trayItem && card.references.length < cap) {
              card.references.push({ id: crypto.randomUUID(), file: trayItem.file, url: trayItem.url, name: trayItem.file.name });
              renderCardSlots(card);
              saveDraft();
              controls();
              return;
            }
          }
        } catch {}
      }
      if (e.dataTransfer.files?.length) {
        for (const file of e.dataTransfer.files) {
          if (card.references.length >= cap) break;
          if (['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
            card.references.push({ id: crypto.randomUUID(), file, url: URL.createObjectURL(file), name: file.name });
          }
        }
        renderCardSlots(card);
        saveDraft();
        controls();
      }
    });

    const header = document.createElement('div');
    header.className = 'flow-slot-header';
    header.innerHTML = `<span>Ảnh tham chiếu <span class="muted">(Đã chọn ${card.references.length}/${cap} ảnh)</span></span>`;

    const tray = document.createElement('div');
    tray.className = 'flow-ref-tray';

    card.references.forEach((ref, rIdx) => {
      const item = document.createElement('div');
      item.className = 'flow-ref-item';
      item.title = ref.name;

      const img = document.createElement('img');
      img.src = ref.url;
      img.alt = ref.name;

      const badge = document.createElement('span');
      badge.className = 'flow-ref-badge';
      badge.textContent = '#' + (rIdx + 1);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'flow-ref-del';
      delBtn.title = 'Bỏ ảnh';
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', () => {
        card.references.splice(rIdx, 1);
        renderCardSlots(card);
        saveDraft();
        controls();
      });

      item.append(img, badge, delBtn);
      tray.append(item);
    });

    const btns = document.createElement('div');
    btns.className = 'flow-slot-btns';

    if (card.references.length < cap) {
      const trayBtn = document.createElement('button');
      trayBtn.type = 'button';
      trayBtn.className = 'button secondary small-btn';
      trayBtn.textContent = '+ Từ khay';
      trayBtn.addEventListener('click', () => {
        openTrayPicker({ type: 'ref', cardId: card.id });
      });

      const gptBtn = document.createElement('button');
      gptBtn.type = 'button';
      gptBtn.className = 'button secondary small-btn';
      gptBtn.innerHTML = '<img class="provider-icon flow-gpt-btn-icon" src="/assets/gpt.png" alt="">+ Ảnh GPT';
      gptBtn.addEventListener('click', () => {
        pickerTarget = { type: 'ref', cardId: card.id };
        openGptPickerDialog();
      });

      const uploadBtn = document.createElement('button');
      uploadBtn.type = 'button';
      uploadBtn.className = 'button secondary small-btn';
      uploadBtn.textContent = '+ Tải ảnh';
      const fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = 'image/png,image/jpeg,image/webp';
      fileInput.multiple = true;
      fileInput.hidden = true;
      fileInput.addEventListener('change', () => {
        if (fileInput.files?.length) {
          for (const file of fileInput.files) {
            if (card.references.length >= cap) break;
            card.references.push({ id: crypto.randomUUID(), file, url: URL.createObjectURL(file), name: file.name });
          }
          renderCardSlots(card);
          saveDraft();
          controls();
        }
      });
      uploadBtn.addEventListener('click', () => fileInput.click());

      btns.append(trayBtn, gptBtn, uploadBtn, fileInput);
    }

    box.append(header, tray, btns);
    return box;
  }

  function controls() {
    const isVideo = $('flow-kind')?.value === 'video';
    let valid = false;

    if (isVideo) {
      valid = videoCards.length > 0 && videoCards.every(validVideoCard);
    } else {
      try { validatePrompts(prompts()); valid = true; } catch { }
      const activeRefs = getSelectedRefs();
      const countOK = activeRefs.length <= (model()?.ref_cap ?? 0);
      valid = valid && countOK;
    }

    const accountId = salesContext?.settings.accountId ?? $('flow-generation-account').value;
    const selected = accounts.find(account => account.id === accountId);
    const automatic = accountId === 'auto', available = accounts.filter(account => account.autoReady).length;
    const accountOK = automatic ? available > 0 : selected?.enabled && !selected.busy && selected.runtime?.state !== 'logging_in' && ['ready', 'empty', 'unknown_credits'].includes(selected.status);

    $('flow-account-hint').textContent = automatic
      ? `Xoay vòng ${available} tài khoản dùng được theo thứ tự từ trên xuống, tiếp tục ở đợt sau. Hồ sơ thiếu credit hoặc chạm hạn mức nghỉ đến giờ làm mới.`
      : 'Mỗi đợt dùng đúng tài khoản đã chọn.';

    const locked = active() || adding || uploadingVideo;
    const canGenerate = !locked && catalog && model() && accountOK;
    $('flow-generate').disabled = !canGenerate || !valid;
    $('flow-stop').hidden = !active() || Boolean(salesContext && job === salesContext.job);
    $('flow-stop').disabled = starting;
    updateFlowProjectActions();
    $('flow-project-add').hidden = Boolean(salesContext);
    $('flow-project').disabled = Boolean(salesContext);
    for (const button of $('flow-job-items').querySelectorAll('.flow-video-upload')) button.disabled = locked;

    for (const id of ['flow-generation-account', 'flow-kind', 'flow-model', 'flow-aspect', 'flow-duration', 'flow-count', 'flow-mode', 'flow-add-video', 'flow-add-prompt']) {
      if ($(id)) $(id).disabled = active() || adding;
    }
    const promptList = $('flow-prompts');
    for (const element of promptList.querySelectorAll('textarea,button:not(.flow-card-view-prompt,.flow-card-generate),select,input')) {
      element.disabled = active() || (element.classList.contains('flow-card-rewrite-prompt') && !salesContext?.canRewrite);
    }
    if (isVideo) promptList.querySelectorAll('.flow-card-generate').forEach((button, index) => {
      const card = videoCards[index];
      const previous = salesContext?.job.items[card.salesIndex];
      const attempted = attemptedVideoCards.has(card.id) || previous?.media || previous?.attempts?.length ||
        ['success', 'error', 'cancelled', 'interrupted'].includes(previous?.status);
      const label = attempted ? 'Tạo lại video' : 'Tạo video';
      button.querySelector('span').textContent = label;
      button.querySelector('use').setAttribute('href', attempted ? '#i-redo' : '#i-video');
      button.setAttribute('aria-label', `${label} ${index + 1}`);
      button.disabled = locked || !validVideoCard(card) || (!usesSalesVideoQueue(card) && !canGenerate);
    });

    const count = isVideo ? videoCards.length : prompts().length;
    if ($('flow-prompt-count')) {
      $('flow-prompt-count').textContent = isVideo ? `${count} video` : `${count} prompt${valid ? ' hợp lệ' : ''}`;
    }
    const generateLabel = $('flow-generate-label');
    const labelText = active()
      ? salesContext?.writingPrompt || 'Đang tạo trên Flow…'
      : isVideo
        ? `Tạo ${count || 1} video trên Flow`
        : `Tạo ${count || 1} ảnh trên Flow`;
    if (generateLabel) generateLabel.textContent = labelText;
    else $('flow-generate').textContent = labelText;

    const progress = $('flow-job-progress');
    if (progress) {
      progress.hidden = !active() || Boolean(salesContext?.writingPrompt);
      const item = job?.kind === 'video' && job.items.find(item => item.status === 'running');
      const percent = item?.percent;
      const known = typeof percent === 'number' && Number.isFinite(percent) && percent >= 0 && percent <= 100;
      progress.classList.toggle('has-percent', known);
      progress.setAttribute('role', 'progressbar');
      progress.setAttribute('aria-valuemin', '0'); progress.setAttribute('aria-valuemax', '100');
      progress.setAttribute('aria-label', known ? `Video ${videoNumber(item)} · Flow ${percent}%` : 'Đang xử lý Flow');
      if (known) progress.setAttribute('aria-valuenow', String(percent)); else progress.removeAttribute('aria-valuenow');
      progress.firstElementChild.style.width = known ? `${percent}%` : '';
    }
    updateSelectionUI();
  }

  function addPrompt(text = '') {
    if ($('flow-prompts').children.length >= 50) return;
    const card = document.createElement('div'), bar = document.createElement('div'), label = document.createElement('label'), length = document.createElement('span'), remove = document.createElement('button'), textarea = document.createElement('textarea');
    card.className = 'prompt-card flow-prompt';
    bar.className = 'section-line';
    length.className = 'prompt-length muted';
    length.textContent = text ? `${text.length} ký tự` : '';
    textarea.className = 'prompt-input';
    textarea.id = 'flow-prompt-' + crypto.randomUUID();
    textarea.rows = 6;
    textarea.maxLength = 100000;
    textarea.value = text;
    textarea.placeholder = 'Một prompt đầy đủ; có thể gồm nhiều đoạn…';
    label.htmlFor = textarea.id;

    remove.type = 'button';
    remove.className = 'text-link text-button remove-prompt';
    remove.title = 'Bỏ ô prompt này';
    remove.setAttribute('aria-label', 'Bỏ ô prompt này');
    remove.innerHTML = '<svg class="icon"><use href="#i-close" /></svg><span class="remove-text">Bỏ</span>';
    remove.addEventListener('click', () => {
      card.remove();
      if (!$('flow-prompts').children.length) addPrompt();
      renumber();
      controls();
      saveDraft();
    });

    textarea.addEventListener('input', () => {
      length.textContent = textarea.value ? `${textarea.value.length} ký tự` : '';
      controls();
      saveDraft();
    });

    bar.append(label, length, remove);
    card.append(bar, textarea);
    $('flow-prompts').append(card);
    renumber();
    controls();
  }

  function renumber() {
    if ($('flow-kind')?.value === 'video') {
      const cards = $('flow-prompts')?.querySelectorAll('.flow-video-card') || [];
      cards.forEach((cardEl, idx) => {
        const badge = cardEl.querySelector('.flow-card-badge');
        const title = cardEl.querySelector('.flow-card-title');
        if (badge) badge.textContent = `#${idx + 1}`;
        if (title) title.textContent = `Video ${idx + 1}`;
      });
      if ($('flow-prompt-count')) $('flow-prompt-count').textContent = `${videoCards.length} video`;
    } else {
      [...$('flow-prompts').children].forEach((card, index) => {
        const label = card.querySelector('label');
        if (label) label.textContent = 'Prompt ' + (index + 1);
      });
      if ($('flow-prompt-count')) $('flow-prompt-count').textContent = `${prompts().length} prompt`;
    }
  }

  function settings(changeKind = false, preferred = {}) {
    if (!catalog) return;
    const kind = $('flow-kind').value;
    const group = catalog[kind];
    if (!group) return;
    const saved = loadSavedSettings();

    if (changeKind || !$('flow-model').options.length) {
      $('flow-model').replaceChildren(...group.models.filter(item => item.aliases.length).map(item => {
        const option = document.createElement('option');
        option.value = item.aliases[0];
        option.textContent = kind === 'image'
          ? item.label.replace(' (labs last showed Nano Banana 2)', '')
          : (videoLabels[item.name] || item.name);
        return option;
      }));

      const desiredModel = preferred.model || (saved.kind === kind ? saved.model : null);
      if (desiredModel && [...$('flow-model').options].some(opt => opt.value === desiredModel)) {
        $('flow-model').value = desiredModel;
      } else {
        $('flow-model').value = kind === 'image'
          ? (group.models.find(item => item.default)?.aliases[0] || 'nano2')
          : 'veo-lite';
      }

      $('flow-aspect').replaceChildren(...group.aspects.map(item => {
        const option = document.createElement('option');
        option.value = option.textContent = item.ratio;
        return option;
      }));

      const desiredAspect = preferred.aspect || (saved.kind === kind ? saved.aspect : null);
      if (desiredAspect && [...$('flow-aspect').options].some(opt => opt.value === desiredAspect)) {
        $('flow-aspect').value = desiredAspect;
      } else {
        $('flow-aspect').value = '9:16';
      }
    } else {
      if (preferred.model && [...$('flow-model').options].some(opt => opt.value === preferred.model)) {
        $('flow-model').value = preferred.model;
      }
      if (preferred.aspect && [...$('flow-aspect').options].some(opt => opt.value === preferred.aspect)) {
        $('flow-aspect').value = preferred.aspect;
      }
    }

    const chosen = model();
    const oldDuration = preferred.duration !== undefined
      ? preferred.duration
      : ($('flow-duration').value || (saved.kind === kind ? saved.duration : ''));
    $('flow-duration').replaceChildren();
    const auto = document.createElement('option');
    auto.value = '';
    auto.textContent = 'Mặc định trên Flow (8s)';
    $('flow-duration').append(auto);

    for (const seconds of chosen?.durations ?? []) {
      const option = document.createElement('option');
      option.value = String(seconds);
      option.textContent = seconds + ' giây';
      $('flow-duration').append(option);
    }

    if ([...$('flow-duration').options].some(option => option.value === String(oldDuration))) {
      $('flow-duration').value = String(oldDuration);
    } else {
      $('flow-duration').value = '';
    }

    if (preferred.count && [...$('flow-count').options].some(opt => opt.value === String(preferred.count))) {
      $('flow-count').value = String(preferred.count);
    }

    const isVideo = kind === 'video';
    $('flow-mode-field').hidden = true;
    $('flow-duration-field').hidden = !isVideo;
    $('flow-count-field').hidden = isVideo;
    $('flow-reference-box').hidden = isVideo;
    $('flow-frame-box').hidden = true;
    if ($('flow-asset-tray-panel')) $('flow-asset-tray-panel').hidden = !isVideo;
    if ($('flow-add-video')) $('flow-add-video').hidden = !isVideo;
    if ($('flow-add-prompt')) $('flow-add-prompt').hidden = isVideo;
    if ($('flow-list-title')) $('flow-list-title').textContent = isVideo ? 'Danh sách Video tạo hàng loạt' : 'Prompt tạo ảnh Flow';
    if ($('flow-list-hint')) $('flow-list-hint').textContent = isVideo
      ? 'Bạn có thể tạo riêng từng video hoặc chạy cả danh sách theo thứ tự.'
      : 'Mỗi ô tạo một ảnh. Bạn có thể viết dài và xuống dòng trong cùng một ô.';

    if (changeKind) {
      if (isVideo) {
        if (!videoCards.length) videoCards = [createCardData()];
        renderVideoCards();
      } else {
        $('flow-prompts').replaceChildren();
        addPrompt();
        renderRefs();
      }
    }

    if (chosen) {
      const parts = [];
      parts.push(`Tối đa ${chosen.ref_cap} ảnh tham chiếu`);
      if (kind === 'video') {
        const durationList = chosen.durations?.join(', ') || '4, 6, 8';
        parts.push(`Thời lượng hỗ trợ: ${durationList}s`);
        if (chosen.name.startsWith('veo')) {
          parts.push('Muốn video 10s–15s: hãy chọn Omni 1.2 Flash');
        }
        if (chosen.name === 'omni_1_2_flash') {
          parts.push('Ảnh cuối I2V tối đa 10s');
        }
      }
      if (chosen.retires_on) {
        parts.push(`Flow dự kiến ngừng model ngày ${chosen.retires_on}`);
      }
      $('flow-model-hint').textContent = parts.join(' · ') + '.';
    } else {
      $('flow-model-hint').textContent = '';
    }

    if (chosen && selectedRefIds.length > chosen.ref_cap) {
      selectedRefIds = selectedRefIds.slice(0, chosen.ref_cap);
    }

    persistSettings();
    controls();
  }

  function renderRefs() {
    const hasRefs = refs.length > 0;
    selectedRefIds = selectedRefIds.filter(id => refs.some(item => item.id === id));
    const activeRefs = getSelectedRefs();

    $('flow-reference-box').classList.toggle('has-images', hasRefs);
    $('flow-reference-box').classList.toggle('single-image', refs.length === 1);
    if ($('flow-reference-empty')) $('flow-reference-empty').hidden = hasRefs;
    if ($('flow-choose-references')) $('flow-choose-references').hidden = !hasRefs;
    if ($('flow-choose-from-gpt-top')) $('flow-choose-from-gpt-top').hidden = !hasRefs;
    if ($('flow-reference-count')) {
      $('flow-reference-count').hidden = !hasRefs;
      if (activeRefs.length === refs.length && refs.length > 0) {
        $('flow-reference-count').textContent = `${refs.length} ảnh`;
      } else {
        $('flow-reference-count').textContent = `Đã chọn ${activeRefs.length}/${refs.length} ảnh`;
      }
    }
    if ($('flow-reference-paste-hint')) $('flow-reference-paste-hint').hidden = !hasRefs;
    if ($('flow-reference-hint')) $('flow-reference-hint').hidden = hasRefs;

    const thumbnail = (item, remove, isFrame = false) => {
      const tile = document.createElement('div'), image = document.createElement('img'), caption = document.createElement('span'), button = document.createElement('button');
      tile.className = isFrame ? 'flow-reference' : 'reference-card flow-reference';
      image.src = item.url;
      image.alt = item.file.name;
      caption.textContent = item.file.name;
      caption.title = item.file.name;

      if (!isFrame) {
        const selectBadge = document.createElement('button');
        selectBadge.type = 'button';
        selectBadge.className = 'flow-ref-select';

        const order = selectedRefIds.indexOf(item.id) + 1;
        if (order > 0) {
          tile.classList.add('selected');
          selectBadge.classList.add('selected');
          selectBadge.textContent = String(order);
          selectBadge.title = `Thứ tự tham chiếu #${order}. Click để bỏ chọn.`;
          selectBadge.setAttribute('aria-label', `Ảnh tham chiếu thứ ${order}`);
        } else {
          tile.classList.remove('selected');
          selectBadge.classList.remove('selected');
          selectBadge.textContent = '';
          selectBadge.title = 'Click để chọn làm ảnh tham chiếu';
          selectBadge.setAttribute('aria-label', 'Chọn làm ảnh tham chiếu');
        }

        const toggle = () => {
          if (active() || adding) return;
          const idx = selectedRefIds.indexOf(item.id);
          if (idx >= 0) {
            selectedRefIds.splice(idx, 1);
          } else {
            const cap = model()?.ref_cap ?? 3;
            if (selectedRefIds.length >= cap) {
              message('flow-generation-status', `Model đã chọn chỉ cho phép tối đa ${cap} ảnh tham chiếu. Hãy bỏ chọn bớt ảnh trước.`, true);
              return;
            }
            selectedRefIds.push(item.id);
          }
          if ($('flow-kind').value === 'video' && $('flow-mode').value !== 'frames') {
            $('flow-mode').value = selectedRefIds.length > 0 ? 'reference' : 'text';
          }
          renderRefs();
          saveDraft();
          controls();
        };

        selectBadge.addEventListener('click', event => {
          event.stopPropagation();
          toggle();
        });

        image.addEventListener('click', event => {
          event.stopPropagation();
          toggle();
        });

        tile.append(selectBadge);
      }

      button.type = 'button';
      button.className = 'icon-button';
      button.innerHTML = '<svg class="icon"><use href="#i-close" /></svg>';
      button.setAttribute('aria-label', 'Bỏ ' + item.file.name);
      button.addEventListener('click', event => {
        event.stopPropagation();
        remove();
      });

      tile.append(image, caption, button);
      return tile;
    };

    $('flow-reference-list').replaceChildren(...refs.map(item => thumbnail(item, () => {
      URL.revokeObjectURL(item.url);
      const index = refs.indexOf(item);
      if (index >= 0) refs.splice(index, 1);
      const selIdx = selectedRefIds.indexOf(item.id);
      if (selIdx >= 0) selectedRefIds.splice(selIdx, 1);
      if (selectedRefIds.length === 0 && $('flow-kind').value === 'video' && $('flow-mode').value === 'reference') {
        $('flow-mode').value = 'text';
      }
      renderRefs();
      saveDraft();
    })));

    for (const key of ['start', 'end']) {
      const item = frames[key];
      $('flow-frame-' + key).replaceChildren(...item ? [thumbnail(item, () => {
        URL.revokeObjectURL(item.url);
        frames[key] = null;
        renderRefs();
        saveDraft();
      }, true)] : []);
    }
    controls();
  }

  async function addImages(files, target) {
    if (active() || adding) return;
    adding = true;
    controls();
    try {
      const incoming = [...files];
      if (!incoming.length) return;
      if (incoming.some(file => !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024)) {
        throw new Error('Chọn PNG/JPG/WebP, tối đa 10 MB mỗi ảnh.');
      }
      if (target) {
        if (incoming.length !== 1) throw new Error('Mỗi ô ảnh đầu/cuối dùng một ảnh.');
        if (frames[target]) URL.revokeObjectURL(frames[target].url);
        frames[target] = { file: incoming[0], url: URL.createObjectURL(incoming[0]) };
      } else {
        if (refs.length + incoming.length > 30) {
          throw new Error('Danh sách lưu tối đa 30 ảnh tham chiếu.');
        }
        const newItems = incoming.map(file => ({
          id: crypto.randomUUID(),
          file,
          url: URL.createObjectURL(file)
        }));
        refs.push(...newItems);

        const cap = model()?.ref_cap ?? 3;
        for (const item of newItems) {
          if (selectedRefIds.length < cap && !selectedRefIds.includes(item.id)) {
            selectedRefIds.push(item.id);
          }
        }

        if ($('flow-kind').value === 'video' && $('flow-mode').value !== 'frames' && selectedRefIds.length > 0) {
          $('flow-mode').value = 'reference';
        }
      }
      renderRefs();
      message('flow-generation-status');
      saveDraft();
    } catch (error) {
      message('flow-generation-status', error.message, true);
    } finally {
      adding = false;
      $('flow-reference-input').value = $('flow-frame-input').value = '';
      controls();
    }
  }

  function saveDraft() {
    drafts.set(projectId, {
      videoCards: videoCards.map(c => ({
        id: c.id,
        salesIndex: c.salesIndex,
        prompt: c.prompt,
        mode: c.mode,
        duration: c.duration,
        model: c.model,
        startImage: c.startImage,
        endImage: c.endImage,
        references: c.references
      })),
      assetTray: [...assetTray],
      prompts: [...$('flow-prompts').querySelectorAll('textarea')].map(element => element.value),
      kind: $('flow-kind').value,
      model: $('flow-model').value,
      aspect: $('flow-aspect').value,
      duration: $('flow-duration').value,
      mode: $('flow-mode').value,
      count: $('flow-count').value,
      refs,
      selectedRefIds,
      frames
    });
    persistSettings();
  }

  async function selectProject(id, incomingDraft, remember = true) {
    const previousWasSales = salesDraftKeys.has(projectId);
    if (initialized) saveDraft();
    initialized = true;
    projectId = id;
    if (remember) localStorage.setItem('studio-flow-project', id);
    if ($('flow-project')) $('flow-project').value = id;
    if (location.hash.startsWith('#/veo3')) {
      const targetHash = id === 'default' ? '#/veo3' : '#/veo3/' + id;
      if (location.hash !== targetHash) history.replaceState(null, '', targetHash);
    }
    const currentProj = projects.find(p => p.id === id);
    if ($('workspace-label') && document.body.dataset.page === 'flow') {
      $('workspace-label').textContent = currentProj?.name || 'Dự án mặc định';
      $('workspace-label').hidden = false;
    }
    renderProjects();
    closePreview();
    for (const value of cache.values()) URL.revokeObjectURL(value.url);
    cache.clear();
    selectedMedia.clear();
    media = [];
    renderGallery();

    const saved = loadSavedSettings();
    const draft = incomingDraft ?? drafts.get(id);
    refs = draft?.refs || [];
    refs.forEach(item => { item.id ??= crypto.randomUUID(); });
    selectedRefIds = Array.isArray(draft?.selectedRefIds)
      ? draft.selectedRefIds.filter(selId => refs.some(r => r.id === selId))
      : refs.slice(0, model()?.ref_cap ?? 3).map(r => r.id);
    frames = draft?.frames || { start: null, end: null };

    assetTray = draft?.assetTray || (remember && !previousWasSales ? assetTray : []);
    renderAssetTray();

    const kind = draft?.kind || saved.kind || 'video';
    const mode = draft?.mode || saved.mode || 'text';
    if (remember && previousWasSales) {
      const account = $('flow-generation-account');
      account.value = [...account.options].some(option => option.value === saved.accountId) ? saved.accountId : 'auto';
    }
    $('flow-kind').value = kind;
    $('flow-mode').value = mode;

    const targetModel = draft?.model || (saved.kind === kind ? saved.model : null);
    const targetAspect = draft?.aspect || (saved.kind === kind ? saved.aspect : null);
    const targetDuration = draft?.duration !== undefined ? draft.duration : (saved.kind === kind ? saved.duration : '');
    const targetCount = draft?.count || (saved.kind === kind ? saved.count : '1');

    settings(true, {
      model: targetModel,
      aspect: targetAspect,
      duration: targetDuration,
      count: targetCount
    });

    if (kind === 'video') {
      if (draft?.videoCards && draft.videoCards.length) {
        videoCards = draft.videoCards.map(c => createCardData(c));
      } else {
        videoCards = [createCardData()];
      }
      renderVideoCards();
    } else {
      $('flow-prompts').replaceChildren();
      for (const text of draft?.prompts || ['']) addPrompt(text);
      renderRefs();
    }
    visible = 24;
    await refreshGallery();
    controls();
  }

  function renderProjects() {
    if ($('flow-project')) {
      const choices = salesContext ? [{ id: salesContext.job.projectId, name: salesContext.name }] : projects;
      $('flow-project').replaceChildren(...choices.map(project => {
        const option = document.createElement('option');
        option.value = project.id;
        option.textContent = project.name;
        return option;
      }));
      $('flow-project').value = projectId;
    }

    const flowList = $('flow-project-list');
    if (flowList) {
      flowList.replaceChildren(...projects.map(project => {
        const row = document.createElement('div');
        row.className = 'project-entry';
        const link = document.createElement('a');
        link.className = 'subnav-item project-link';
        link.href = project.id === 'default' ? '#/veo3' : '#/veo3/' + project.id;
        link.dataset.flowProjectId = project.id;
        link.textContent = project.name;
        link.title = project.name;
        const isActive = project.id === projectId && (location.hash.startsWith('#/veo3') || document.body.dataset.page === 'flow');
        link.classList.toggle('active', isActive);
        if (isActive) link.setAttribute('aria-current', 'page');
        link.addEventListener('click', event => {
          event.preventDefault();
          selectProject(project.id);
          location.hash = project.id === 'default' ? '#/veo3' : '#/veo3/' + project.id;
        });
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'icon-button delete-project-button flow-delete-project-button';
        remove.dataset.flowDeleteProjectId = project.id;
        if (project.id !== 'default') {
          remove.dataset.deleteLabel = 'Xóa dự án ' + project.name;
          remove.addEventListener('click', event => {
            event.stopPropagation();
            askDeleteProject(project.id, project.name);
          });
        }
        updateProjectAction(remove, flowProjectStatus(project.id));
        row.append(link, remove);
        return row;
      }));
    }

    const current = projects.find(p => p.id === projectId);
    if ($('workspace-label') && document.body.dataset.page === 'flow') {
      $('workspace-label').textContent = current?.name || 'Dự án mặc định';
      $('workspace-label').hidden = false;
    }
  }

  async function refreshGallery() {
    const generation = ++version, id = projectId;
    try {
      const result = await api('/api/flow/media?project=' + id);
      if (generation !== version || id !== projectId) return;
      media = result.media;
      for (const selectedId of selectedMedia) {
        if (!media.some(m => m.id === selectedId)) selectedMedia.delete(selectedId);
      }
      renderGallery();
    } catch (error) {
      message('flow-media-status', error.message, true);
    }
  }

  function getUpscaleSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem('phomax_upscale_settings') || '{}');
      // Replace the old defaults, but keep sliders the user actually customized.
      if (saved.profile !== UPSCALE_PROFILE) {
        const oldDefaults = saved.profile === 'natural-detail-v2'
          ? { cas: 0.45, contrast: 1.02, saturation: 1.04, brightness: 0 }
          : { cas: 0.35, contrast: 1.06, saturation: 1.05, brightness: 0.01 };
        for (const key of Object.keys(oldDefaults)) {
          if (saved[key] === oldDefaults[key]) delete saved[key];
        }
      }
      return {
        cas: typeof saved.cas === 'number' ? saved.cas : DEFAULT_UPSCALE_SETTINGS.cas,
        contrast: typeof saved.contrast === 'number' ? saved.contrast : DEFAULT_UPSCALE_SETTINGS.contrast,
        saturation: typeof saved.saturation === 'number' ? saved.saturation : DEFAULT_UPSCALE_SETTINGS.saturation,
        brightness: typeof saved.brightness === 'number' ? saved.brightness : DEFAULT_UPSCALE_SETTINGS.brightness,
      };
    } catch {
      return { ...DEFAULT_UPSCALE_SETTINGS };
    }
  }

  function saveUpscaleSettings(settings) {
    try {
      localStorage.setItem('phomax_upscale_settings', JSON.stringify({ ...settings, profile: UPSCALE_PROFILE }));
    } catch { }
  }

  let pendingUpscaleMediaIds = [];
  function openUpscaleDialog(mediaIds = []) {
    pendingUpscaleMediaIds = mediaIds;
    const settings = getUpscaleSettings();
    const dialog = $('flow-upscale-dialog');
    if (!dialog) {
      if (mediaIds.length) runUpscale(mediaIds, settings);
      return;
    }
    const casInput = $('flow-upscale-cas');
    const contrastInput = $('flow-upscale-contrast');
    const saturationInput = $('flow-upscale-saturation');
    const brightnessInput = $('flow-upscale-brightness');

    if (casInput) casInput.value = settings.cas;
    if ($('flow-upscale-cas-val')) $('flow-upscale-cas-val').textContent = settings.cas.toFixed(2);
    if (contrastInput) contrastInput.value = settings.contrast;
    if ($('flow-upscale-contrast-val')) $('flow-upscale-contrast-val').textContent = settings.contrast.toFixed(3);
    if (saturationInput) saturationInput.value = settings.saturation;
    if ($('flow-upscale-saturation-val')) $('flow-upscale-saturation-val').textContent = settings.saturation.toFixed(3);
    if (brightnessInput) brightnessInput.value = settings.brightness;
    if ($('flow-upscale-brightness-val')) $('flow-upscale-brightness-val').textContent = (settings.brightness >= 0 ? '+' : '') + settings.brightness.toFixed(2);

    const count = mediaIds.length;
    if (count > 0) {
      if ($('flow-upscale-desc')) $('flow-upscale-desc').textContent = `Xuất ${count} video ở 1080p với tông lạnh và đường nét rõ hơn.`;
      if ($('flow-upscale-submit')) $('flow-upscale-submit').textContent = `Bắt đầu Upscale (${count})`;
    } else {
      if ($('flow-upscale-desc')) $('flow-upscale-desc').textContent = 'Tinh chỉnh độ nét và màu cho bộ lọc tông lạnh.';
      if ($('flow-upscale-submit')) $('flow-upscale-submit').textContent = 'Lưu cài đặt';
    }
    dialog.showModal();
  }

  function initUpscaleDialog() {
    const dialog = $('flow-upscale-dialog');
    if (!dialog) return;

    const casInput = $('flow-upscale-cas');
    const contrastInput = $('flow-upscale-contrast');
    const saturationInput = $('flow-upscale-saturation');
    const brightnessInput = $('flow-upscale-brightness');

    casInput?.addEventListener('input', () => {
      if ($('flow-upscale-cas-val')) $('flow-upscale-cas-val').textContent = parseFloat(casInput.value).toFixed(2);
    });
    contrastInput?.addEventListener('input', () => {
      if ($('flow-upscale-contrast-val')) $('flow-upscale-contrast-val').textContent = parseFloat(contrastInput.value).toFixed(3);
    });
    saturationInput?.addEventListener('input', () => {
      if ($('flow-upscale-saturation-val')) $('flow-upscale-saturation-val').textContent = parseFloat(saturationInput.value).toFixed(3);
    });
    brightnessInput?.addEventListener('input', () => {
      const b = parseFloat(brightnessInput.value);
      if ($('flow-upscale-brightness-val')) $('flow-upscale-brightness-val').textContent = (b >= 0 ? '+' : '') + b.toFixed(2);
    });

    $('flow-upscale-reset')?.addEventListener('click', () => {
      if (casInput) casInput.value = DEFAULT_UPSCALE_SETTINGS.cas;
      if ($('flow-upscale-cas-val')) $('flow-upscale-cas-val').textContent = DEFAULT_UPSCALE_SETTINGS.cas.toFixed(2);
      if (contrastInput) contrastInput.value = DEFAULT_UPSCALE_SETTINGS.contrast;
      if ($('flow-upscale-contrast-val')) $('flow-upscale-contrast-val').textContent = DEFAULT_UPSCALE_SETTINGS.contrast.toFixed(3);
      if (saturationInput) saturationInput.value = DEFAULT_UPSCALE_SETTINGS.saturation;
      if ($('flow-upscale-saturation-val')) $('flow-upscale-saturation-val').textContent = DEFAULT_UPSCALE_SETTINGS.saturation.toFixed(3);
      if (brightnessInput) brightnessInput.value = DEFAULT_UPSCALE_SETTINGS.brightness;
      if ($('flow-upscale-brightness-val')) $('flow-upscale-brightness-val').textContent = '+' + DEFAULT_UPSCALE_SETTINGS.brightness.toFixed(2);
    });

    $('flow-upscale-close')?.addEventListener('click', () => dialog.close());
    $('flow-upscale-cancel')?.addEventListener('click', () => dialog.close());

    $('flow-upscale-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const currentSettings = {
        cas: parseFloat(casInput?.value || DEFAULT_UPSCALE_SETTINGS.cas),
        contrast: parseFloat(contrastInput?.value || DEFAULT_UPSCALE_SETTINGS.contrast),
        saturation: parseFloat(saturationInput?.value || DEFAULT_UPSCALE_SETTINGS.saturation),
        brightness: parseFloat(brightnessInput?.value || DEFAULT_UPSCALE_SETTINGS.brightness)
      };
      saveUpscaleSettings(currentSettings);
      dialog.close();
      if (pendingUpscaleMediaIds.length > 0) {
        await runUpscale(pendingUpscaleMediaIds, currentSettings);
      } else {
        message('flow-media-status', 'Đã lưu cài đặt thông số Upscale (CAS + Color Grading).');
      }
    });

    $('flow-upscale-settings-btn')?.addEventListener('click', () => {
      const selectedVideos = [...selectedMedia].filter(id => {
        const m = media.find(item => item.id === id);
        return m?.kind === 'video' && !isUpscaledVideo(m);
      });
      openUpscaleDialog(selectedVideos);
    });
  }

  async function streamMediaOperation(route, payload, operation, onProgress) {
    const response = await fetch(route, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'text/event-stream',
        'X-Studio-Session': document.querySelector('meta[name="studio-session"]').content
      },
      body: JSON.stringify(payload)
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || `Lỗi khi ${operation} video.`);
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split('\n\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const data = JSON.parse(line.slice(6));
          if (data.error) throw new Error(data.error);
          if (data.done && Array.isArray(data.media)) return data.media;
          if (Number.isFinite(data.percent) || data.stage === 'queued') onProgress(data);
        }
      }
      throw new Error(`Kết nối kết thúc trước khi xác nhận ${operation} hoàn tất. Hãy tải lại thư viện để kiểm tra kết quả.`);
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  async function runUpscale(mediaIds, options = null) {
    if (!mediaIds.length) return;
    const settings = options || getUpscaleSettings();
    const upscaleBtn = $('flow-upscale-selected');
    const upscaleLabel = $('flow-upscale-selected-label');
    if (upscaleBtn) upscaleBtn.disabled = true;
    if (upscaleLabel) upscaleLabel.textContent = 'Đang upscale 1080p…';
    message('flow-media-status', `Đang chuẩn bị upscale ${mediaIds.length} video lên 1080p (Lanczos + CAS)…`);

    try {
      await streamMediaOperation('/api/flow/upscale-video', { projectId, mediaIds, options: settings }, 'upscale', data => {
        if (data.stage === 'queued') {
          message('flow-media-status', 'Đang chờ lượt nâng lên Ultra HD.');
          return;
        }
        const vidPrefix = data.totalVideos > 1 ? `[Video ${data.videoIndex}/${data.totalVideos}] ` : '';
        const timeInfo = data.currentSec ? ` (${data.currentSec}s/${data.totalSec}s)` : '';
        message('flow-media-status', `Đang upscale 1080p (Lanczos + CAS) ${vidPrefix}${data.percent}%${timeInfo}…`);
      });
      selectedMedia.clear();
      await refreshGallery();
      message('flow-media-status', `Đã upscale thành công ${mediaIds.length} video lên 1080p (Lanczos + CAS)!`);
    } catch (error) {
      message('flow-media-status', error.message, true);
    } finally {
      updateBadges();
    }
  }

  async function runVideoEnhancement(item, button) {
    if (videoEnhancements.has(item.id)) return;
    const targetProject = item.projectId;
    videoEnhancements.set(item.id, targetProject);
    button.disabled = true;
    updateFlowProjectActions();
    if (projectId === targetProject) message('flow-media-status', 'Đang chuẩn bị xóa logo và nâng lên Ultra HD…');
    try {
      const [result] = await streamMediaOperation('/api/flow/enhance-video', {
        projectId: targetProject, mediaId: item.id, options: getUpscaleSettings()
      }, 'xóa logo và nâng lên Ultra HD', progress => {
        if (projectId !== targetProject) return;
        if (progress.stage === 'queued') {
          message('flow-media-status', 'Đang chờ lượt xóa logo và nâng lên Ultra HD.');
          return;
        }
        if (progress.stage === 'starting') {
          message('flow-media-status', 'Đang chuẩn bị xóa logo và nâng lên Ultra HD…');
          return;
        }
        const step = progress.stage === 'logo' ? 'Đang xóa logo' : 'Đang nâng lên Ultra HD 1080p';
        message('flow-media-status', `${step} · ${progress.percent}%`);
      });
      if (projectId === targetProject) {
        await refreshGallery();
        message('flow-media-status', result?.id === item.id ? 'Video đã xóa logo và đạt Ultra HD 1080p.' : 'Đã lưu bản xóa logo và Ultra HD 1080p.');
      }
    } catch (error) {
      if (projectId === targetProject) message('flow-media-status', error.message, true);
    } finally {
      videoEnhancements.delete(item.id);
      const currentButton = $('flow-gallery').querySelector(`[data-flow-enhance="${item.id}"]`);
      if (currentButton) currentButton.disabled = false;
      updateFlowProjectActions();
    }
  }

  function renderWatermarkProgress() {
    const progress = $('flow-watermark-progress');
    progress.hidden = !watermarkJob;
    if (!watermarkJob) return;
    const { mediaIds, videoIndex, percent } = watermarkJob;
    let status = watermarkJob.queued ? 'Đang chờ lượt xóa logo.' : 'Đang chuẩn bị xóa logo…';
    if (percent == null) {
      progress.removeAttribute('value');
    } else {
      progress.value = Math.floor(((videoIndex - 1) * 100 + percent) / mediaIds.length);
      status = mediaIds.length > 1
        ? `Đang xóa logo · Video ${videoIndex}/${mediaIds.length} · Tổng ${progress.value}%`
        : `Đang xóa logo · ${percent}%`;
    }
    if ($('flow-watermark-status').textContent !== status) message('flow-watermark-status', status);
  }

  async function runRemoveWatermarks(mediaIds, targetProject = projectId, fromSelection = false) {
    if (!mediaIds.length || watermarkJob) return;
    watermarkJob = { projectId: targetProject, mediaIds, videoIndex: 1, percent: null };
    updateSelectionUI();
    let completed = 0;
    try {
      const cleaned = await streamMediaOperation('/api/flow/remove-watermark', { projectId: targetProject, mediaIds }, 'xóa logo', data => {
        watermarkJob.queued = data.stage === 'queued';
        if (data.stage === 'queued' || data.stage === 'starting') {
          watermarkJob.percent = null;
          renderWatermarkProgress();
          return;
        }
        watermarkJob.videoIndex = data.videoIndex;
        watermarkJob.percent = data.percent;
        if (data.percent === 100) {
          completed = data.videoIndex;
          if (fromSelection && projectId === targetProject) selectedMedia.delete(mediaIds[completed - 1]);
        }
        renderWatermarkProgress();
      });
      message('flow-watermark-status', `Đã xóa logo cho ${cleaned.length} video.`);
    } catch (error) {
      const partial = completed ? `Đã xóa logo ${completed}/${mediaIds.length} video. ` : '';
      message('flow-watermark-status', partial + error.message, true);
    } finally {
      watermarkJob = null;
      updateBadges();
      if (projectId === targetProject) await refreshGallery();
    }
  }

  function formatDuration(seconds) {
    if (!seconds || isNaN(seconds)) return '';
    const totalSec = Math.round(seconds);
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${mins}:${String(secs).padStart(2, '0')}`;
  }

  async function blob(item) {
    if (cache.has(item.id)) return cache.get(item.id);
    const response = await fetch(`/api/flow/media/${item.projectId}/${item.id}`, {
      headers: { 'X-Studio-Session': document.querySelector('meta[name="studio-session"]').content }
    });
    if (!response.ok) throw new Error('Không tải được kết quả Flow.');
    const data = await response.blob(), result = { blob: data, url: URL.createObjectURL(data) };
    cache.set(item.id, result);
    return result;
  }

  async function download(item) {
    const data = await blob(item), link = document.createElement('a');
    link.href = data.url;
    link.download = item.filename;
    link.click();
  }

  async function preview(item) {
    const data = await blob(item);
    closePreview();
    previewId = item.id;
    $('flow-preview-image').hidden = item.kind !== 'image';
    $('flow-preview-video').hidden = item.kind !== 'video';
    $(item.kind === 'image' ? 'flow-preview-image' : 'flow-preview-video').src = data.url;
    $('flow-preview-prompt').hidden = item.kind === 'video';
    $('flow-preview-prompt').textContent = item.kind === 'image' ? item.prompt : '';
    $('flow-preview').showModal();
  }

  function closePreview() {
    $('flow-preview-video').pause();
    $('flow-preview-video').removeAttribute('src');
    $('flow-preview-image').removeAttribute('src');
    $('flow-preview').close();
    previewId = null;
  }

  function switchLayout(layout) {
    galleryLayout = layout;
    $('flow-gallery').dataset.layout = layout;
    $('flow-view-grid').classList.toggle('selected', layout === 'grid');
    $('flow-view-grid').setAttribute('aria-pressed', String(layout === 'grid'));
    $('flow-view-list').classList.toggle('selected', layout === 'list');
    $('flow-view-list').setAttribute('aria-pressed', String(layout === 'list'));
    persistSettings({ layout });
  }

  function renderGallery() {
    $('flow-media-count').textContent = `${media.length} kết quả`;
    $('flow-gallery-empty').hidden = media.length > 0;
    $('flow-gallery-more').hidden = visible >= media.length;

    const selectedArr = [...selectedMedia];
    $('flow-gallery').replaceChildren(...media.slice(0, visible).map(item => {
      const card = document.createElement('article'), description = document.createElement('p'), actions = document.createElement('div');
      card.className = 'flow-result image-card';
      card.dataset.flowMedia = item.id;
      if (item.kind === 'image') card.title = item.prompt;
      if (selectedMedia.has(item.id)) card.classList.add('selected');

      const selectionLabel = document.createElement('label');
      selectionLabel.className = 'image-selection flow-selection';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selectedMedia.has(item.id);
      checkbox.setAttribute('aria-label', 'Chọn kết quả');

      const selectBadge = document.createElement('span');
      selectBadge.className = 'flow-select-badge';
      const order = selectedArr.indexOf(item.id) + 1;
      if (order > 0) {
        selectBadge.classList.add('selected');
        selectBadge.textContent = String(order);
        selectionLabel.title = `Thứ tự #${order}. Click để bỏ chọn.`;
      } else {
        selectionLabel.title = 'Click để chọn theo thứ tự';
      }

      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selectedMedia.add(item.id);
        else selectedMedia.delete(item.id);
        updateBadges();
      });
      selectionLabel.append(checkbox, selectBadge);

      description.textContent = item.prompt;
      description.className = 'flow-result-prompt';
      actions.className = 'flow-result-actions';

      const isUpscaled = isUpscaledVideo(item);
      const badge = document.createElement('span');
      badge.className = 'flow-item-badge muted';
      badge.textContent = item.kind === 'image' ? 'PNG' : (isUpscaled ? '1080p' : 'MP4');
      if (isUpscaled) badge.classList.add('badge-1080p');
      actions.append(badge);

      const actionButton = (label, iconName, action, isDanger = false) => {
        const element = document.createElement('button');
        element.type = 'button';
        element.className = isDanger ? 'icon-button delete-flow-media' : 'icon-button';
        element.title = label;
        element.setAttribute('aria-label', label);
        element.innerHTML = `<svg class="icon"><use href="#i-${iconName}" /></svg><span class="visually-hidden">${label}</span>`;
        element.addEventListener('click', async (event) => {
          try { await action(event); } catch (error) { message('flow-media-status', error.message, true); }
        });
        actions.append(element);
        return element;
      };

      const isVideo = item.kind === 'video';
      if (isVideo) {
        actionButton('Gửi sang điện thoại qua USB', 'phone', () => {
          usbItem = item;
          usbDialog.showModal();
          return refreshUsbDevices();
        });
        actionButton('Gửi video qua Wi-Fi bằng mã QR', 'qr', () => {
          wifiItem = item;
          wifiDialog.showModal();
          return showWifiCode();
        });
        const isClean = isCleanedVideo(item);
        const label = isClean && isUpscaled ? 'Video đã xóa logo và đạt Ultra HD 1080p'
          : isClean ? 'Nâng lên Ultra HD 1080p' : isUpscaled ? 'Xóa logo, giữ độ phân giải 1080p' : 'Xóa logo + Ultra HD 1080p';
        const enhance = actionButton(label, 'video-enhance', event => runVideoEnhancement(item, event.currentTarget));
        if (!(isClean && isUpscaled)) enhance.dataset.flowEnhance = item.id;
        enhance.disabled = isClean && isUpscaled || videoEnhancements.has(item.id);
      } else actionButton('Tải về', 'download', () => download(item));
      actionButton(isVideo ? 'Mở trong thư mục' : 'Mở thư mục chứa tệp (Ctrl+Click để mở ảnh trực tiếp)', 'folder', async event => {
        const action = !isVideo && event.ctrlKey ? 'open' : 'reveal';
        await api(`/api/flow/media/${item.projectId}/${item.id}/${action}`, { method: 'POST' });
        message('flow-media-status', action === 'open' ? 'Đang mở ảnh…' : 'Đã mở thư mục chứa tệp.');
      });
      if (item.kind === 'image') {
        actionButton('Copy prompt', 'copy', async () => {
          await navigator.clipboard.writeText(item.prompt);
          message('flow-media-status', 'Đã sao chép prompt.');
        });
        actionButton('Copy ảnh', 'image', async () => {
          const data = await blob(item), bitmap = await createImageBitmap(data.blob), canvas = document.createElement('canvas');
          canvas.width = bitmap.width; canvas.height = bitmap.height; canvas.getContext('2d').drawImage(bitmap, 0, 0); bitmap.close();
          const png = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
          if (!png) throw new Error('Không sao chép được ảnh.');
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
          message('flow-media-status', 'Đã sao chép ảnh.');
        });
      }
      actionButton('Xóa', 'trash', () => confirm('Xóa kết quả Flow?', 'Xóa tệp này khỏi máy. Kết quả trên Google Flow vẫn được giữ lại.', async () => {
        await api(`/api/flow/media/${item.projectId}/${item.id}`, { method: 'DELETE' });
        if (previewId === item.id) closePreview();
        const cached = cache.get(item.id);
        if (cached) URL.revokeObjectURL(cached.url);
        cache.delete(item.id);
        selectedMedia.delete(item.id);
        await refreshGallery();
      }), true);
      if (item.kind === 'image') {
        const image = document.createElement('img');
        image.alt = 'Ảnh tạo bằng Flow';
        blob(item).then(value => { if (image.isConnected) image.src = value.url; }).catch(error => message('flow-media-status', error.message, true));
        image.addEventListener('click', () => preview(item).catch(error => message('flow-media-status', error.message, true)));
        card.append(selectionLabel, image, description, actions);
      } else {
        const videoContainer = document.createElement('div');
        videoContainer.className = 'flow-video-container';

        const video = document.createElement('video');
        video.className = 'flow-inline-video';
        video.preload = 'metadata';
        video.playsInline = true;

        const playOverlay = document.createElement('button');
        playOverlay.type = 'button';
        playOverlay.className = 'flow-play-overlay';
        playOverlay.title = 'Phát video';
        playOverlay.setAttribute('aria-label', 'Phát video');

        const playBadge = document.createElement('span');
        playBadge.className = 'flow-play-badge';
        playBadge.innerHTML = '<svg class="icon"><use href="#i-play" /></svg>';
        playOverlay.append(playBadge);

        const durationBadge = document.createElement('span');
        durationBadge.className = 'flow-video-duration';
        durationBadge.hidden = true;
        if (item.duration) {
          durationBadge.textContent = formatDuration(item.duration);
          durationBadge.hidden = false;
        }

        const enlargeBtn = document.createElement('button');
        enlargeBtn.type = 'button';
        enlargeBtn.className = 'icon-button flow-enlarge-btn';
        enlargeBtn.title = 'Phóng to';
        enlargeBtn.setAttribute('aria-label', 'Phóng to video');
        enlargeBtn.innerHTML = '<svg class="icon"><use href="#i-expand" /></svg>';
        enlargeBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          video.pause();
          preview(item).catch(error => message('flow-media-status', error.message, true));
        });

        const startPlayback = async () => {
          playOverlay.hidden = true;
          durationBadge.hidden = true;
          video.controls = true;
          for (const other of document.querySelectorAll('.flow-inline-video')) {
            if (other !== video && !other.paused) other.pause();
          }
          try {
            await video.play();
          } catch {
            playOverlay.hidden = false;
            durationBadge.hidden = false;
            video.controls = false;
          }
        };

        playOverlay.addEventListener('click', startPlayback);

        video.addEventListener('ended', () => {
          playOverlay.hidden = false;
          durationBadge.hidden = false;
          video.controls = false;
        });

        video.addEventListener('play', () => {
          playOverlay.hidden = true;
          durationBadge.hidden = true;
          video.controls = true;
          for (const other of document.querySelectorAll('.flow-inline-video')) {
            if (other !== video && !other.paused) other.pause();
          }
        });

        blob(item).then(data => {
          if (video.isConnected) {
            video.src = data.url + '#t=0.001';
            const setFrame = () => {
              try {
                if (video.currentTime === 0) video.currentTime = 0.001;
              } catch { }
            };
            video.addEventListener('loadedmetadata', setFrame, { once: true });
            video.addEventListener('loadeddata', setFrame, { once: true });
            if (video.readyState >= 1) setFrame();
          }
        }).catch(error => message('flow-media-status', error.message, true));

        videoContainer.append(video, playOverlay, durationBadge, enlargeBtn);
        card.append(selectionLabel, videoContainer, actions);
      }

      return card;
    }));

    updateSelectionUI();
  }

  async function uploadFailedVideo(file, current, index, salesUpload) {
    if (!file || uploadingVideo || active() || job !== current || projectId !== current.projectId) return;
    uploadingVideo = true;
    controls();
    message('flow-generation-status', `Đang lưu ${file.name}…`);
    try {
      if (salesUpload) await salesUpload(index, file);
      else {
        const { job: updated } = await api(`/api/flow/jobs/${current.id}/video-upload/${index}`, {
          method: 'POST', body: file, headers: { 'Content-Type': 'video/mp4' }
        });
        if (job === current) { job = updated; renderJob(); }
        if (projectId === current.projectId) await refreshGallery();
        await onVideoComplete(current.projectId);
      }
      if (projectId === current.projectId) message('flow-generation-status', 'Đã lưu video tải lên.');
    } catch (error) {
      if (projectId === current.projectId) message('flow-generation-status', error.message, true);
    } finally { uploadingVideo = false; controls(); }
  }

  function renderJob() {
    $('flow-job-panel').hidden = !job || job.projectId !== projectId;
    if (!job) return;
    $('flow-job-title').textContent = job.status === 'running' ? job.stage : job.status === 'success' ? 'Đã lưu kết quả Flow' : 'Tác vụ Flow: ' + job.status;
    const labels = { pending: 'Đang chờ', running: 'Đang tạo', success: 'Hoàn tất', error: 'Lỗi', cancelled: 'Đã dừng', skipped: 'Chưa gửi', interrupted: 'Bị gián đoạn' };
    $('flow-job-items').replaceChildren(...job.items.map(item => {
      const li = document.createElement('li');
      const itemTitle = job.kind === 'video' ? `Video ${videoNumber(item)}` : `Prompt ${item.index + 1}`;
      const account = item.accountName && !item.error?.startsWith('Tài khoản Flow “') ? ' · ' + item.accountName : '';
      const issue = item.error ?? item.warning;
      li.textContent = `${itemTitle}: ${labels[item.status] || item.status}${item.status === 'running' && Number.isFinite(item.percent) ? ` · Flow ${item.percent}%` : ''}${account}${issue ? ' · ' + issue : ''}`;
      for (const attempt of item.attempts ?? []) {
        const detail = document.createElement('small');
        detail.className = 'flow-attempt';
        const email = attempt.accountEmail ? ` (${attempt.accountEmail})` : '';
        const reason = attempt.status === 'error' ? attempt.error || attempt.kind : '';
        detail.textContent = `${attempt.accountName}${email}: ${labels[attempt.status] || attempt.status}${reason ? ' · ' + reason : ''}`;
        li.append(detail);
      }
      if (job.kind === 'video' && isFlowVideoDownloadError(item)) {
        const current = job, salesUpload = job === salesContext?.job ? salesContext.uploadVideo : undefined;
        const picker = document.createElement('input');
        picker.type = 'file'; picker.accept = '.mp4,video/mp4'; picker.hidden = true;
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'button secondary flow-video-upload';
        button.textContent = 'Tải video lên';
        button.setAttribute('aria-label', `Tải video ${videoNumber(item)} lên`);
        button.addEventListener('click', () => picker.click());
        picker.addEventListener('change', () => {
          const [file] = picker.files;
          picker.value = '';
          uploadFailedVideo(file, current, item.index, salesUpload);
        });
        li.append(picker, button);
      }
      return li;
    }));
    if (job.error) message('flow-generation-status', job.error, true);
    else if (job.warning) message('flow-generation-status', job.warning);
    else if (job.status === 'success') message('flow-generation-status');
    controls();
  }

  async function watch(id) {
    if (polling === id) return;
    polling = id;
    try {
      let lastCompleted = 0;
      for (; ;) {
        const { job: current } = await api('/api/flow/jobs/' + id);
        job = current;
        if (id === videoSubmission?.id) {
          for (const item of current.items) {
            const submitted = videoSubmission.cards[item.index];
            if (submitted && ['running', 'success', 'error', 'cancelled', 'interrupted'].includes(item.status)) {
              attemptedVideoCards.add(submitted.card.id);
            }
          }
        }
        renderJob();
        const completedCount = current.items.filter(item => item.status === 'success').length;
        let galleryRefreshed = false;
        if (completedCount > lastCompleted) {
          lastCompleted = completedCount;
          if (!current.projectId || current.projectId === projectId) {
            await refreshGallery();
            galleryRefreshed = true;
          }
        }
        if (current.status !== 'running') {
          if (!galleryRefreshed && (!current.projectId || current.projectId === projectId)) {
            await refreshGallery();
          }
          if (current.kind === 'video' && current.status === 'success') await onVideoComplete(current.projectId);
          await onComplete();
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 900));
      }
    } catch (error) {
      message('flow-generation-status', error.message + ' Tải lại để xem trạng thái đã lưu; không tự gửi lại.', true);
    } finally {
      polling = null;
      controls();
    }
  }

  function updateSalesSettings(config) {
    if (!salesContext || !config.model) return;
    const modelChanged = $('flow-model').value !== config.model;
    salesContext.settings = config;
    settings(false, config);
    updateAllCardDurationOptions();
    if (modelChanged) for (const card of videoCards) renderCardSlots(card);
    controls();
  }

  async function showSales(product, { isCurrent, busy, sharedSettings, loadImage, retry, rewritePrompt, uploadVideo }) {
    const id = product.flowProjectId;
    const entering = salesContext?.id !== product.id || projectId !== id;
    if (!catalog) {
      const models = await api('/api/flow/models');
      if (!isCurrent()) return;
      catalog = models;
    }
    const prompts = product.videos.map(video => video.prompt);
    const referenceKey = JSON.stringify(product.videos.map(video => video.references.map(index => product.items[index - 1]?.filename)));
    const previous = salesDraftKeys.get(id);
    const cached = drafts.get(id);
    let draft;
    let promptsChanged = false;
    if (previous?.referenceKey !== referenceKey || !cached?.videoCards) {
      const filenames = [...new Set(product.videos.flatMap(video => video.references.map(index => product.items[index - 1]?.filename)).filter(Boolean))];
      const files = (await Promise.all(filenames.map(loadImage))).filter(Boolean);
      if (!isCurrent()) return;
      const byFilename = new Map(files.map(file => [file.name, { id: crypto.randomUUID(), file, name: file.name, url: URL.createObjectURL(file) }]));
      const config = sharedSettings();
      draft = {
        kind: 'video', mode: 'reference', model: config.model, aspect: config.aspect, duration: String(config.duration), count: '1',
        assetTray: [...byFilename.values()],
        videoCards: product.videos.map((video, index) => ({
          prompt: video.prompt, mode: 'reference', salesIndex: index,
          references: video.references
            .map(number => byFilename.get(product.items[number - 1]?.filename))
            .filter(Boolean)
            .map(entry => ({ ...entry, id: crypto.randomUUID(), url: URL.createObjectURL(entry.file) }))
        }))
      };
    } else if (prompts.some((prompt, index) => prompt !== previous.prompts[index])) {
      for (const card of entering ? cached.videoCards : videoCards) {
        const index = card.salesIndex;
        if (index !== undefined && prompts[index] !== previous.prompts[index]) card.prompt = prompts[index];
      }
      promptsChanged = true;
    }
    salesDraftKeys.set(id, { referenceKey, prompts });
    const salesJob = {
      projectId: id, kind: 'video', stage: product.stage,
      status: busy ? 'running' : product.status,
      items: product.videos.map((item, index) => ({ ...item, index }))
    };
    salesContext = {
      id: product.id, name: product.name, imageProjectId: product.projectId, imageItems: product.items,
      busy, retry, rewritePrompt, uploadVideo, job: salesJob, settings: sharedSettings(), savedSettings: product.settings,
      writingPrompt: product.status === 'queuedVideoPrompts' ? 'Đang chờ lượt viết prompt video…'
        : product.status === 'writingVideos' ? 'Đang viết prompt video…' : '',
      canRewrite: Boolean(product.settings && product.completed === 7 && product.videos.length === 3 && !product.items.some(item => item.revision))
    };
    if (entering || draft) {
      await selectProject(id, draft, false);
      if (!isCurrent()) return;
      saveDraft();
    } else {
      if (promptsChanged) {
        renderVideoCards();
        saveDraft();
      }
      await refreshGallery();
    }
    if (!isCurrent()) return;
    job = salesJob;
    updateSalesSettings(sharedSettings());
    renderJob();
  }

  $('flow-form')?.addEventListener('submit', event => event.preventDefault());
  $('flow-generate').addEventListener('click', () => {
    if (!$('flow-generate').disabled) generateOnFlow();
  });

  async function generateOnFlow(selectedCards = videoCards) {
    if (active() || adding || uploadingVideo) return;
    const targetProject = projectId, targetSales = salesContext;
    const isVideo = $('flow-kind').value === 'video';
    const cards = isVideo ? selectedCards.filter(card => card.prompt.trim()).map(card => ({ card, number: videoCards.indexOf(card) + 1 })) : [];
    const config = targetSales?.settings ?? {
      accountId: $('flow-generation-account').value, model: $('flow-model').value,
      aspect: $('flow-aspect').value, duration: $('flow-duration').value, resolution: '720p'
    };
    starting = true; startingProject = { id: targetProject, status: isVideo ? 'generatingVideos' : 'generating' };
    controls();
    message('flow-generation-status', 'Đang chuẩn bị tác vụ Flow…');
    try {
      let payload;
      if (isVideo) {
        const items = [];
        for (const { card } of cards) {
          const itemPrompt = card.prompt.trim();
          let startImage = null, endImage = null, references = [];
          if (card.mode === 'frames') {
            if (card.startImage) startImage = await readFileData(card.startImage.file);
            if (card.endImage) endImage = await readFileData(card.endImage.file);
          } else if (card.mode === 'reference') {
            for (const ref of card.references) {
              references.push(await readFileData(ref.file));
            }
          }
          items.push({
            prompt: itemPrompt,
            ...(usesApprovedSalesImages(card, targetSales) && { salesIndex: card.salesIndex }),
            mode: card.mode,
            duration: card.duration !== '' ? card.duration : undefined,
            model: card.model || undefined,
            resolution: config.resolution,
            startImage,
            endImage,
            references
          });
        }
        payload = {
          projectId: targetProject,
          ...config,
          kind: 'video',
          ...(items.some(item => item.salesIndex !== undefined) && { salesProductId: targetSales.id }),
          items
        };
      } else {
        const images = [];
        const activeRefs = getSelectedRefs();
        for (const item of activeRefs) images.push(await readFileData(item.file));
        payload = {
          projectId: targetProject,
          accountId: $('flow-generation-account').value,
          kind: 'image',
          model: $('flow-model').value,
          aspect: $('flow-aspect').value,
          mode: 'image',
          prompts: validatePrompts(prompts()),
          references: images,
          count: Number($('flow-count').value)
        };
      }
      const started = await api('/api/flow/jobs', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      job = started.job;
      if (isVideo) videoSubmission = { id: job.id, cards };
      message('flow-generation-status');
      starting = false; startingProject = null;
      renderJob();
      await onComplete();
      await watch(started.job.id);
    } catch (error) {
      message('flow-generation-status', error.message, true);
    } finally {
      starting = false; startingProject = null;
      controls();
    }
  }

  $('flow-stop').addEventListener('click', async () => {
    try {
      if (job?.id) {
        await api('/api/flow/jobs/' + job.id, { method: 'DELETE' });
        message('flow-generation-status', 'Đang dừng chờ Flow…');
      }
    } catch (error) {
      message('flow-generation-status', error.message, true);
    }
  });

  $('flow-add-video')?.addEventListener('click', () => {
    videoCards.push(createCardData());
    renderVideoCards();
    saveDraft();
  });
  $('flow-add-prompt')?.addEventListener('click', () => addPrompt());
  $('flow-preview-prompts')?.addEventListener('click', () => {
    try {
      const isVideo = $('flow-kind').value === 'video';
      const rows = isVideo ? videoCards.map((card, index) => {
        const row = document.createElement('li');
        const modeLabel = card.mode === 'frames'
          ? `Khung hình (Ảnh đầu: ${card.startImage ? card.startImage.name : 'Chưa chọn'}, Ảnh cuối: ${card.endImage ? card.endImage.name : 'Không'})`
          : card.mode === 'reference'
            ? `Thành phần (${card.references.length} ảnh: ${card.references.map(r => r.name).join(', ') || 'Chưa chọn'})`
            : 'Chỉ dùng chữ';
        const genDur = $('flow-duration')?.value;
        const durLabel = card.duration
          ? `${card.duration}s`
          : (genDur ? `${genDur}s (cài đặt chung)` : '8s (mặc định Flow)');
        const genMod = $('flow-model')?.value;
        const modLabel = card.model
          ? (videoLabels[card.model] || card.model)
          : (genMod ? `${videoLabels[genMod] || genMod} (cài đặt chung)` : 'Veo 3.1 Lite');
        row.textContent = `Video ${index + 1} [Chế độ: ${modeLabel} · Thời lượng: ${durLabel} · Model: ${modLabel}]:\n${card.prompt}`;
        return row;
      }) : prompts().map((prompt, index) => {
        const row = document.createElement('li');
        row.textContent = `Prompt ${index + 1}:\n${prompt}`;
        return row;
      });
      $('prompts-preview').replaceChildren(...rows);
      $('prompts-dialog').showModal();
    } catch (error) {
      message('flow-generation-status', error.message, true);
    }
  });

  $('flow-kind').addEventListener('change', () => { settings(true); saveDraft(); updateAllCardDurationOptions(); });
  for (const id of ['flow-model', 'flow-mode']) $(id).addEventListener('change', () => { settings(); saveDraft(); updateAllCardDurationOptions(); });
  for (const id of ['flow-aspect', 'flow-duration', 'flow-count']) $(id).addEventListener('change', () => { controls(); saveDraft(); updateAllCardDurationOptions(); });
  $('flow-generation-account').addEventListener('change', () => { controls(); persistSettings(); });
  $('flow-project').addEventListener('change', () => selectProject($('flow-project').value));

  const gptImageCache = new Map();
  async function fetchGptImageBlob(filename, projId) {
    const key = projId + '/' + filename;
    if (gptImageCache.has(key)) return gptImageCache.get(key);
    const session = document.querySelector('meta[name="studio-session"]')?.content || '';
    const response = await fetch('/images/' + encodeURIComponent(filename) + '?projectId=' + encodeURIComponent(projId), {
      headers: { 'X-Studio-Session': session }
    });
    if (!response.ok) throw new Error('Không đọc được ảnh đã lưu.');
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const item = { blob, url };
    gptImageCache.set(key, item);
    return item;
  }

  let pickerSelected = [];
  let currentPickerProj = 'default';
  let pickerLoad = 0;

  function updatePickerBadges() {
    const cards = $('flow-gpt-picker-grid')?.querySelectorAll('.flow-gpt-picker-card') || [];
    cards.forEach(card => {
      const filename = card.dataset.filename;
      const badge = card.querySelector('.flow-gpt-picker-badge');
      const idx = pickerSelected.indexOf(filename);
      card.setAttribute('aria-pressed', String(idx >= 0));
      if (idx >= 0) {
        card.classList.add('selected');
        badge.classList.add('selected');
        badge.textContent = String(idx + 1);
      } else {
        card.classList.remove('selected');
        badge.classList.remove('selected');
        badge.textContent = '';
      }
    });

    const confirmBtn = $('flow-gpt-picker-confirm');
    if (confirmBtn) {
      confirmBtn.disabled = pickerSelected.length === 0;
      if (pickerTarget?.type === 'tray') {
        confirmBtn.textContent = pickerSelected.length ? `Thêm ${pickerSelected.length} ảnh vào khay` : 'Thêm vào khay';
      } else if (pickerTarget?.type === 'slot') {
        confirmBtn.textContent = pickerSelected.length ? `Gán ảnh vào ô ${pickerTarget.slot === 'start' ? 'đầu' : 'cuối'}` : 'Gán ảnh';
      } else if (pickerTarget?.type === 'ref') {
        confirmBtn.textContent = pickerSelected.length ? `Thêm ${pickerSelected.length} ảnh tham chiếu` : 'Thêm ảnh tham chiếu';
      } else {
        confirmBtn.textContent = pickerSelected.length ? `Thêm ${pickerSelected.length} ảnh tham chiếu` : 'Thêm ảnh tham chiếu';
      }
    }
  }

  async function loadPickerImages(gptProjectId) {
    const load = ++pickerLoad;
    currentPickerProj = gptProjectId;
    const salesItems = gptProjectId === salesContext?.imageProjectId ? salesContext.imageItems : [];
    const imageNumbers = new Map(salesItems.map(item => [item.filename, item.index]));
    const previous = new Set(salesItems.flatMap(item => (item.previousFilenames ?? []).filter(filename => filename !== item.filename)));
    pickerSelected = [];
    updatePickerBadges();
    const grid = $('flow-gpt-picker-grid');
    const empty = $('flow-gpt-picker-empty');
    if (grid) grid.innerHTML = '<p class="muted flow-picker-status">Đang tải ảnh…</p>';
    if (empty) empty.hidden = true;

    try {
      const res = await api('/api/images?projectId=' + encodeURIComponent(gptProjectId));
      if (load !== pickerLoad) return;
      const pickerImages = (res.images ?? []).filter(filename => !previous.has(filename));
      const afterScenes = salesItems.length + 1;
      pickerImages.sort((left, right) => (imageNumbers.get(left) ?? afterScenes) - (imageNumbers.get(right) ?? afterScenes));

      if (!pickerImages.length) {
        if (grid) grid.innerHTML = '';
        if (empty) empty.hidden = false;
        return;
      }
      if (empty) empty.hidden = true;
      if (grid) grid.innerHTML = '';

      for (const filename of pickerImages) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'flow-gpt-picker-card';
        card.dataset.filename = filename;
        const scene = imageNumbers.get(filename);
        const label = scene === undefined ? filename : `Ảnh ${scene}`;
        card.setAttribute('aria-label', label);
        card.setAttribute('aria-pressed', 'false');

        const img = document.createElement('img');
        img.alt = '';
        fetchGptImageBlob(filename, gptProjectId).then(item => {
          img.src = item.url;
        }).catch(() => {});

        const badge = document.createElement('div');
        badge.className = 'flow-gpt-picker-badge';

        card.append(img, badge);
        if (scene !== undefined) {
          const caption = document.createElement('span');
          caption.className = 'flow-ref-badge';
          caption.textContent = label;
          card.append(caption);
        }

        card.addEventListener('click', () => {
          const idx = pickerSelected.indexOf(filename);
          if (idx >= 0) {
            pickerSelected.splice(idx, 1);
          } else {
            pickerSelected.push(filename);
          }
          updatePickerBadges();
        });

        grid.append(card);
      }
    } catch (error) {
      if (load !== pickerLoad || !grid) return;
      const status = document.createElement('p');
      status.className = 'input-error flow-picker-status';
      status.textContent = error.message;
      grid.replaceChildren(status);
    }
  }

  async function openGptPickerDialog() {
    pickerSelected = [];
    updatePickerBadges();
    const dialog = $('flow-gpt-picker-dialog');
    if (!dialog) return;

    try {
      const { projects: gptProjects } = await api('/api/projects');
      const projSelect = $('flow-gpt-picker-project');
      if (projSelect) {
        const salesProject = salesContext?.imageProjectId
          ? { id: salesContext.imageProjectId, name: salesContext.name }
          : null;
        const choices = salesProject ? [salesProject, ...gptProjects.filter(project => project.id !== salesProject.id)] : gptProjects;
        projSelect.replaceChildren(...choices.map(p => {
          const opt = document.createElement('option');
          opt.value = p.id;
          opt.textContent = p.name;
          return opt;
        }));
        let rememberedGpt;
        try { rememberedGpt = localStorage.getItem('phoma-project'); } catch {}
        if (salesProject) {
          projSelect.value = salesProject.id;
        } else if (rememberedGpt && gptProjects.some(p => p.id === rememberedGpt)) {
          projSelect.value = rememberedGpt;
        }
      }
      dialog.showModal();
      await loadPickerImages(projSelect ? projSelect.value : 'default');
    } catch (error) {
      message('flow-generation-status', error.message, true);
    }
  }

  $('flow-choose-from-gpt')?.addEventListener('click', () => {
    pickerTarget = null;
    openGptPickerDialog();
  });
  $('flow-choose-from-gpt-top')?.addEventListener('click', () => {
    pickerTarget = null;
    openGptPickerDialog();
  });
  $('flow-tray-from-gpt')?.addEventListener('click', () => {
    pickerTarget = { type: 'tray' };
    openGptPickerDialog();
  });
  $('flow-tray-upload')?.addEventListener('click', () => {
    $('flow-tray-file-input')?.click();
  });
  $('flow-tray-file-input')?.addEventListener('change', event => {
    if (event.target.files?.length) {
      addToAssetTray(event.target.files);
      event.target.value = '';
    }
  });

  $('flow-tray-picker-dialog')?.querySelectorAll('[data-close="flow-tray-picker-dialog"]').forEach(btn => {
    btn.addEventListener('click', () => $('flow-tray-picker-dialog')?.close());
  });
  $('flow-tray-picker-dialog')?.addEventListener('click', event => {
    if (event.target === $('flow-tray-picker-dialog')) $('flow-tray-picker-dialog')?.close();
  });
  $('flow-tray-empty-from-gpt')?.addEventListener('click', () => {
    $('flow-tray-picker-dialog')?.close();
    pickerTarget = { type: 'tray' };
    openGptPickerDialog();
  });
  $('flow-tray-empty-from-pc')?.addEventListener('click', () => {
    $('flow-tray-picker-dialog')?.close();
    $('flow-tray-file-input')?.click();
  });

  $('flow-gpt-picker-project')?.addEventListener('change', () => {
    loadPickerImages($('flow-gpt-picker-project').value);
  });
  $('flow-gpt-picker-confirm')?.addEventListener('click', async () => {
    if (!pickerSelected.length) return;
    const confirmBtn = $('flow-gpt-picker-confirm');
    confirmBtn.disabled = true;
    confirmBtn.textContent = 'Đang chuyển ảnh…';
    try {
      const files = [];
      for (const filename of pickerSelected) {
        const { blob } = await fetchGptImageBlob(filename, currentPickerProj);
        files.push(new File([blob], filename, { type: blob.type || 'image/png' }));
      }
      if (pickerTarget?.type === 'tray') {
        await addToAssetTray(files);
      } else if (pickerTarget?.type === 'slot') {
        const card = videoCards.find(c => c.id === pickerTarget.cardId);
        if (card && files.length) {
          const file = files[0];
          const imgObj = { id: crypto.randomUUID(), file, url: URL.createObjectURL(file), name: file.name };
          if (pickerTarget.slot === 'start') card.startImage = imgObj;
          else if (pickerTarget.slot === 'end') card.endImage = imgObj;
          renderCardSlots(card);
        }
      } else if (pickerTarget?.type === 'ref') {
        const card = videoCards.find(c => c.id === pickerTarget.cardId);
        if (card) {
          const cap = model()?.ref_cap ?? 3;
          for (const file of files) {
            if (card.references.length >= cap) break;
            card.references.push({ id: crypto.randomUUID(), file, url: URL.createObjectURL(file), name: file.name });
          }
          renderCardSlots(card);
        }
      } else {
        await addImages(files);
        if ($('flow-kind').value === 'video' && $('flow-mode').value !== 'frames') {
          $('flow-mode').value = 'reference';
        }
      }
      $('flow-gpt-picker-dialog').close();
      saveDraft();
      controls();
    } catch (error) {
      message('flow-generation-status', error.message, true);
    } finally {
      confirmBtn.disabled = false;
      confirmBtn.textContent = 'Thêm ảnh tham chiếu';
    }
  });

  $('flow-choose-references').addEventListener('click', () => $('flow-reference-input').click());
  $('flow-choose-first-reference')?.addEventListener('click', () => $('flow-reference-input').click());
  $('flow-reference-input').addEventListener('change', event => addImages(event.target.files));
  $('flow-reference-box')?.addEventListener('click', event => {
    if (!event.target.closest('button')) $('flow-reference-box').focus();
  });
  for (const name of ['dragenter', 'dragover']) {
    $('flow-reference-box')?.addEventListener(name, event => {
      event.preventDefault();
      if (!active() && !adding) $('flow-reference-box').classList.add('dragging');
    });
  }
  for (const name of ['dragleave', 'drop']) {
    $('flow-reference-box')?.addEventListener(name, event => {
      event.preventDefault();
      $('flow-reference-box').classList.remove('dragging');
    });
  }

  for (const key of ['start', 'end']) {
    $('flow-choose-' + key).addEventListener('click', () => { frameTarget = key; $('flow-frame-input').click(); });
    document.querySelector(`[data-flow-frame="${key}"]`)?.addEventListener('focusin', () => { frameTarget = key; });
  }
  $('flow-frame-input').addEventListener('change', event => addImages(event.target.files, frameTarget));

  document.addEventListener('paste', event => {
    if ($('flow-page').hidden || document.querySelector('dialog[open]') || !event.clipboardData?.files.length) return;
    event.preventDefault();
    addImages(event.clipboardData.files, $('flow-kind').value === 'video' && $('flow-mode').value === 'frames' ? frameTarget : null);
  });

  for (const eventName of ['dragover', 'drop']) {
    document.querySelector('.flow-composer')?.addEventListener(eventName, event => {
      if (![...event.dataTransfer.types].includes('Files')) return;
      event.preventDefault();
      if (eventName === 'drop') {
        addImages(event.dataTransfer.files, event.target.closest('[data-flow-frame]')?.dataset.flowFrame);
      }
    });
  }

  $('flow-view-grid')?.addEventListener('click', () => switchLayout('grid'));
  $('flow-view-list')?.addEventListener('click', () => switchLayout('list'));

  $('flow-select-all')?.addEventListener('change', event => {
    if (event.target.checked) {
      media.forEach(item => selectedMedia.add(item.id));
    } else {
      selectedMedia.clear();
    }
    updateBadges();
  });

  $('flow-delete-selected')?.addEventListener('click', () => {
    if (selectedMedia.size === 0) return;
    const count = selectedMedia.size;
    confirm('Xóa kết quả Flow đã chọn?', `Xóa ${count} kết quả khỏi máy? File trên Google Flow vẫn được giữ lại.`, async () => {
      for (const id of selectedMedia) {
        try {
          await api(`/api/flow/media/${projectId}/${id}`, { method: 'DELETE' });
          if (previewId === id) closePreview();
          const cached = cache.get(id);
          if (cached) URL.revokeObjectURL(cached.url);
          cache.delete(id);
        } catch { }
      }
      selectedMedia.clear();
      await refreshGallery();
    });
  });

  $('flow-download-selected')?.addEventListener('click', async () => {
    if (selectedMedia.size === 0) return;
    for (const item of media) {
      if (selectedMedia.has(item.id)) {
        try { await download(item); } catch { }
      }
    }
  });

  $('flow-merge-selected')?.addEventListener('click', async () => {
    const selectedVideos = [...selectedMedia].filter(id => media.find(m => m.id === id)?.kind === 'video');
    if (selectedVideos.length < 2) return;
    const mergeBtn = $('flow-merge-selected');
    const mergeLabel = $('flow-merge-selected-label');

    mergeBtn.disabled = true;
    if (mergeLabel) mergeLabel.textContent = 'Đang gộp video…';
    message('flow-media-status', `Đang gộp ${selectedVideos.length} video theo thứ tự…`);

    try {
      await api('/api/flow/merge-videos', {
        method: 'POST',
        body: JSON.stringify({
          projectId,
          mediaIds: selectedVideos
        })
      });
      selectedMedia.clear();
      await refreshGallery();
      message('flow-media-status', 'Đã gộp video thành công!');
    } catch (error) {
      message('flow-media-status', error.message, true);
    } finally {
      updateBadges();
    }
  });

  $('flow-upscale-selected')?.addEventListener('click', async () => {
    const selectedVideos = [...selectedMedia].filter(id => {
      const m = media.find(item => item.id === id);
      return m?.kind === 'video' && !isUpscaledVideo(m);
    });
    if (selectedVideos.length === 0) return;
    openUpscaleDialog(selectedVideos);
  });
  initUpscaleDialog();

  $('flow-remove-watermark-selected')?.addEventListener('click', async () => {
    const selectedVideos = [...selectedMedia].filter(id => {
      const m = media.find(item => item.id === id);
      return m?.kind === 'video' && !isCleanedVideo(m);
    });
    await runRemoveWatermarks(selectedVideos, projectId, true);
  });

  $('flow-gallery-more').addEventListener('click', () => { visible += 24; renderGallery(); });
  $('flow-preview-close').addEventListener('click', closePreview);
  $('flow-preview').addEventListener('cancel', event => { event.preventDefault(); closePreview(); });

  function confirm(title, text, action) {
    confirmation = action;
    $('flow-media-confirm-title').textContent = title;
    $('flow-media-confirm-text').textContent = text;
    message('flow-media-confirm-error');
    $('flow-media-confirm').showModal();
  }

  $('flow-media-confirm-cancel').addEventListener('click', () => $('flow-media-confirm').close());
  $('flow-media-confirm-submit').addEventListener('click', async () => {
    $('flow-media-confirm-submit').disabled = true;
    try {
      await confirmation();
      $('flow-media-confirm').close();
    } catch (error) {
      message('flow-media-confirm-error', error.message, true);
    } finally {
      $('flow-media-confirm-submit').disabled = false;
    }
  });

  function openCreateProjectDialog(event) {
    event?.preventDefault?.();
    event?.stopPropagation?.();
    $('flow-project-name').value = '';
    message('flow-project-error');
    $('flow-project-dialog').showModal();
  }

  $('flow-project-add')?.addEventListener('click', openCreateProjectDialog);
  $('flow-create-project')?.addEventListener('click', openCreateProjectDialog);

  $('flow-project-cancel')?.addEventListener('click', () => $('flow-project-dialog').close());
  $('flow-project-dialog')?.addEventListener('cancel', event => {
    if ($('flow-project-save').disabled) event.preventDefault();
  });

  $('flow-project-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    $('flow-project-save').disabled = true;
    try {
      const { project } = await api('/api/flow/projects', {
        method: 'POST',
        body: JSON.stringify({ name: $('flow-project-name').value })
      });
      ({ projects } = await api('/api/flow/projects'));
      renderProjects();
      await selectProject(project.id);
      location.hash = '#/veo3/' + project.id;
      window.__expandNav?.('nav-flow');
      $('flow-project-dialog').close();
    } catch (error) {
      message('flow-project-error', error.message, true);
    } finally {
      $('flow-project-save').disabled = false;
    }
  });

  function askDeleteProject(id, name) {
    if (projectBusy(id) || id === 'default') return;
    confirm('Xóa dự án video?', `Xóa “${name}” cùng toàn bộ video và ảnh trên máy? Thao tác không thể hoàn tác trong ứng dụng.`, async () => {
      await api('/api/flow/projects/' + id, { method: 'DELETE' });
      ({ projects } = await api('/api/flow/projects'));
      if (projectId === id) await selectProject('default');
      else renderProjects();
      drafts.delete(id);
    });
  }
  $('flow-project-delete')?.addEventListener('click', () => {
    askDeleteProject(projectId, projects.find(item => item.id === projectId)?.name || projectId);
  });

  if ($('flow-kind')?.value === 'video') {
    videoCards = [createCardData()];
    renderVideoCards();
  } else {
    addPrompt();
  }

  api('/api/flow/projects').then(res => {
    projects = res.projects;
    renderProjects();
  }).catch(() => {});

  return {
    showSales,
    setProjectActivity(value) { flowProjectActivity = value; updateFlowProjectActions(); },
    updateSalesSettings,
    isShowingSales(id) { return salesContext?.id === id; },
    leaveSales() {
      if (job === salesContext?.job) job = null;
      salesContext = null;
      controls();
    },
    accounts(value) {
      accounts = value;
      const previous = $('flow-generation-account').value;
      const saved = loadSavedSettings();
      const options = accounts.filter(account => account.enabled).map(account => {
        const option = document.createElement('option');
        option.value = account.id;
        option.textContent = `${account.name}${account.email ? ' · ' + account.email : ''}`;
        return option;
      });

      if (!accounts.length) {
        const option = document.createElement('option');
        option.value = '';
        option.textContent = 'Thêm tài khoản Google để bắt đầu';
        options.push(option);
      }
      const auto = document.createElement('option');
      auto.value = 'auto';
      auto.textContent = 'Tự chuyển tài khoản · ' + accounts.filter(account => account.autoReady).length + ' dùng được';
      auto.disabled = !accounts.some(account => account.autoReady);
      options.push(auto);
      $('flow-generation-account').replaceChildren(...options);

      const target = previous || saved.accountId || 'auto';
      if (target === 'auto' || accounts.some(account => account.id === target && account.enabled)) {
        $('flow-generation-account').value = target;
      } else {
        $('flow-generation-account').value = 'auto';
      }
      if ($('flow-account-needed')) $('flow-account-needed').hidden = accounts.some(account => account.autoReady || account.ready);
      controls();
    },
    async route(hash) {
      try {
        const results = await Promise.all([api('/api/flow/models'), api('/api/flow/projects'), api('/api/flow/jobs')]);
        if (hash && location.hash !== hash) return;
        catalog = results[0];
        projects = results[1].projects;
        renderProjects();

        const saved = loadSavedSettings();
        if (saved.layout) switchLayout(saved.layout);

        const hashProjectId = (hash || location.hash).split('/')[2];
        const remembered = localStorage.getItem('studio-flow-project');
        const targetId = (hashProjectId && projects.some(item => item.id === hashProjectId))
          ? hashProjectId
          : (remembered && projects.some(item => item.id === remembered))
            ? remembered
            : projects.some(item => item.id === projectId)
              ? projectId
              : 'default';
        await selectProject(targetId);
        if (!location.hash.startsWith('#/veo3') || projectId !== targetId) return;

        const running = results[2].jobs.find(item => item.status === 'running');
        job = running || results[2].jobs.find(item => item.projectId === projectId) || null;
        renderJob();
        if (running) watch(running.id);
      } catch (error) {
        if (salesDraftKeys.has(projectId)) throw error;
        message('flow-generation-status', error.message, true);
      }
    },
    async addReferences(targetId, files) {
      if (targetId && targetId !== projectId) {
        await selectProject(targetId);
      }
      if ($('flow-kind')?.value === 'video') {
        await addToAssetTray(files);
      } else {
        await addImages(files);
      }
      saveDraft();
      controls();
    }
  };
}
