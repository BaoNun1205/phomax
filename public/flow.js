import { initFlowStudio } from './flow-studio.js';
const $ = id => document.getElementById(id);
const statusNames = { unchecked: 'Chưa kiểm tra', signed_out: 'Chưa đăng nhập', verification_required: 'Cần xác minh trên Flow', unknown_credits: 'Chưa đọc được credit', empty: 'Hết credit', ready: 'Có credit' };

export function initFlowAccounts({ api, readFileData, onVideoComplete }) {
  const studio = initFlowStudio({ api, readFileData, onComplete: refresh, onVideoComplete });
  let timer;
  let accounts = [], saving = false, cleaning = false; const busy = new Set(); let editing = null, deleting = null;
  let currentFilter = 'all', searchQuery = '';

  function openAccountForm(account = null) {
    editing = account;
    $('flow-create-title').textContent = account ? 'Sửa tên tài khoản Google Flow' : 'Thêm tài khoản Google Flow';
    $('flow-create-submit').textContent = account ? 'Lưu tên' : 'Thêm tài khoản';
    $('flow-create-hint').hidden = Boolean(account);
    const field = $('flow-account-name');
    field.value = account?.name ?? '';
    $('flow-create-error').textContent = '';
    $('flow-create-dialog').showModal();
    if (account) field.select();
  }

  function message(text = '', error = false) {
    const el = $('flow-status');
    if (!el) return;
    el.textContent = text;
    el.className = text ? `message${error ? ' error' : ''}` : '';
  }

  function apply(data) {
    accounts = data.accounts;
    studio.accounts(accounts);
    if ($('flow-summary')) $('flow-summary').textContent = `${accounts.length} tài khoản · ${data.readyAccounts} sẵn sàng · ${data.knownCredits.toLocaleString('vi-VN')} credit đã kiểm tra`;
    if ($('flow-header-text')) $('flow-header-text').textContent = `${accounts.length} tài khoản`;
    if ($('flow-metric-total')) $('flow-metric-total').textContent = accounts.length;
    if ($('flow-metric-ready')) $('flow-metric-ready').textContent = data.readyAccounts;
    if ($('flow-metric-credits')) $('flow-metric-credits').textContent = data.knownCredits.toLocaleString('vi-VN');
    if ($('flow-metric-cooling')) $('flow-metric-cooling').textContent = accounts.filter(a => a.cooling).length;
    if ($('tab-flow-badge')) $('tab-flow-badge').textContent = String(accounts.length);

    if ($('count-filter-all')) $('count-filter-all').textContent = accounts.length;
    if ($('count-filter-ready')) $('count-filter-ready').textContent = accounts.filter(a => a.ready || a.autoReady).length;
    if ($('count-filter-cooling')) $('count-filter-cooling').textContent = accounts.filter(a => a.cooling).length;
    if ($('count-filter-issues')) $('count-filter-issues').textContent = accounts.filter(a => ['signed_out', 'verification_required', 'empty'].includes(a.status) || a.runtime?.state === 'error' || a.creditError).length;

    if ($('flow-account-needed')) $('flow-account-needed').hidden = accounts.some(a => a.autoReady || a.ready);

    render();
    clearTimeout(timer);
    const now = Date.now();
    const creditWait = Math.min(...accounts.filter(account => account.autoWaitingForCredit)
      .map(account => Date.parse(account.cooldownUntil)).filter(date => date > now));
    const loginWait = accounts.some(account => account.runtime?.state === 'logging_in') && !$('accounts-page')?.hidden ? 1500 : Infinity;
    const wait = Math.min(loginWait, creditWait - now + 250);
    if (Number.isFinite(wait)) timer = setTimeout(refresh, Math.min(wait, 2147483647));
  }

  function render() {
        const panel = $('account-panel-flow');
        if (panel) for (const control of panel.querySelectorAll('button, input')) {
          if (cleaning) {
            if (!control.disabled) control.dataset.cleanupDisabled = 'true';
            control.disabled = true;
          } else if (control.dataset.cleanupDisabled) {
            delete control.dataset.cleanupDisabled;
            control.disabled = false;
          }
        }
        const emptyEl = $('flow-empty');
        if (emptyEl) emptyEl.hidden = accounts.length > 0;

        const listEl = $('flow-accounts');
        if (!listEl) return;

        const query = (searchQuery || '').trim().toLowerCase();
        const filtered = accounts.filter(account => {
          if (query) {
            const matchName = (account.name || '').toLowerCase().includes(query);
            const matchEmail = (account.email || '').toLowerCase().includes(query);
            if (!matchName && !matchEmail) return false;
          }
          if (currentFilter === 'ready') return account.ready || account.autoReady;
          if (currentFilter === 'cooling') return account.cooling;
          if (currentFilter === 'issues') return ['signed_out', 'verification_required', 'empty'].includes(account.status) || account.runtime?.state === 'error' || account.creditError;
          return true;
        });

        listEl.replaceChildren(...filtered.map(account => {
          const row = document.createElement('article');
          row.className = `flow-account flow-row${!account.enabled ? ' account-disabled' : ''}`;
          row.dataset.flowId = account.id;

          // Col 1: Checkbox for Queue rotation
          const colCheck = document.createElement('div');
          colCheck.className = 'flow-col-check';
          const labelCheck = document.createElement('label');
          labelCheck.className = 'flow-checkbox-label';
          labelCheck.title = account.enabled ? 'Đang bật · Bấm để tắt (không dùng xoay tua & ẩn khi tạo video)' : 'Đang tắt · Bấm để bật lại';
          const checkbox = document.createElement('input');
          checkbox.type = 'checkbox';
          checkbox.checked = account.enabled;
          checkbox.disabled = cleaning || busy.has(account.id) || account.busy;
          labelCheck.append(checkbox);
          colCheck.append(labelCheck);
          checkbox.addEventListener('change', async () => {
            busy.add(account.id);
            render();
            try {
              apply(await api('/api/flow/accounts/' + account.id, { method: 'PATCH', body: JSON.stringify({ enabled: checkbox.checked }) }));
            } catch (error) {
              message(error.message, true);
            } finally {
              busy.delete(account.id);
              render();
            }
          });

          // Col 2: Info (Name, Email, tags/notes)
          const colInfo = document.createElement('div');
          colInfo.className = 'flow-col-info';
          const nameRow = document.createElement('div');
          nameRow.className = 'flow-name-row';
          const nameEl = document.createElement('strong');
          nameEl.className = 'flow-name';
          nameEl.textContent = account.name;
          nameRow.append(nameEl);
          if (account.browserOpen) {
            const openTag = document.createElement('span');
            openTag.className = 'chip-browser-open';
            openTag.textContent = '🌐 Đang mở Chrome';
            nameRow.append(openTag);
          }
          const emailEl = document.createElement('span');
          emailEl.className = 'flow-email muted';
          emailEl.textContent = account.email || (account.status === 'signed_out' ? 'Chưa đăng nhập Google' : 'Chưa xác định email Google');
          colInfo.append(nameRow, emailEl);

          if (account.runtime?.state === 'error') {
            const note = document.createElement('span');
            note.className = 'flow-account-note error';
            note.textContent = account.runtime.message;
            colInfo.append(note);
          }
          if (account.cooling) {
            const note = document.createElement('span');
            note.className = 'flow-account-note warning';
            note.textContent = `${account.cooldownReason} · ${new Date(account.cooldownUntil).toLocaleString('vi-VN')}`;
            colInfo.append(note);
          }
          if (account.duplicate || account.creditError || account.stale && account.checkedAt) {
            const note = document.createElement('span');
            note.className = 'flow-account-note';
            note.textContent = account.duplicate ? 'Trùng email với hồ sơ khác; credit không tính hai lần.' : account.creditError || 'Cần kiểm tra lại credit.';
            colInfo.append(note);
          }

          // Col 3: Status
          const colStatus = document.createElement('div');
          colStatus.className = 'flow-col-status';
          const statusBadge = document.createElement('span');
          statusBadge.className = `status-tag${account.ready ? ' current' : ''}${!account.enabled ? ' disabled' : ''}`;
          let statusLabel = statusNames[account.status] || 'Chưa kiểm tra';
          if (account.exhausted) statusLabel = 'Không đủ credit';
          if (account.autoReady && account.status === 'empty' && Date.parse(account.creditRefreshAt) <= Date.now()) statusLabel = 'Có thể thử lại';
          if (account.cooling) statusLabel = 'Đang nghỉ';
          if (account.runtime?.state === 'logging_in') statusLabel = 'Đang đăng nhập…';
          statusBadge.textContent = account.enabled ? statusLabel : 'Đã tắt';
          colStatus.append(statusBadge);

          // Col 4: Credit
          const colCredit = document.createElement('div');
          colCredit.className = 'flow-col-credit';
          const creditMain = document.createElement('div');
          creditMain.className = 'flow-credit';
          creditMain.textContent = `${account.credits === null ? 'Chưa rõ credit' : account.credits.toLocaleString('vi-VN') + ' credit'}`;
          const creditSub = document.createElement('span');
          creditSub.className = 'flow-credit-sub muted small';
          creditSub.textContent = account.checkedAt ? new Date(account.checkedAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : 'Chưa kiểm tra';
          colCredit.append(creditMain);
          const refreshAt = Date.parse(account.creditRefreshAt);
          if (Number.isFinite(refreshAt)) {
            const refresh = document.createElement('time');
            refresh.className = 'flow-credit-sub muted small';
            refresh.dateTime = account.creditRefreshAt;
            const options = { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', hourCycle: 'h23' };
            const when = new Intl.DateTimeFormat('vi-VN', options).format(refreshAt);
            refresh.textContent = `${refreshAt > Date.now() ? 'Làm mới lúc' : 'Mốc làm mới đã qua'} · ${when}`;
            colCredit.append(refresh);
          }
          colCredit.append(creditSub);

          // Col 5: Actions
          const colActions = document.createElement('div');
          colActions.className = 'flow-col-actions';

          const openBtn = document.createElement('button');
          openBtn.type = 'button';
          openBtn.className = 'button secondary btn-compact';
          openBtn.dataset.flowAction = 'open';
          openBtn.textContent = account.browserOpen ? 'Mở lại' : 'Đăng nhập / Mở Flow';
          openBtn.disabled = cleaning || busy.has(account.id) || account.busy && account.runtime?.state !== 'logging_in' || account.runtime?.state === 'logging_in';
          openBtn.addEventListener('click', () => run(account.id, 'open'));
          colActions.append(openBtn);

          const checkBtn = document.createElement('button');
          checkBtn.type = 'button';
          checkBtn.className = 'button secondary btn-compact';
          checkBtn.dataset.flowAction = 'check';
          checkBtn.textContent = 'Kiểm tra credit';
          checkBtn.disabled = cleaning || busy.has(account.id) || account.busy && account.runtime?.state !== 'logging_in' || account.runtime?.state === 'logging_in';
          checkBtn.addEventListener('click', () => run(account.id, 'check'));
          colActions.append(checkBtn);

          if (account.browserOpen) {
            const closeBtn = document.createElement('button');
            closeBtn.type = 'button';
            closeBtn.className = 'button secondary btn-compact';
            closeBtn.dataset.flowAction = 'close';
            closeBtn.textContent = 'Đóng';
            closeBtn.disabled = cleaning || busy.has(account.id);
            closeBtn.addEventListener('click', () => run(account.id, 'close'));
            colActions.append(closeBtn);
          }

          const editBtn = document.createElement('button');
          editBtn.type = 'button';
          editBtn.className = 'icon-button';
          editBtn.dataset.flowAction = 'edit';
          editBtn.title = 'Sửa tên tài khoản';
          editBtn.setAttribute('aria-label', editBtn.title);
          editBtn.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-edit"/></svg>';
          editBtn.disabled = cleaning || busy.has(account.id) || account.busy;
          editBtn.addEventListener('click', () => openAccountForm(account));

          const deleteBtn = document.createElement('button');
          deleteBtn.type = 'button';
          deleteBtn.className = 'icon-button btn-delete';
          deleteBtn.dataset.flowAction = 'delete';
          deleteBtn.title = 'Xóa tài khoản';
          deleteBtn.setAttribute('aria-label', deleteBtn.title);
          deleteBtn.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-trash"/></svg>';
          deleteBtn.disabled = cleaning || busy.has(account.id) || account.busy;
          deleteBtn.addEventListener('click', () => {
            deleting = account.id;
            $('flow-delete-description').textContent = `Xóa hồ sơ “${account.name}” và phiên Google lưu trong hồ sơ này khỏi ứng dụng?`;
            $('flow-delete-error').textContent = '';
            $('flow-delete-dialog').showModal();
          });
          colActions.append(editBtn, deleteBtn);

          row.append(colCheck, colInfo, colStatus, colCredit, colActions);
          return row;
        }));
      }

      async function run(id, action) {
        if (busy.has(id)) return;
        busy.add(id);
        render();
        message(action === 'check' ? 'Đang kiểm tra phiên và credit trên Flow…' : 'Đang mở hồ sơ Flow…');
        try {
          apply(await api(`/api/flow/accounts/${id}/${action}`, { method: 'POST', body: '{}' }));
          message(
            action === 'open' ? 'Đăng nhập Google trong cửa sổ vừa mở. Đợi Flow vào trang dự án và app xác nhận phiên đã lưu.' :
              action === 'check' ? 'Đã kiểm tra tài khoản. Trạng thái và credit hiển thị trên bảng.' :
                  'Đã đóng cửa sổ Flow; phiên đăng nhập vẫn được lưu.'
          );
        } catch (error) {
          message(error.message, true);
        } finally {
          busy.delete(id);
          render();
        }
      }

        $('flow-add')?.addEventListener('click', () => openAccountForm());

          $('flow-create-form')?.addEventListener('submit', async event => {
            event.preventDefault();
            if (saving) return;
            const name = $('flow-account-name').value.trim();
            if (!name) {
              $('flow-create-error').textContent = 'Nhập tên tài khoản Google Flow.';
              return;
            }
            if (editing && name === editing.name) {
              $('flow-create-dialog').close();
              return;
            }
            const id = editing?.id;
            saving = true;
            $('flow-create-submit').disabled = true;
            $('flow-create-error').textContent = '';
            try {
              apply(await api(id ? `/api/flow/accounts/${id}` : '/api/flow/accounts', {
                method: id ? 'PATCH' : 'POST', body: JSON.stringify({ name })
              }));
              $('flow-create-dialog').close();
              message(id ? 'Đã lưu tên tài khoản Google Flow.' : 'Đã thêm hồ sơ. Bấm Đăng nhập / Mở Flow để kết nối tài khoản Google này.');
            } catch (error) {
              $('flow-create-error').textContent = error.message;
            } finally {
              saving = false;
              $('flow-create-submit').disabled = false;
            }
          });

          $('flow-create-close')?.addEventListener('click', () => { if (!saving) $('flow-create-dialog').close(); });
          $('flow-create-dialog')?.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
          $('flow-delete-cancel')?.addEventListener('click', () => { if (!busy.has(deleting)) $('flow-delete-dialog').close(); });
          $('flow-delete-dialog')?.addEventListener('cancel', event => { if (busy.has(deleting)) event.preventDefault(); });

          $('flow-delete-confirm')?.addEventListener('click', async () => {
            if (!deleting || busy.has(deleting)) return;
            const id = deleting;
            busy.add(id);
            $('flow-delete-confirm').disabled = true;
            try {
              apply(await api('/api/flow/accounts/' + id, { method: 'DELETE' }));
              $('flow-delete-dialog').close();
              deleting = null;
              message('Đã xóa hồ sơ Flow khỏi ứng dụng.');
            } catch (error) {
              $('flow-delete-error').textContent = error.message;
            } finally {
              busy.delete(id);
              $('flow-delete-confirm').disabled = false;
              render();
            }
          });

          $('flow-refresh')?.addEventListener('click', () => refresh());

          $('flow-cleanup')?.addEventListener('click', async () => {
            if (cleaning || saving || busy.size || checkingAll) return;
            cleaning = true;
            const button = $('flow-cleanup');
            button.textContent = 'Đang dọn dẹp…';
            render();
            message('Đang đóng các cửa sổ Flow đang rảnh và dọn cache hồ sơ…');
            try {
              const result = await api('/api/flow/accounts/cleanup', { method: 'POST', body: '{}' });
              apply(result);
              const size = result.cleanup.bytes >= 1024 ** 3
                ? `${(result.cleanup.bytes / 1024 ** 3).toLocaleString('vi-VN', { maximumFractionDigits: 2 })} GiB`
                : `${(result.cleanup.bytes / 1024 ** 2).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} MiB`;
              message(`Đã dọn ${size} cache trong ${result.cleanup.profiles} hồ sơ.`);
            } catch (error) {
              message(error.message, true);
            } finally {
              cleaning = false;
              button.textContent = 'Dọn dẹp';
              render();
            }
          });

          let checkingAll = false;
          async function checkAll() {
            if (checkingAll) return;
            const targetAccounts = accounts.filter(a => !busy.has(a.id) && a.runtime?.state !== 'logging_in');
            if (!targetAccounts.length) {
              message('Không có tài khoản nào sẵn sàng để kiểm tra.');
              return;
            }
            checkingAll = true;
            $('flow-check-all')?.setAttribute('disabled', 'true');
            message(`Bắt đầu kiểm tra credit cho ${targetAccounts.length} tài khoản…`);
            let count = 0;
            for (const acc of targetAccounts) {
              count++;
              message(`Đang kiểm tra credit ${count}/${targetAccounts.length} (${acc.name} - ${acc.email || 'Chưa đăng nhập'})…`);
              busy.add(acc.id);
              render();
              try {
                const updated = await api(`/api/flow/accounts/${acc.id}/check`, { method: 'POST', body: '{}' });
                apply(updated);
              } catch (err) {
                console.error(`Check failed for ${acc.name}:`, err);
              } finally {
                busy.delete(acc.id);
                render();
              }
            }
            checkingAll = false;
            $('flow-check-all')?.removeAttribute('disabled');
            message(`Đã hoàn tất kiểm tra credit cho ${targetAccounts.length} tài khoản.`);
          }

          $('flow-check-all')?.addEventListener('click', checkAll);

          // Search input
          $('flow-search-input')?.addEventListener('input', event => {
            searchQuery = event.target.value;
            render();
          });

          // Filter pills
          document.querySelectorAll('[data-flow-filter]').forEach(button => {
            button.addEventListener('click', () => {
              document.querySelectorAll('[data-flow-filter]').forEach(b => b.classList.remove('active'));
              button.classList.add('active');
              currentFilter = button.dataset.flowFilter;
              render();
            });
          });

          // Bulk actions
          $('flow-bulk-enable')?.addEventListener('click', async () => {
            const toEnable = accounts.filter(a => !a.enabled);
            if (!toEnable.length) return;
            message('Đang bật toàn bộ tài khoản cho hàng đợi…');
            for (const acc of toEnable) {
              try { await api('/api/flow/accounts/' + acc.id, { method: 'PATCH', body: JSON.stringify({ enabled: true }) }); } catch { }
            }
            await refresh();
            message('Đã bật tất cả tài khoản cho hàng đợi.');
          });

          $('flow-bulk-disable')?.addEventListener('click', async () => {
            const toDisable = accounts.filter(a => a.enabled);
            if (!toDisable.length) return;
            message('Đang tắt toàn bộ tài khoản khỏi hàng đợi…');
            for (const acc of toDisable) {
              try { await api('/api/flow/accounts/' + acc.id, { method: 'PATCH', body: JSON.stringify({ enabled: false }) }); } catch { }
            }
            await refresh();
            message('Đã tắt tất cả tài khoản khỏi hàng đợi.');
          });

          async function refresh() {
            try {
              apply(await api('/api/flow/accounts'));
            } catch (error) {
              message(error.message, true);
            }
          }

          return {
            refresh,
            async route(hash) {
              await Promise.all([refresh(), studio.route(hash)]);
            },
            async routeStudio(hash) {
              await studio.route(hash);
            },
            async showSales(product, options) {
              if (!studio.isShowingSales(product.id)) await refresh();
              await studio.showSales(product, options);
            },
            updateSalesSettings: studio.updateSalesSettings,
            setProjectActivity: studio.setProjectActivity,
            leaveSales() {
              studio.leaveSales();
            },
            async addReferences(targetProjectId, files) {
              return studio.addReferences(targetProjectId, files);
            }
          };
        }
