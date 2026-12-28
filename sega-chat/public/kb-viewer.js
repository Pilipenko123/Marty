/* KB-UZNTECH: isolated first-stage structure viewer and role manager. */
(function () {
  'use strict';
  const KEY = 'sega.kbuzntech.structure.v1';
  const $ = id => document.getElementById(id);
  const state = { records: [], tree: null, opened: new Set(), query: '', role: null, userId: null, dataVersion: null, pendingWorkbook: null, pendingSource: false, pendingPreviewHash: null, pendingPreviewRows: 0, pendingPersistedItems: 0, pendingSourceAlreadyApplied: false, importApplied: false, pendingRestore: null, serverIssues: [], view: 'tree', items: [], issues: [], audit: [], focusedItem: null, persisted: false, typeFilter: '', statusFilter: '', sortBy: 'designation', showClosedIssues: false, migrationPreview: null, migrationStatus: 'not-started', issueRecheckPreview: null, counters: [], dirtyCard: false, cardSnapshot: null, cardSnapshotItemId: null };
  const storageKey = () => KEY + ':' + (state.userId || 'unknown') + ':' + (state.dataVersion || 'seed-v1');

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  }
  function readText(file) {
    return file.arrayBuffer().then(buffer => {
      const bytes = new Uint8Array(buffer);
      if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
      if (bytes[0] === 0xfe && bytes[1] === 0xff) {
        const even = new Uint8Array(Math.floor((bytes.length - 2) / 2) * 2);
        for (let i = 2; i + 1 < bytes.length; i += 2) { even[i - 2] = bytes[i + 1]; even[i - 1] = bytes[i]; }
        return new TextDecoder('utf-16le').decode(even);
      }
      return new TextDecoder('utf-8').decode(bytes);
    });
  }
  function setStatus(text, bad) {
    const el = $('kb-status'); if (!el) return;
    el.textContent = text || ''; el.classList.toggle('error', !!bad);
  }
  function formatBytes(value) {
    const n = Math.max(0, Number(value) || 0);
    if (n < 1024) return n + ' Б';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' КБ';
    if (n < 1024 * 1024 * 1024) return (n / 1048576).toFixed(1) + ' МБ';
    return (n / 1073741824).toFixed(2) + ' ГБ';
  }
  function updateUsage(usage) {
    if (!usage) return;
    const pct = Math.max(0, Math.min(100, Number(usage.percent) || 0));
    $('kb-mem-pct').textContent = pct + '%';
    $('kb-mem-fill').style.width = pct + '%';
    $('kb-mem-fill').classList.toggle('hot', pct >= 80);
    $('kb-mem-detail').textContent = formatBytes(usage.bytes) + ' из ' + formatBytes(usage.limit);
  }
  function updateExportVisibility(role) {
    const allowed = ['admin', 'editor'].includes(role);
    ['kb-export-json', 'kb-export-csv', 'kb-export-xlsx'].forEach(id => $(id).classList.toggle('hidden', !allowed));
  }
  function saveRecords(records) {
    try { localStorage.setItem(storageKey(), JSON.stringify(records)); }
    catch (_) { throw new Error('Недостаточно места в хранилище браузера — импорт не сохранён'); }
  }
  function useRecords(records) {
    state.records = records;
    state.tree = KBStructure.buildStructureTree(records);
    const known = new Set(state.tree.errors.map(issue => [issue.type, issue.itemId, issue.value || ''].join('|')));
    for (const issue of state.serverIssues || []) {
      const key = [issue.type, issue.itemId, issue.value || ''].join('|');
      if (!known.has(key)) { state.tree.errors.push(issue); known.add(key); }
    }
    state.tree.stats.errors = state.tree.errors.length;
    state.opened.clear();
    draw();
  }
  function clearLocalData() {
    try { localStorage.removeItem(storageKey()); } catch (_) {}
    state.records = []; state.tree = null; state.opened.clear();
  }
  function loadSaved() {
    try {
      const raw = localStorage.getItem(storageKey());
      if (!raw) return false;
      useRecords(KBStructure.normalizeStructureRows(JSON.parse(raw)));
      return true;
    } catch (_) { try { localStorage.removeItem(storageKey()); } catch (e) {} return false; }
  }
  function markMatchesAndAncestors(query) {
    const hits = new Set();
    if (!query) return { hits, reveal: hits };
    const q = query.toLocaleLowerCase('ru');
    for (const item of state.records) if ((item.designation + ' ' + item.name).toLocaleLowerCase('ru').includes(q)) hits.add(item.id);
    const reveal = new Set(hits);
    for (const id of hits) {
      const todo = [id], visited = new Set();
      while (todo.length) {
        const current = todo.pop(); if (visited.has(current)) continue; visited.add(current);
        const item = state.tree.map.get(current);
        if (!item) continue;
        for (const parentId of item.parents) {
          const parent = state.tree.byDesignation.get(parentId);
          if (parent) { reveal.add(parent.id); todo.push(parent.id); }
        }
      }
    }
    return { hits, reveal };
  }
  function nodeHtml(node, path, reveal, hits) {
    const cycle = path.has(node.id);
    const allChildren = cycle ? [] : node.children;
    const children = state.query ? allChildren.filter(child => reveal.has(child.id)) : allChildren;
    const hasChildren = children.length > 0;
    const isOpen = hasChildren && (state.opened.has(node.id) || (state.query && reveal.has(node.id)));
    const nextPath = new Set(path); nextPath.add(node.id);
    const highlighted = hits && hits.has(node.id);
    const label = esc(node.name || 'Без наименования');
    const code = esc(node.designation || 'Без обозначения');
    const childBody = isOpen ? '<div class="kb-children">' + children.map(child => nodeHtml(child, nextPath, reveal, hits)).join('') + '</div>' : '';
    return '<div class="kb-node' + (highlighted ? ' is-match' : '') + '">' +
      '<div class="kb-node-row">' +
      (hasChildren ? '<button class="kb-toggle" type="button" data-kb-toggle="' + esc(node.id) + '" aria-expanded="' + isOpen + '" aria-label="' + (isOpen ? 'Свернуть' : 'Раскрыть') + '">' + (isOpen ? '−' : '+') + '</button>' : '<span class="kb-toggle-spacer"></span>') +
      '<span class="kb-node-code">' + code + '</span><span class="kb-node-name">' + label + '</span>' +
      (node.parents.length > 1 ? '<span class="kb-multiparent" title="Несколько родителей">' + node.parents.length + ' род.</span>' : '') +
      (cycle ? '<span class="kb-cycle">цикл</span>' : '') +
      '</div>' + childBody + '</div>';
  }
  function errorHtml(issue) {
    const item = state.tree.map.get(issue.itemId) || {};
    const code = item.designation || 'Без обозначения';
    return '<article class="kb-issue"><span class="kb-issue-tag">' + esc(issue.text) + '</span><strong>' + esc(code) + '</strong>' +
      (issue.value ? '<small>Проблемное значение: ' + esc(issue.value) + '</small>' : '') + '</article>';
  }
  function drawViewNav() {
    document.querySelectorAll('[data-kb-view]').forEach(button => button.classList.toggle('active', button.dataset.kbView === state.view));
    $('kb-expand-all').classList.toggle('hidden', state.view !== 'tree');
    $('kb-collapse-all').classList.toggle('hidden', state.view !== 'tree');
  }
  function drawRegistry() {
    const q = state.query.toLocaleLowerCase('ru');
    const items = state.items.filter(item => (!state.typeFilter || item.type === state.typeFilter) && (!state.statusFilter || item.status === state.statusFilter) && (item.designation + ' ' + item.name + ' ' + item.parents.join(' ')).toLocaleLowerCase('ru').includes(q));
    items.sort((a, b) => String(a[state.sortBy] || '').localeCompare(String(b[state.sortBy] || ''), 'ru'));
    $('kb-stats').innerHTML = '<b>' + items.length + '</b> карточек в выборке · <b>' + (state.persisted ? 'серверный реестр' : 'исходный список') + '</b>';
    $('kb-tree').innerHTML = '<section class="kb-register"><div class="kb-register-head"><div><h2>Реестр КБ</h2><p>Откройте карточку для просмотра или редактирования. Создание карточки выдаёт и закрепляет номер сразу. «Сохранить карточку» записывает изменения; «Архивировать» сохраняет карточку и номер в архиве.</p></div>' +
      (state.persisted && ['admin', 'editor'].includes(state.role) ? '<div class="kb-register-head-actions"><span class="kb-register-role">Редактирование доступно</span><button class="kb-button" data-kb-create>Создать деталь / сборочную единицу</button><button class="kb-button secondary" data-kb-create-main>Создать основное изделие</button></div>' : '') + '</div>' +
      '<div class="kb-register-filters"><select id="kb-filter-type"><option value="">Все типы</option><option value="detail"' + (state.typeFilter === 'detail' ? ' selected' : '') + '>Детали</option><option value="assembly"' + (state.typeFilter === 'assembly' ? ' selected' : '') + '>Сборочные единицы</option><option value="unknown/legacy"' + (state.typeFilter === 'unknown/legacy' ? ' selected' : '') + '>Тип не распознан (нужно проверить)</option></select><select id="kb-filter-status"><option value="">Все статусы</option><option value="active"' + (state.statusFilter === 'active' ? ' selected' : '') + '>Активные</option><option value="temporary"' + (state.statusFilter === 'temporary' ? ' selected' : '') + '>Временные</option><option value="needs-review"' + (state.statusFilter === 'needs-review' ? ' selected' : '') + '>Требуют проверки</option><option value="available"' + (state.statusFilter === 'available' ? ' selected' : '') + '>Свободные номера</option><option value="archived"' + (state.statusFilter === 'archived' ? ' selected' : '') + '>Архивные</option></select><select id="kb-filter-sort"><option value="designation"' + (state.sortBy === 'designation' ? ' selected' : '') + '>Сортировать по обозначению</option><option value="name"' + (state.sortBy === 'name' ? ' selected' : '') + '>Сортировать по наименованию</option></select></div>' +
      '<div class="kb-table-wrap"><table class="kb-table"><thead><tr><th>Обозначение</th><th>Наименование</th><th>Тип</th><th>Родители</th><th>Создал</th><th>Статус</th><th></th></tr></thead><tbody>' + items.map(item => {
        const complete = !!(String(item.name || '').trim() && ['detail', 'assembly'].includes(item.type) && String(item.driveUrl || '').trim() && String(item.notes || '').trim() && (item.parents.length > 0 || (item.type === 'assembly' && /^ЦТНД\.672661\.\d{3}$/.test(item.designation || ''))));
        const typeLabel = /^ЦТНД\.672661\.\d{3}$/.test(item.designation || '') ? 'Основное изделие (сборочная единица)' : ({ detail: 'Деталь', assembly: 'Сборочная единица', 'unknown/legacy': 'Тип не распознан (нужно проверить)' }[item.type] || item.type);
        return '<tr class="' + (complete ? 'kb-item-complete ' : '') + (item.status === 'available' ? 'kb-item-available' : '') + '" title="' + (complete ? 'Заполнены все поля карточки' : item.status === 'available' ? 'Номер свободен для повторного использования' : '') + '"><td><code>' + esc(item.designation || '—') + '</code></td><td>' + esc(item.name || 'Без наименования') + '</td><td>' + esc(typeLabel) + '</td><td>' + esc(item.parents.join(', ') || '—') + '</td><td>' + esc(item.createdByName || '—') + '</td><td><span class="kb-status-pill ' + esc(item.status) + '">' + esc({ active: 'Активна', temporary: 'Временная', 'needs-review': 'Проверить', archived: 'Архив', available: 'Свободен' }[item.status] || item.status) + '</span></td><td><button class="kb-button" data-kb-card="' + esc(item.id) + '">Карточка</button></td></tr>';
      }).join('') + '</tbody></table>' + (!items.length ? '<div class="kb-empty">По этому запросу карточек нет.</div>' : '') + '</div></section>';
  }
  function drawIssues() {
    $('kb-stats').innerHTML = '<b>' + state.issues.filter(issue => !['fixed', 'rejected'].includes(issue.status)).length + '</b> открытых замечаний · <b>' + state.issues.length + '</b> всего';
    const canRecheck = ['admin', 'editor'].includes(state.role);
    const recheck = state.issueRecheckPreview;
    const actionLabels = { create: 'Новое замечание', resolve: 'Больше не обнаружено', reopen: 'Обнаружено снова', refresh: 'Обновлено описание' };
    const issueTypeLabels = { 'duplicate-designation': 'Повтор децимального номера', 'designation-type-parity': 'Чётность группы не соответствует типу', 'parent-not-assembly': 'Родитель не является сборочной единицей', 'missing-parent': 'Не найдена родительская сборка' };
    const recheckHtml = recheck ? '<section class="kb-recheck-report"><h3>Повторная диагностика</h3><p>Найдено: <b>' + Number(recheck.summary.findings) + '</b> · изменений статусов: <b>' + Number(recheck.summary.changes) + '</b> · новых: ' + Number(recheck.summary.create) + ' · закрываемых: ' + Number(recheck.summary.resolve) + ' · повторно открываемых: ' + Number(recheck.summary.reopen) + '</p><p>Изменения карточек и связей не выполняются. Статусы замечаний применяются отдельно после просмотра отчёта.</p>' + (recheck.truncated ? '<p class="kb-import-warning">Отчёт большой: ниже показана только часть списка; итоговые счётчики полные.</p>' : '') + (recheck.changes.length ? '<ul>' + recheck.changes.map(change => '<li>' + esc(actionLabels[change.action] || change.action) + ': <code>' + esc(change.finding.designation || 'без обозначения') + '</code> · ' + esc(change.finding.description || change.finding.type) + '</li>').join('') + '</ul>' + (recheck.truncated ? '<p class="kb-import-warning">Список статусов обрезан. Применение отключено, чтобы не подтверждать непросмотренные изменения.</p>' : '<button type="button" class="kb-button" data-kb-issue-recheck-apply>Применить статусы замечаний</button>') : '<p class="kb-empty">Статусы замечаний совпадают с текущими результатами проверки.</p>') + '</section>' : '';
    $('kb-tree').innerHTML = '<section class="kb-register"><div class="kb-register-head"><div><h2>Замечания и ошибки</h2><p>Закрытие требует комментария о проверке. Исходные значения при этом не стираются.</p></div><div class="kb-register-head-actions">' + (canRecheck ? '<button class="kb-button secondary" data-kb-issue-recheck>Повторная диагностика</button>' : '') + '<button class="kb-button secondary" data-kb-issue-filter>' + (state.showClosedIssues ? 'Скрыть закрытые' : 'Показать закрытые') + '</button></div></div>' + recheckHtml +
      (state.issues.length ? '<div class="kb-issue-cards">' + state.issues.map(issue => {
        const item = state.items.find(row => row.id === issue.itemId) || {};
        const done = ['fixed', 'rejected'].includes(issue.status);
        const canEdit = ['admin', 'editor'].includes(state.role);
        const issueActions = !canEdit ? '' : done
          ? '<button class="kb-button" data-kb-issue="' + esc(issue.id) + '" data-next-issue="new">Вернуть в работу</button>'
          : '<button class="kb-button" data-kb-issue="' + esc(issue.id) + '" data-next-issue="fixed">Подтвердить исправление</button><button class="kb-button secondary" data-kb-issue="' + esc(issue.id) + '" data-next-issue="rejected">Отклонить с обоснованием</button>';
        return '<article class="kb-issue-card ' + (done ? 'done' : '') + '"><div><span class="kb-issue-tag">' + esc(issue.type) + ' · ' + esc(issue.status) + '</span><strong>' + esc(issue.designation || item.designation || 'Без обозначения') + '</strong><p>' + esc(issue.description || issue.text || 'Замечание структуры') + '</p>' + (issue.detectedAt ? '<small>Обнаружено: ' + esc(new Date(issue.detectedAt).toLocaleString('ru')) + '</small>' : '') + (issue.value ? '<small>Значение: ' + esc(issue.value) + '</small>' : '') + (issue.resolution ? '<blockquote>' + esc(issue.resolution) + '</blockquote>' : '') + '</div><div class="kb-issue-actions">' + (issue.itemId ? '<button class="kb-button secondary" data-kb-card="' + esc(issue.itemId) + '">Открыть карточку</button>' : '') + issueActions + '</div></article>';
      }).join('') + '</div>' : '<div class="kb-empty">Открытых замечаний нет.</div>') + '</section>';
  }
  async function runIssueRecheck() {
    try {
      const result = await window.SEGA_KB_API('/api/kb/issues/recheck/preview', { method: 'POST', body: {} });
      state.issueRecheckPreview = result.preview;
      drawIssues();
      setStatus('Повторная диагностика готова. Данные карточек и связей не изменялись.');
    } catch (error) { setStatus(error.message || 'Не удалось выполнить диагностику', true); }
  }
  async function applyIssueRecheck() {
    const preview = state.issueRecheckPreview;
    if (!preview || !preview.summary.changes) return;
    if (!window.confirm('Применить предложенные статусы замечаний? Карточки и связи не меняются.')) return;
    try {
      const result = await window.SEGA_KB_API('/api/kb/issues/recheck/apply', { method: 'POST', body: { sourceHash: preview.sourceHash, confirm: true } });
      state.issueRecheckPreview = null;
      await loadViewData(); drawIssues();
      setStatus('Статусы обновлены: ' + result.summary.changes + '. Все изменения записаны в журнал.');
    } catch (error) { setStatus(error.message || 'Не удалось применить результаты диагностики', true); }
  }
  function drawCounters() {
    $('kb-stats').innerHTML = '<b>' + state.counters.length + '</b> типа генератора · только администратор КБ';
    $('kb-tree').innerHTML = '<section class="kb-register"><div class="kb-register-head"><div><h2>Счётчики генератора</h2><p>Позиция — последний использованный номер. Позицию можно оставить прежней или продвинуть вперёд. Детали используют нечётные группы, сборочные единицы — чётные; после 999 группа всегда меняется на +2.</p></div></div>' +
      (state.counters.length ? '<div class="kb-counter-grid">' + state.counters.map(counter => {
        if (!counter.configured) return '<article class="kb-counter-card"><h3>' + (counter.type === 'detail' ? 'Детали' : 'Сборочные единицы') + '</h3><p>' + (state.importApplied
          ? 'Для этого типа в сохранённом реестре нет настроенного счётчика. Обратитесь к администратору КБ.'
          : 'Счётчик ещё не сохранён на сервере. Администратору: нажмите «Импортировать встроенный реестр» — выбирать файл не нужно. Начальные позиции будут прочитаны из листа «Генератор».') + '</p></article>';
        const mismatch = counter.controlPresent && (counter.group !== counter.metadata.group || counter.sequence !== counter.metadata.sequence || counter.groupIncrement !== counter.metadata.groupIncrement);
        return '<article class="kb-counter-card"><h3>' + (counter.type === 'detail' ? 'Детали' : 'Сборочные единицы') + '</h3><p>Следующий номер: <code>' + esc(counter.nextIdentifier || 'недоступен') + '</code></p>' +
          (mismatch ? '<p class="kb-counter-warning">Control-счётчик YDB отличается от метаданных. Значение control используется для выдачи; сохраните текущую позицию, чтобы синхронизировать метаданные.</p>' : '') +
          '<div class="kb-counter-form"><label>Последняя группа<input id="kb-counter-group-' + esc(counter.type) + '" type="number" min="0" max="999" step="1" value="' + Number(counter.group) + '"></label><label>Последний номер<input id="kb-counter-sequence-' + esc(counter.type) + '" type="number" min="0" max="999" step="1" value="' + Number(counter.sequence) + '"></label><label>Переход группы<input id="kb-counter-rollover-' + esc(counter.type) + '" value="+2 (зафиксировано)" disabled></label><small class="wide">Группа детали должна быть нечётной; сборочной единицы — чётной.</small></div>' +
          '<small>Источник: ' + (counter.controlPresent ? 'YDB control item' : 'метаданные импорта') + ' · валидация следующего номера выполняется сервером.</small><button type="button" class="kb-button" data-kb-counter-save="' + esc(counter.type) + '">Проверить и сохранить</button></article>';
      }).join('') + '</div>' : '<div class="kb-empty">Счётчики не загружены.</div>') + '</section>';
  }
  function drawMigration() {
    const preview = state.migrationPreview;
    if (!preview) { $('kb-tree').innerHTML = '<div class="kb-empty">Подготавливаю отчёт миграции…</div>'; return; }
    const canApply = preview.canApply;
    const verified = ['verified', 'verified-with-text-references'].includes(state.migrationStatus);
    $('kb-stats').innerHTML = '<b>' + preview.activeLegacyCount + '</b> старых обозначений в активных карточках · статус: <b>' + esc(state.migrationStatus) + '</b>';
    $('kb-tree').innerHTML = '<section class="kb-import-report"><h2>Полная замена ЛЭУТ → ЦТНД во всех текстовых полях</h2><p class="kb-import-warning">Это отдельная необратимая операция: заменит каждое текстовое вхождение «ЛЭУТ» на «ЦТНД» во всех данных КБ, включая активные и архивные обозначения, исходные обозначения, связи-строки, заметки, сохранённые исходные записи книги, замечания и старый журнал. Исходные текстовые значения после этого не сохраняются. Служебные ID связей, карточек и аккаунтов останутся без изменения. Перед запуском скачайте JSON backup: он сохранит старый текст отдельно, но восстановление этого backup вернёт и старые вхождения.</p>' +
      '<p>Активных старых обозначений: <b>' + Number(preview.activeLegacyCount || 0) + '</b> · архивных: <b>' + Number(preview.archivedLegacyCount || 0) + '</b> · полей с вхождением: <b>' + Number(preview.textReferenceCount || 0) + '</b> · повторов: <b>' + Number(preview.textOccurrenceCount || 0) + '</b> · связей: <b>' + Number(preview.relationCount || 0) + '</b></p>' +
      (preview.candidates.length ? '<h3>Предлагаемые изменения</h3><ul>' + preview.candidates.map(row => '<li><code>' + esc(row.oldIdentifier) + '</code> → <code>' + esc(row.newIdentifier) + '</code> <span class="' + (row.status === 'ready' ? 'kb-import-ready' : 'kb-import-conflict') + '">' + (row.status === 'ready' ? 'без конфликта' : 'КОНФЛИКТ — заблокировано') + '</span>' + (row.archived ? '<small> · архивная карточка</small>' : '') + (row.sourceRow ? '<small> · строка ' + Number(row.sourceRow) + '</small>' : '') + '</li>').join('') + '</ul>' : '<p>Новых активных обозначений ЛЭУТ не найдено.</p>') +
      (preview.parentReferences.length ? '<h3>Заменяемые значения в нормализованных применяемостях: ' + preview.parentReferences.length + '</h3><ul>' + preview.parentReferences.map(ref => '<li>' + esc(ref.designation || 'без обозначения') + ': <code>' + esc(ref.value) + '</code> → <code>' + esc(ref.newValue) + '</code></li>').join('') + '</ul>' : '') +
      '<h3>Текстовые поля, которые будут переписаны</h3>' + (preview.textReferenceCount ? '<details><summary>Показать примеры (' + preview.textReferences.length + ' из ' + Number(preview.textReferenceCount) + ' полей)' + (preview.textReferencesTruncated ? '; ещё ' + Number(preview.textReferencesTruncated) : '') + '</summary><ul>' + preview.textReferences.map(ref => '<li>' + esc(ref.collection) + ' · ' + esc(ref.designation || ref.recordId || 'запись') + ' · ' + esc(ref.field) + ': ' + esc(ref.value) + '</li>').join('') + '</ul></details>' : '<p>Вхождений ЛЭУТ в текстовых полях не найдено.</p>') +
      (preview.textReferenceCount ? '<label class="kb-migration-ack"><input type="checkbox" id="kb-migration-ack"> Я понимаю: будут переписаны также исходные записи, заметки и старый журнал; точные исходные текстовые значения восстановить будет нельзя.</label>' : '') +
      '<p class="kb-import-warning">' + (canApply ? 'Применение доступно только администратору и только для показанного hash. Оно перепишет все текстовые поля; после применения потребуется отдельная повторная проверка.' : 'Применение заблокировано: нечего заменять или найдены конфликты целевых обозначений.') + '</p>' +
      (canApply && !verified ? '<button type="button" class="kb-button" data-kb-migration-apply>Подтвердить миграцию</button>' : '') +
      (!preview.activeLegacyCount && ['applied-needs-verification', 'verified', 'verified-with-text-references'].includes(state.migrationStatus) && !verified ? '<button type="button" class="kb-button" data-kb-migration-verify>Подтвердить повторную проверку активных данных</button>' : '') +
      (verified ? '<p class="kb-import-ready">Повторная проверка подтверждена администратором. Статус: ' + esc(state.migrationStatus) + '.</p>' : '') + '</section>';
  }
  function drawAudit() {
    $('kb-stats').innerHTML = '<b>' + state.audit.length + '</b> последних записей журнала';
    const labels = { 'item-update': 'Изменение карточки', 'usages-update': 'Изменение связей', 'item-create': 'Создание карточки', 'item-create-main': 'Создание основного изделия', 'item-reuse-number': 'Повторное использование номера', 'item-number-available': 'Освобождение номера', 'item-delete-last': 'Удаление последней карточки и откат счётчика', 'item-archive': 'Архивация карточки', 'item-restore': 'Восстановление карточки', 'issue-status': 'Изменение замечания', import: 'Импорт реестра', 'issue-recheck': 'Повторная диагностика замечаний' };
    $('kb-tree').innerHTML = '<section class="kb-register"><div class="kb-register-head"><div><h2>Журнал изменений</h2><p>Последние действия редакторов и администраторов КБ.</p></div></div>' +
      (state.audit.length ? '<div class="kb-audit-list">' + state.audit.map(row => {
        const oldText = row.oldValue == null ? '' : (typeof row.oldValue === 'string' ? row.oldValue : JSON.stringify(row.oldValue));
        const newText = row.newValue == null ? '' : (typeof row.newValue === 'string' ? row.newValue : JSON.stringify(row.newValue));
        return '<article><time>' + esc(new Date(row.at).toLocaleString('ru')) + '</time><div><strong>' + esc(labels[row.action] || row.action) + '</strong><span>' + esc(row.userName || 'Участник') + (row.designation ? ' · ' + esc(row.designation) : '') + '</span>' + ((oldText || newText) ? '<small>Было: ' + esc(oldText || '—') + ' → стало: ' + esc(newText || '—') + '</small>' : '') + (row.details && row.details.issueType ? '<small>Замечание: ' + esc(row.details.issueType) + '</small>' : '') + '</div></article>';
      }).join('') + '</div>' : '<div class="kb-empty">В журнале пока нет действий.</div>') + '</section>';
  }
  async function saveCounter(type) {
    const current = state.counters.find(row => row.type === type && row.configured);
    if (!current) return;
    const group = Number($('kb-counter-group-' + type).value), sequence = Number($('kb-counter-sequence-' + type).value), groupIncrement = 2;
    if (!window.confirm('Сохранить позицию счётчика ' + type + '? Чётность группы и переход +2 проверит сервер. Изменение попадёт в аудит.')) return;
    try {
      const result = await window.SEGA_KB_API('/api/kb/counters', { method: 'POST', body: {
        type, group, sequence, groupIncrement, confirm: true,
        expected: { group: current.group, sequence: current.sequence, groupIncrement: current.groupIncrement, controlPresent: current.controlPresent }
      } });
      setStatus('Настройки сохранены. Следующий номер: ' + result.nextIdentifier + '.');
      await switchView('counters');
    } catch (error) { setStatus(error.message || 'Не удалось сохранить счётчик', true); }
  }
  function drawCreateCard() {
    const parentOptions = state.items.filter(row => !['archived', 'temporary', 'available'].includes(row.status) && row.type !== 'detail').map(row => '<option value="' + esc(row.id) + '">' + esc(row.designation + ' — ' + (row.name || 'Без наименования')) + '</option>').join('');
    const isMain = !!state.focusedItem.isNewMain;
    $('kb-stats').innerHTML = isMain ? 'Основное изделие будет создано корневой записью без родителя' : 'Нажатие кнопки сразу создаст карточку и закрепит номер на сервере';
    const commonFields = '<label>Наименование<input id="kb-new-name" maxlength="1000" required></label><label class="wide">Ссылка на Google Drive<input id="kb-new-drive" type="url" placeholder="https://drive.google.com/file/d/..."></label><label class="wide">Примечание<textarea id="kb-new-notes" maxlength="10000" rows="4"></textarea></label>';
    const specificFields = isMain
      ? '<label>Обозначение<input id="kb-new-designation" maxlength="15" placeholder="ЦТНД.672661.001" required pattern="ЦТНД\\.672661\\.\\d{3}"><small>Введите вручную строго в формате ЦТНД.672661.###. Уникальность проверит сервер; при вводе ранее освобождённого номера карточка будет создана на нём повторно, счётчик генератора не меняется.</small></label><label>Тип<input value="Основное изделие (сборочная единица)" disabled></label><p class="wide">Основное изделие создаётся корневой записью без родительских сборок.</p>'
      : '<label>Тип<select id="kb-new-type"><option value="detail">Деталь</option><option value="assembly">Сборочная единица</option></select></label><label class="wide">Родительские сборки <select id="kb-new-parents" multiple size="8">' + parentOptions + '</select><small>Можно выбрать несколько. Правило обязательности родителя для корневой детали не предполагается автоматически.</small></label>';
    $('kb-tree').innerHTML = '<section class="kb-card-editor"><button class="kb-back" data-kb-back>← К реестру</button><h2>' + (isMain ? 'Создать основное изделие' : 'Создать карточку') + '</h2><p>' + (isMain ? 'Обозначение вводится вручную и проверяется сервером по формату и уникальности.' : 'Нажатие кнопки сразу создаст карточку и закрепит номер на сервере. До нажатия кнопки счётчик не меняется.') + '</p><div class="kb-form-grid">' + specificFields + commonFields + '</div><div class="kb-card-actions"><button class="kb-button" data-kb-create-save>' + (isMain ? 'Создать основное изделие' : 'Создать и выдать номер') + '</button></div></section>';
  }
  async function downloadKbExport(format) {
    if (!['admin', 'editor'].includes(state.role)) return;
    try {
      setStatus('Готовлю экспорт КБ…');
      const response = await window.SEGA_KB_API('/api/kb/export?format=' + encodeURIComponent(format));
      const blob = await response.blob();
      const disposition = response.headers && response.headers.get('content-disposition') || '';
      const match = disposition.match(/filename="?([^";]+)"?/i);
      const filename = match ? match[1] : 'kb-uzntech-export.' + (format === 'csv' ? 'csv' : format === 'xlsx' ? 'xlsx' : 'json');
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url; link.download = filename; link.hidden = true;
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => window.URL.revokeObjectURL(url), 1000);
      setStatus('Экспорт сохранён: ' + filename + '.');
    } catch (error) { setStatus(error.message || 'Не удалось экспортировать КБ', true); }
  }
  async function createCard() {
    const isMain = !!(state.focusedItem && state.focusedItem.isNewMain);
    const body = isMain
      ? { kind: 'main', designation: $('kb-new-designation').value, type: 'assembly', name: $('kb-new-name').value, driveUrl: $('kb-new-drive').value, notes: $('kb-new-notes').value, parentItemIds: [] }
      : { type: $('kb-new-type').value, name: $('kb-new-name').value, driveUrl: $('kb-new-drive').value, notes: $('kb-new-notes').value, parentItemIds: [...$('kb-new-parents').selectedOptions].map(option => option.value) };
    try {
      const result = await window.SEGA_KB_API('/api/kb/items', { method: 'POST', body });
      await loadViewData(); state.focusedItem = null; state.view = 'registry';
      await openCard(result.item.id);
      setStatus('Создана карточка ' + result.item.designation + (isMain ? '.' : '. Номер зафиксирован на сервере.'));
    } catch (error) { setStatus(error.message || 'Не удалось создать карточку', true); }
  }
  function safeDriveLink(value) {
    try {
      const url = new URL(String(value || '').trim());
      return url.protocol === 'https:' && ['drive.google.com', 'docs.google.com'].includes(url.hostname.toLowerCase()) ? url.href : '';
    } catch (_) { return ''; }
  }
  function drivePreviewUrl(value) {
    const safe = safeDriveLink(value);
    if (!safe) return '';
    const url = new URL(safe);
    if (url.hostname.toLowerCase() !== 'drive.google.com') return '';
    const pathMatch = url.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]+)/);
    const id = pathMatch ? pathMatch[1] : (url.searchParams.get('id') || '');
    return /^[A-Za-z0-9_-]+$/.test(id) ? 'https://drive.google.com/file/d/' + encodeURIComponent(id) + '/preview' : '';
  }
  function driveActionsHtml(value) {
    const link = safeDriveLink(value);
    if (!link) return '';
    const preview = drivePreviewUrl(link);
    return '<div class="kb-drive-panel"><div class="kb-drive-actions"><a class="kb-button secondary" href="' + esc(link) + '" target="_blank" rel="noopener noreferrer">Открыть файл в Google Drive</a><button class="kb-button secondary" type="button" data-kb-drive-copy data-drive-url="' + esc(link) + '">Копировать ссылку</button><button class="kb-button secondary" type="button" data-kb-drive-share data-drive-url="' + esc(link) + '">Поделиться</button></div>' +
      (preview ? '<details class="kb-drive-preview"><summary>Предпросмотр PDF</summary><iframe title="Предпросмотр документа Google Drive" loading="lazy" referrerpolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-forms" src="' + esc(preview) + '"></iframe></details>' : '<p class="kb-drive-note">Для этой ссылки нет стандартного предпросмотра PDF в Drive; исходная ссылка доступна для открытия и копирования.</p>') + '</div>';
  }
  async function copyDriveLink(link) {
    try {
      if (window.navigator.clipboard && window.navigator.clipboard.writeText) {
        await window.navigator.clipboard.writeText(link);
        setStatus('Ссылка Google Drive скопирована.');
        return;
      }
      const field = document.createElement('textarea');
      field.value = link; field.setAttribute('readonly', '');
      field.style.position = 'fixed'; field.style.opacity = '0';
      document.body.appendChild(field); field.select();
      const copied = document.execCommand && document.execCommand('copy');
      field.remove();
      if (!copied) throw new Error('clipboard unavailable');
      setStatus('Ссылка Google Drive скопирована.');
    } catch (_) { setStatus('Не удалось скопировать ссылку. Откройте файл в Google Drive и скопируйте URL из адресной строки.', true); }
  }
  async function shareDriveLink(link, designation) {
    if (window.navigator.share) {
      try { await window.navigator.share({ title: designation || 'Документ КБ', text: designation || 'Документ КБ-UZNTECH', url: link }); setStatus('Ссылка передана в меню «Поделиться».'); return; }
      catch (error) { if (error && error.name === 'AbortError') { setStatus('Передача ссылки отменена.'); return; } }
    }
    await copyDriveLink(link);
  }
  function currentCardFormValue() {
    return {
      designation: $('kb-card-designation') ? $('kb-card-designation').value.trim() : '',
      name: $('kb-card-name') ? $('kb-card-name').value : '',
      type: $('kb-card-type') ? $('kb-card-type').value : '',
      driveUrl: $('kb-card-drive') ? $('kb-card-drive').value : '',
      notes: $('kb-card-notes') ? $('kb-card-notes').value : '',
      parentItemIds: $('kb-card-parents') ? [...$('kb-card-parents').selectedOptions].map(option => option.value).sort() : []
    };
  }
  function updateCardDirty() {
    if (!state.focusedItem || state.focusedItem.isNew || !state.cardSnapshot) return;
    state.dirtyCard = JSON.stringify(currentCardFormValue()) !== state.cardSnapshot;
    const banner = $('kb-dirty-banner');
    if (banner) banner.classList.toggle('hidden', !state.dirtyCard);
  }
  async function confirmCardLeave() {
    if (!state.dirtyCard || !state.focusedItem || state.focusedItem.isNew) return true;
    const save = window.confirm('В карточку внесены изменения, сохранить их?');
    if (!save) { state.dirtyCard = false; return true; }
    return saveCard(state.focusedItem.id, false);
  }
  function drawCard() {
    const item = state.focusedItem;
    if (!item) { state.view = 'registry'; draw(); return; }
    if (item.isNew) { drawCreateCard(); return; }
    const canManage = state.persisted && ['admin', 'editor'].includes(state.role);
    const canEdit = canManage && !['archived', 'available'].includes(item.status);
    const parentOptions = state.items.filter(row => row.id !== item.id && !['archived', 'temporary', 'available'].includes(row.status) && row.type !== 'detail').map(row => '<option value="' + esc(row.id) + '"' + (item.parentItemIds.includes(row.id) ? ' selected' : '') + '>' + esc(row.designation + ' — ' + (row.name || 'Без наименования')) + '</option>').join('');
    const typeLabel = /^ЦТНД\.672661\.\d{3}$/.test(item.designation || '') ? 'Основное изделие (сборочная единица)' : ({ detail: 'Деталь', assembly: 'Сборочная единица', 'unknown/legacy': 'Тип не распознан (нужно проверить)' }[item.type] || item.type);
    $('kb-stats').innerHTML = '<b>' + esc(item.designation) + '</b> · тип: ' + esc(typeLabel) + ' · источник: строка ' + esc(item.sourceRow || '—');
    $('kb-tree').innerHTML = '<section class="kb-card-editor"><button class="kb-back" data-kb-back>← К реестру</button><h2>' + esc(item.designation || 'Карточка') + '</h2>' +
      (item.status === 'available' ? '<p class="kb-item-available kb-card-dirty">Этот децимальный номер свободен и будет предложен автоматически при создании карточки того же типа.</p>' : '') +
      '<div id="kb-dirty-banner" class="kb-card-dirty' + (state.dirtyCard ? '' : ' hidden') + '">В карточку внесены изменения. Сохраните их кнопкой «Сохранить карточку».</div>' +
      (!state.persisted ? '<p class="kb-import-warning">Это исходный список до импорта. Сначала администратор должен подтвердить импорт в серверное хранилище.</p>' : '') +
      '<p class="kb-card-creator">Создал: <b>' + esc(item.createdByName || 'Не указан') + '</b>' + (item.createdAt ? ' · ' + esc(new Date(item.createdAt).toLocaleString('ru')) : '') + '</p>' +
      '<div class="kb-card-number"><label>Децимальный номер<input id="kb-card-designation" maxlength="18" value="' + esc(item.designation) + '" ' + (canEdit ? '' : 'disabled') + '></label><small>При изменении обозначения сервер обновит текстовую применяемость по связанным карточкам. Номер проверяется на уникальность.</small></div>' +
      '<div class="kb-form-grid"><label>Наименование<input id="kb-card-name" maxlength="1000" value="' + esc(item.name) + '" ' + (canEdit ? '' : 'disabled') + '></label><label>Тип<select id="kb-card-type" ' + (canEdit ? '' : 'disabled') + '><option value="detail"' + (item.type === 'detail' ? ' selected' : '') + '>Деталь</option><option value="assembly"' + (item.type === 'assembly' ? ' selected' : '') + '>Сборочная единица</option><option value="unknown/legacy"' + (item.type === 'unknown/legacy' ? ' selected' : '') + '>Тип не распознан (нужно проверить)</option></select></label>' +
      '<label class="wide">Родительские сборки <select id="kb-card-parents" multiple size="8" ' + (canEdit ? '' : 'disabled') + '>' + parentOptions + '</select><small>Можно выбрать несколько. Пустой список означает корневую запись, если для изделия это допустимо.</small></label>' +
      '<label class="wide">Ссылка на Google Drive<input id="kb-card-drive" type="url" placeholder="https://drive.google.com/file/d/..." value="' + esc(item.driveUrl) + '" ' + (canEdit ? '' : 'disabled') + '></label>' + driveActionsHtml(item.driveUrl) + '<label class="wide">Примечание<textarea id="kb-card-notes" maxlength="10000" rows="5" ' + (canEdit ? '' : 'disabled') + '>' + esc(item.notes) + '</textarea></label></div>' +
      '<details class="kb-source-record"><summary>Исходные данные Excel (только для сверки)</summary><pre>' + esc(JSON.stringify({ filename: item.filename, filenameFormula: item.filenameFormula, sourceRecord: item.sourceRecord }, null, 2)) + '</pre></details>' +
      (canManage ? '<div class="kb-card-actions">' + (canEdit ? '<button class="kb-button" data-kb-save-card="' + esc(item.id) + '">Сохранить карточку</button><button class="kb-button secondary" data-kb-available="' + esc(item.id) + '">Отметить номер свободным</button>' : '') +
        (item.status !== 'available' ? '<button class="kb-button secondary" data-kb-delete="' + esc(item.id) + '">Удалить карточку</button>' : '') +
        (item.status !== 'available' ? '<button class="kb-button secondary" data-kb-archive="' + esc(item.id) + '" data-next-archive="' + (item.status === 'archived' ? 'restore' : 'archive') + '">' + (item.status === 'archived' ? 'Восстановить из архива' : 'Архивировать') + '</button>' : '') + '</div>' : '') + '</section>';
    if (!state.cardSnapshot || state.cardSnapshotItemId !== item.id) {
      state.cardSnapshot = JSON.stringify(currentCardFormValue()); state.cardSnapshotItemId = item.id; state.dirtyCard = false;
    }
    updateCardDirty();
  }
  async function loadViewData() {
    const [registry, issues] = await Promise.all([window.SEGA_KB_API('/api/kb/items?status=all'), window.SEGA_KB_API('/api/kb/issues' + (state.showClosedIssues ? '?status=all' : ''))]);
    state.items = registry.items || []; state.persisted = !!registry.persisted; state.issues = issues.issues || [];
  }
  async function openCard(id, skipGuard) {
    if (!skipGuard && !(await confirmCardLeave())) return;
    try {
      const result = await window.SEGA_KB_API('/api/kb/items/' + encodeURIComponent(id));
      state.focusedItem = Object.assign({}, result.item, { parentItemIds: result.parentItemIds || [], persisted: result.persisted });
      state.view = 'registry'; state.dirtyCard = false; state.cardSnapshot = null; state.cardSnapshotItemId = null;
      draw();
    } catch (error) { setStatus(error.message || 'Карточка недоступна', true); }
  }
  async function saveCard(id, stayOpen) {
    const body = { designation: $('kb-card-designation').value.trim(), name: $('kb-card-name').value, type: $('kb-card-type').value, driveUrl: $('kb-card-drive').value, notes: $('kb-card-notes').value };
    const parentItemIds = [...$('kb-card-parents').selectedOptions].map(option => option.value).sort();
    try {
      await window.SEGA_KB_API('/api/kb/items/' + encodeURIComponent(id), { method: 'PATCH', body });
      await window.SEGA_KB_API('/api/kb/items/' + encodeURIComponent(id) + '/usages', { method: 'PUT', body: { parentItemIds } });
    } catch (error) {
      updateCardDirty();
      setStatus(error.message || 'Не удалось сохранить карточку', true);
      return false;
    }

    // Mark the exact submitted form value as the new baseline only after both
    // the card fields and its parent relations have been accepted by the API.
    const savedValue = Object.assign({}, body, { parentItemIds });
    state.dirtyCard = false;
    state.cardSnapshot = JSON.stringify(savedValue);
    state.cardSnapshotItemId = id;
    if (state.focusedItem && state.focusedItem.id === id) {
      state.focusedItem = Object.assign({}, state.focusedItem, savedValue);
    }
    updateCardDirty();

    if (stayOpen !== false) {
      try { await loadViewData(); }
      catch (error) {
        setStatus('Карточка сохранена, но список не удалось обновить: ' + (error.message || 'ошибка загрузки'), true);
        return true;
      }
    }
    setStatus('Карточка и связи сохранены на сервере.');
    return true;
  }
  async function markNumberAvailable(id) {
    if (!(await confirmCardLeave())) return;
    const item = state.items.find(row => row.id === id) || state.focusedItem || {};
    if (!window.confirm('Отметить децимальный номер ' + (item.designation || '') + ' свободным для повторного использования? Связанные карточки должны быть переназначены заранее.')) return;
    try {
      await window.SEGA_KB_API('/api/kb/items/' + encodeURIComponent(id) + '/available', { method: 'POST', body: { confirm: true } });
      await loadViewData(); state.focusedItem = null; state.cardSnapshot = null; state.cardSnapshotItemId = null; state.dirtyCard = false;
      await switchView('registry', true);
      setStatus('Номер отмечен свободным и будет автоматически предложен первым при создании карточки этого типа.');
    } catch (error) { setStatus(error.message || 'Не удалось освободить номер', true); }
  }
  async function deleteCard(id) {
    if (!(await confirmCardLeave())) return;
    const item = state.items.find(row => row.id === id) || state.focusedItem || {};
    if (!window.confirm('Вы заняли децимальный номер ' + (item.designation || '') + ' случайно?')) return;
    try {
      await window.SEGA_KB_API('/api/kb/items/' + encodeURIComponent(id) + '/delete', { method: 'POST', body: { confirm: true } });
      await loadViewData(); state.focusedItem = null; state.cardSnapshot = null; state.cardSnapshotItemId = null; state.dirtyCard = false;
      await switchView('registry', true); setStatus('Карточка удалена, последний счётчик уменьшен на единицу. Номер снова будет выдан генератором.');
    } catch (error) {
      const message = error.message || 'Не удалось удалить карточку';
      if (message.includes('не последний занятый номер')) {
        setStatus(message, true);
        if (window.confirm(message + '\n\nОтметить эту карточку как свободный номер для использования другими пользователями?')) {
          try {
            await window.SEGA_KB_API('/api/kb/items/' + encodeURIComponent(id) + '/available', { method: 'POST', body: { confirm: true } });
            await loadViewData(); state.focusedItem = null; state.cardSnapshot = null; state.cardSnapshotItemId = null; state.dirtyCard = false;
            await switchView('registry', true); setStatus('Карточка сохранена жёлтой отметкой как свободный номер. Следующее создание карточки этого типа использует его первым.');
          } catch (availableError) { setStatus(availableError.message || 'Не удалось отметить номер свободным', true); }
        }
      } else setStatus(message, true);
    }
  }
  async function toggleArchive(id, action) {
    const verb = action === 'restore' ? 'восстановить' : 'архивировать';
    if (!window.confirm('Подтвердите: ' + verb + ' эту карточку?')) return;
    try {
      await window.SEGA_KB_API('/api/kb/items/' + encodeURIComponent(id) + '/' + action, { method: 'POST', body: { confirm: true } });
      await loadViewData(); await openCard(id); setStatus(action === 'restore' ? 'Карточка восстановлена.' : 'Карточка перемещена в архив.');
    } catch (error) { setStatus(error.message || 'Действие не выполнено', true); }
  }
  async function changeIssue(id, status) {
    let resolution = '';
    if (status !== 'new') {
      resolution = window.prompt('Кратко укажите, что проверено или исправлено:');
      if (!resolution || !resolution.trim()) return;
    }
    try {
      await window.SEGA_KB_API('/api/kb/issues/' + encodeURIComponent(id), { method: 'PATCH', body: { status, resolution } });
      await switchView('issues'); setStatus('Статус замечания сохранён в журнале.');
    } catch (error) { setStatus(error.message || 'Не удалось изменить замечание', true); }
  }
  async function switchView(view, skipGuard) {
    if (!skipGuard && !(await confirmCardLeave())) return;
    state.focusedItem = null; state.dirtyCard = false; state.cardSnapshot = null; state.cardSnapshotItemId = null; state.view = view;
    try {
      if (view === 'tree') {
        const payload = await window.SEGA_KB_API('/api/kb/seed');
        state.serverIssues = Array.isArray(payload.issues) ? payload.issues : [];
        const incomingVersion = payload.dataVersion || 'seed-v1';
        if (incomingVersion !== state.dataVersion) {
          state.dataVersion = incomingVersion;
          const rows = KBStructure.normalizeStructureRows(payload.rows);
          useRecords(rows);
          try { saveRecords(rows); } catch (_) {}
        }
      } else {
        if (view === 'counters') { const result = await window.SEGA_KB_API('/api/kb/counters'); state.counters = result.counters || []; }
        else await loadViewData();
        if (view === 'audit') { const result = await window.SEGA_KB_API('/api/kb/audit'); state.audit = result.audit || []; }
      }
    } catch (error) { setStatus(error.message || 'Не удалось загрузить раздел', true); }
    draw();
  }
  function draw() {
    drawViewNav();
    const treeEl = $('kb-tree'), statsEl = $('kb-stats');
    if (!treeEl) return;
    if (state.focusedItem) { drawCard(); return; }
    if (state.view === 'registry') { drawRegistry(); return; }
    if (state.view === 'issues') { drawIssues(); return; }
    if (state.view === 'audit') { drawAudit(); return; }
    if (state.view === 'counters') { drawCounters(); return; }
    if (state.view === 'migration') { drawMigration(); return; }
    if (!state.tree) return;
    const t = state.tree, query = state.query.trim(), matchSets = markMatchesAndAncestors(query);
    const { hits, reveal } = matchSets;
    const groups = [['Основные изделия', t.mainRoots], ['Прочие изделия и компоненты', t.otherRoots]];
    if (query) {
      const matches = state.records.filter(item => hits.has(item.id));
      if (!matches.length) treeEl.innerHTML = '<div class="kb-empty">Ничего не найдено по запросу «' + esc(query) + '».</div>';
      else {
        const pathSections = groups.map(([title, nodes]) => {
          const visibleRoots = nodes.filter(node => reveal.has(node.id));
          if (!visibleRoots.length) return '';
          return '<section class="kb-section"><h2 class="kb-section-title">' + esc(title) + '<span>' + visibleRoots.length + '</span></h2><div class="kb-root-list">' + visibleRoots.map(node => nodeHtml(node, new Set(), reveal, hits)).join('') + '</div></section>';
        }).join('');
        const reachable = new Set(), walk = node => { if (reachable.has(node.id)) return; reachable.add(node.id); for (const child of node.children) walk(child); };
        for (const [, roots] of groups) for (const node of roots) walk(node);
        const outside = matches.filter(item => !reachable.has(item.id));
        const outsideHtml = outside.length ? '<section class="kb-section kb-search-unrooted"><h2 class="kb-section-title">Найдено вне корректного дерева <span>' + outside.length + '</span></h2>' + outside.map(item => {
          const parentText = item.parents.length ? item.parents.join(', ') : 'Корневой элемент';
          return '<article class="kb-result has-issue"><strong>' + esc(item.designation || 'Без обозначения') + '</strong><span>' + esc(item.name || 'Без наименования') + '</span><small>Родители: ' + esc(parentText) + '</small></article>';
        }).join('') + '</section>' : '';
        treeEl.innerHTML = '<div class="kb-section-title kb-search-count">Найдено карточек: ' + matches.length + ' · совпадения подсвечены, пути раскрыты</div>' + pathSections + outsideHtml;
      }
    } else {
      const sections = groups.filter(g => g[1].length).map(([title, nodes]) => '<section class="kb-section"><h2 class="kb-section-title">' + esc(title) + '<span>' + nodes.length + '</span></h2><div class="kb-root-list">' + nodes.map(node => nodeHtml(node, new Set(), reveal, hits)).join('') + '</div></section>').join('');
      const issues = t.errors.length ? '<section class="kb-section kb-errors"><h2 class="kb-section-title">Ошибки структуры КД <span>' + t.errors.length + '</span></h2><div class="kb-issues-list">' + t.errors.map(errorHtml).join('') + '</div><p class="kb-issue-foot">Проблемные записи сохранены; автоматическое исправление и переименование не выполняются.</p></section>' : '';
      treeEl.innerHTML = sections + issues || '<div class="kb-empty">В структуре пока нет корневых записей.</div>';
    }
    statsEl.innerHTML = '<b>' + t.stats.records + '</b> записей <span>·</span> <b>' + t.stats.mainRoots + '</b> основных изделий <span>·</span> <b>' + t.stats.multiParent + '</b> с несколькими родителями' +
      (t.stats.errors ? '<div class="kb-warning">Проблем структуры: ' + t.stats.errors + (t.stats.legacy ? ' · старых обозначений ЛЭУТ: ' + t.stats.legacy : '') + '</div>' : '<div class="kb-ok">Ошибок структуры не найдено</div>');
  }
  function showWelcome(message) {
    $('kb-tree').innerHTML = '<div class="kb-welcome"><div class="kb-welcome-mark">КБ</div><h1>Структура изделий UZNTECH</h1><p>' + esc(message || 'Не удалось загрузить начальную структуру. Администратор может проверить встроенный источник проекта или выбрать JSON-книгу.') + '</p>' + (state.role === 'admin' ? '<button class="kb-button" type="button" data-kb-source-import>Проверить встроенный реестр (без файла)</button> <button class="kb-button" type="button" data-kb-import>Проверить свой JSON-файл…</button>' : '') + '</div>';
    $('kb-stats').textContent = 'Нет сохранённых данных';
  }
  async function open() {
    if (typeof window.SEGA_KB_API !== 'function' || !window.SEGA_KB_GET_ROLE || !window.SEGA_KB_GET_ROLE()) return;
    const currentUser = window.SEGA_KB_GET_UID && window.SEGA_KB_GET_UID();
    if (currentUser !== state.userId) { state.userId = currentUser; state.dataVersion = null; state.importApplied = false; state.records = []; state.tree = null; state.opened.clear(); state.pendingWorkbook = null; state.pendingSource = false; state.pendingPreviewHash = null; state.serverIssues = []; }
    $('kb-workspace').classList.remove('hidden');
    document.body.classList.add('kb-open');
    updateUsage(window.SEGA_KB_GET_USAGE && window.SEGA_KB_GET_USAGE());
    $('kb-access-open').classList.toggle('hidden', window.SEGA_KB_GET_ROLE() !== 'admin');
    $('kb-restore-trigger').classList.toggle('hidden', window.SEGA_KB_GET_ROLE() !== 'admin');
    $('kb-import-trigger').classList.toggle('hidden', window.SEGA_KB_GET_ROLE() !== 'admin');
    $('kb-source-import-trigger').classList.toggle('hidden', window.SEGA_KB_GET_ROLE() !== 'admin');
    $('kb-migration-trigger').classList.toggle('hidden', window.SEGA_KB_GET_ROLE() !== 'admin');
    state.role = window.SEGA_KB_GET_ROLE();
    $('kb-tools').classList.toggle('hidden', !['admin', 'editor'].includes(state.role));
    $('kb-tools').open = false;
    updateExportVisibility(state.role);
    $('kb-tree').innerHTML = '<div class="kb-empty">Проверяю доступ и загружаю структуру…</div>';
    try {
      const payload = await window.SEGA_KB_API('/api/kb/seed');
      state.role = payload.role;
      $('kb-tools').classList.toggle('hidden', !['admin', 'editor'].includes(state.role));
      state.importApplied = payload.importStatus === 'applied';
      updateExportVisibility(state.role);
      $('kb-source-import-trigger').classList.toggle('hidden', state.role !== 'admin' || state.importApplied);
      state.view = 'tree'; state.focusedItem = null;
      state.serverIssues = Array.isArray(payload.issues) ? payload.issues : [];
      document.querySelector('[data-kb-view="audit"]').classList.toggle('hidden', !['admin', 'editor'].includes(state.role));
      document.querySelector('[data-kb-view="counters"]').classList.toggle('hidden', state.role !== 'admin');
      $('kb-access-open').classList.toggle('hidden', state.role !== 'admin');
      $('kb-restore-trigger').classList.toggle('hidden', state.role !== 'admin');
      $('kb-import-trigger').classList.toggle('hidden', state.role !== 'admin');
      $('kb-migration-trigger').classList.toggle('hidden', state.role !== 'admin');
      const incomingVersion = payload.dataVersion || 'seed-v1';
      if (state.dataVersion !== incomingVersion) { state.dataVersion = incomingVersion; state.records = []; state.tree = null; state.opened.clear(); }
      if (!state.tree && !loadSaved()) {
        const rows = KBStructure.normalizeStructureRows(payload.rows);
        useRecords(rows);
        try { saveRecords(rows); }
        catch (e) { setStatus('Структура доступна для просмотра, но кэш браузера не сохранён: ' + e.message, true); }
      } else draw();
      if (!state.importApplied) setStatus(state.role === 'admin'
        ? 'Ознакомительный просмотр: серверных карточек ещё нет. Для сохранения нажмите «Импортировать встроенный реестр»; выбирать файл не нужно.'
        : 'Ознакомительный просмотр встроенного реестра. На сервере карточки ещё не сохранены.');
    } catch (error) {
      if (error.status === 403 || /нет доступа к КБ/i.test(error.message || '')) {
        clearLocalData(); close();
        $('btn-kb-open').classList.add('hidden');
        if (typeof window.SEGA_KB_REFRESH === 'function') window.SEGA_KB_REFRESH().catch(() => {});
        return;
      }
      showWelcome('Не получилось получить структуру (' + (error.message || 'ошибка сети') + '). Можно повторить позже или импортировать data.js вручную.');
    }
    setTimeout(() => $('kb-search').focus(), 40);
  }
  async function close() { if (!(await confirmCardLeave())) return; state.focusedItem = null; state.dirtyCard = false; $('kb-workspace').classList.add('hidden'); $('kb-access-dialog').classList.add('hidden'); document.body.classList.remove('kb-open'); }
  function showImportPreview(preview, databaseState = {}) {
    state.pendingPreviewHash = preview.sourceHash || null;
    state.pendingPersistedItems = Number(databaseState.persistedItems || 0);
    state.pendingSourceAlreadyApplied = databaseState.sourceAlreadyApplied === true;
    const s = preview.summary || {};
    state.pendingPreviewRows = Number(s.rows || 0);
    const typeLabels = { detail: 'Детали', assembly: 'Сборочные единицы', 'unknown/legacy': 'Тип не распознан (нужно проверить)' };
    const types = Object.entries(s.types || {}).map(([type, count]) => '<li>' + esc(typeLabels[type] || type) + ': <b>' + Number(count) + '</b></li>').join('');
    const mappings = (preview.legacyMappings || []).map(row => '<li><code>' + esc(row.oldIdentifier) + '</code> → <code>' + esc(row.newIdentifier) + '</code><span class="' + (row.status === 'ready' ? 'kb-import-ready' : 'kb-import-conflict') + '">' + (row.status === 'ready' ? 'конфликтов нет' : 'конфликт — миграция заблокирована') + '</span></li>').join('');
    const next = (preview.counters || []).map(row => '<li>' + esc(row.sourceType) + ': <code>' + esc(row.nextIdentifier || row.error || 'не определён') + '</code></li>').join('');
    const sourceStateAllowsApply = !state.pendingSource || (state.pendingPersistedItems === 0 && !state.pendingSourceAlreadyApplied);
    const canApply = (!!state.pendingWorkbook || state.pendingSource) && sourceStateAllowsApply && !!state.pendingPreviewHash && !(preview.duplicates || []).length
      && (preview.legacyMappings || []).every(row => row.status === 'ready')
      && (preview.counters || []).every(row => !row.error && !row.nextIdentifierConflict);
    const sourceDatabaseNote = state.pendingSource
      ? '<p class="kb-import-warning">Состояние серверной базы на момент preview: сохранённых карточек — <b>' + state.pendingPersistedItems + '</b>. ' + (state.pendingSourceAlreadyApplied ? 'Этот источник уже был применён; повторное заполнение не требуется.' : state.pendingPersistedItems ? 'Первичное заполнение заблокировано: существующие карточки не будут перезаписаны.' : 'Записей КБ ещё нет; отчёт можно отдельно подтвердить для первичного заполнения.') + '</p>'
      : '';
    const applyMessage = state.pendingSourceAlreadyApplied ? 'Источник уже применён; продолжайте штатную работу в КБ.'
      : state.pendingSource && state.pendingPersistedItems ? 'Заполнение заблокировано, поскольку серверная база уже содержит карточки.'
        : canApply ? 'Импорт сохранит записи из встроенной книги. После него для замены активных обозначений ЛЭУТ используйте отдельную кнопку «Заменить ЛЭУТ → ЦТНД».'
          : 'Импорт заблокирован: устраните дубли, конфликты или некорректные счётчики.';
    $('kb-tree').innerHTML = '<section class="kb-import-report"><h2>Предварительный отчёт импорта</h2><p class="kb-import-warning">Это только проверка: записи ещё не сохранены. ' + (state.pendingSource ? 'Используется встроенный источник проекта — файл выбирать не нужно.' : 'Проверяется выбранная вами JSON-книга.') + ' После импорта замена обозначений ЛЭУТ будет отдельным подтверждаемым действием.</p>' + sourceDatabaseNote +
      '<div class="kb-import-columns"><div><h3>Данные STORY</h3><ul><li>Записей: <b>' + Number(s.rows || 0) + '</b></li><li>Обозначений без дублей: <b>' + Number(s.uniqueDesignations || 0) + '</b></li><li>Пустых наименований: <b>' + Number(s.missingNames || 0) + '</b></li><li>Значений «Файл»: <b>' + Number(s.filenameValues || 0) + '</b></li><li>Сохранённых формул: <b>' + Number(s.filenameFormulas || 0) + '</b></li><li>Временных записей: <b>' + Number(s.temporaryRows || 0) + '</b></li><li>Ошибок структуры: <b>' + Number(s.structureErrors || 0) + '</b></li></ul><h3>Типы</h3><ul>' + types + '</ul></div>' +
      '<div><h3>Кандидаты миграции ЛЭУТ → ЦТНД</h3><ul>' + (mappings || '<li>Старых обозначений не найдено</li>') + '</ul><h3>Следующие номера (проверка)</h3><ul>' + next + '</ul><p>Переход группы при переполнении: +2 (фиксированное правило).</p><p>Ссылки на Google Диск пока не назначались; исходные значения «Файл» сохранены отдельно от будущего URL.</p></div></div>' +
      ((preview.legacyTextMentions || []).length ? '<details><summary>Упоминания ЛЭУТ в текстовых полях: ' + preview.legacyTextMentions.length + '</summary><ul>' + preview.legacyTextMentions.map(row => '<li>строка ' + Number(row.sourceRow) + ', ' + esc(row.field) + ': ' + esc(row.value) + '</li>').join('') + '</ul></details>' : '') +
      '<p class="kb-import-warning">' + applyMessage + '</p><button type="button" class="kb-button" data-kb-import-apply ' + (canApply ? '' : 'disabled') + '>Подтвердить импорт ' + Number(s.rows || 0) + ' строк</button></section>';
    $('kb-stats').innerHTML = '<b>' + Number(s.rows || 0) + '</b> строк в источнике · <b>' + Number(s.structureErrors || 0) + '</b> замечаний · предварительный просмотр';
    setStatus('Предварительный отчёт готов. База и локальный кэш не изменены.');
  }
  async function runMigrationPreview() {
    state.view = 'migration'; state.focusedItem = null; state.migrationPreview = null;
    draw(); setStatus('Проверяю активные обозначения, связи и старые текстовые значения…');
    try {
      const result = await window.SEGA_KB_API('/api/kb/migration/preview', { method: 'POST', body: {} });
      state.migrationPreview = result.preview; state.migrationStatus = result.migrationStatus || 'not-started'; draw();
      setStatus('Предварительный отчёт готов; изменения не применялись.');
    } catch (error) { setStatus(error.message || 'Не удалось подготовить отчёт миграции', true); }
  }
  async function applyMigration() {
    const preview = state.migrationPreview;
    if (!preview || !preview.canApply) return;
    const acknowledgeTextReferences = !!(preview.textReferenceCount && $('kb-migration-ack').checked);
    if (preview.textReferenceCount && !acknowledgeTextReferences) { setStatus('Подтвердите, что понимаете: исходные строки, заметки и старый журнал будут переписаны.', true); return; }
    if (!window.confirm('Полностью заменить ЛЭУТ на ЦТНД в данных КБ? Будет переписано ' + Number(preview.textOccurrenceCount || 0) + ' текстовых вхождений, включая исходные записи и старый журнал. Исходные тексты восстановить будет нельзя. Продолжить?')) return;
    try {
      const result = await window.SEGA_KB_API('/api/kb/migration/apply', { method: 'POST', body: { sourceHash: preview.sourceHash, confirm: true, acknowledgeTextReferences } });
      state.migrationStatus = result.migrationStatus;
      setStatus('Заменены все текстовые вхождения ЛЭУТ → ЦТНД (' + Number(result.textOccurrencesRewritten || 0) + '). Теперь требуется отдельная повторная проверка.');
      await runMigrationPreview();
    } catch (error) { setStatus(error.message || 'Миграция не применена', true); }
  }
  async function verifyMigration() {
    const preview = state.migrationPreview;
    if (!preview || preview.activeLegacyCount !== 0) return;
    if (preview.textReferenceCount) { setStatus('Полная проверка нашла оставшиеся вхождения ЛЭУТ. Запустите миграцию ещё раз.', true); return; }
    if (!window.confirm('Подтвердить повторную проверку всех текстовых полей КБ?')) return;
    try {
      const result = await window.SEGA_KB_API('/api/kb/migration/verify', { method: 'POST', body: { sourceHash: preview.sourceHash, confirm: true } });
      state.migrationStatus = result.migrationStatus;
      setStatus('Повторная проверка записана в журнал. Статус: ' + result.migrationStatus + '.');
      await runMigrationPreview();
    } catch (error) { setStatus(error.message || 'Проверка миграции не сохранена', true); }
  }
  async function runSourceImportPreview() {
    if (state.role !== 'admin') return;
    state.pendingWorkbook = null; state.pendingSource = true; state.pendingPreviewHash = null;
    setStatus('Проверяю встроенный исходный реестр проекта…');
    try {
      const result = await window.SEGA_KB_API('/api/kb/import/source-preview', { method: 'POST', body: {} });
      showImportPreview(result.preview, result.databaseState || {});
    } catch (error) {
      state.pendingSource = false;
      setStatus(error.message || 'Не удалось проверить встроенный источник реестра', true);
    }
  }
  function importFile(file) {
    if (!file) return;
    setStatus('Читаю «' + file.name + '»…');
    readText(file).then(async text => {
      let parsed = null;
      try { parsed = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (_) {}
      if (parsed && Array.isArray(parsed.sheets)) {
        if (state.role !== 'admin') throw new Error('JSON-книгу может проверять только администратор КБ');
        state.pendingWorkbook = parsed;
        state.pendingSource = false;
        state.pendingPreviewHash = null;
        const result = await window.SEGA_KB_API('/api/kb/import/preview', { method: 'POST', body: { workbook: parsed } });
        showImportPreview(result.preview);
        return;
      }
state.pendingWorkbook = null; state.pendingSource = false; state.pendingPreviewHash = null; state.serverIssues = [];
      const rows = KBStructure.parseStructureData(text);
      useRecords(rows);
      try { saveRecords(rows); setStatus('Импортировано и сохранено локально в этом браузере: ' + rows.length + ' записей.'); }
      catch (e) { setStatus('Данные загружены для просмотра, но браузер не смог их сохранить: ' + e.message, true); }
    }).catch(error => setStatus(error.message || 'Не удалось импортировать файл', true));
  }
  async function applyWorkbook() {
    if (state.role !== 'admin' || (!state.pendingWorkbook && !state.pendingSource) || !state.pendingPreviewHash) return;
    const rows = state.pendingSource ? state.pendingPreviewRows
      : (((state.pendingWorkbook.sheets.find(sheet => sheet.name === 'STORY') || {}).rows || []).length);
    const label = state.pendingSource ? 'встроенный исходный реестр проекта (файл выбирать не нужно)' : 'выбранную вами JSON-книгу';
    if (!window.confirm('Первично заполнить КБ: записать ' + rows + ' строк из ' + label + '? Это изменит серверную базу. После импорта активные обозначения ЛЭУТ можно будет отдельно заменить кнопкой «Заменить ЛЭУТ → ЦТНД». Исходные строки и текстовые упоминания не переписываются автоматически.')) return;
    const button = $('kb-tree').querySelector('[data-kb-import-apply]');
    if (button) button.disabled = true;
    setStatus('Сохраняю реестр и связи…');
    try {
      const result = await window.SEGA_KB_API(state.pendingSource ? '/api/kb/import/source-apply' : '/api/kb/import/apply', { method: 'POST', body: state.pendingSource
        ? { sourceHash: state.pendingPreviewHash, confirm: true }
        : { workbook: state.pendingWorkbook, sourceHash: state.pendingPreviewHash, confirm: true }
      });
      state.pendingWorkbook = null; state.pendingSource = false; state.pendingPreviewHash = null;
      const payload = await window.SEGA_KB_API('/api/kb/seed');
      state.importApplied = payload.importStatus === 'applied';
      $('kb-source-import-trigger').classList.toggle('hidden', state.role !== 'admin' || state.importApplied);
      state.dataVersion = payload.dataVersion || 'seed-v1';
      state.serverIssues = Array.isArray(payload.issues) ? payload.issues : [];
      const rows = KBStructure.normalizeStructureRows(payload.rows);
      useRecords(rows);
      try { saveRecords(rows); } catch (_) {}
      setStatus(result.alreadyApplied ? 'Этот встроенный реестр уже сохранён на сервере.' : 'Реестр сохранён на сервере: ' + rows.length + ' карточек. Чтобы заменить активные обозначения ЛЭУТ, отдельно нажмите «Заменить ЛЭУТ → ЦТНД» и подтвердите preview.');
    } catch (error) {
      setStatus(error.message || 'Не удалось сохранить импорт', true);
      if (button) button.disabled = false;
    }
  }
  function bytesBase64(bytes) {
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    return window.btoa(binary);
  }
  function drawKbRestorePreview(result) {
    const summary = result.summary || {};
    state.pendingRestore = { id: state.pendingRestore && state.pendingRestore.id, sourceHash: result.sourceHash, targetHash: result.targetHash, restoreHash: result.restoreHash, summary };
    $('kb-tree').innerHTML = '<section class="kb-import-report kb-restore-report"><h2>Предварительный просмотр восстановления</h2>' +
      '<p class="kb-import-warning">Это только проверка backup. Серверные записи пока не изменены.</p>' +
      '<div class="kb-import-columns"><div><h3>Содержимое backup</h3><ul><li>Карточек: <b>' + Number(summary.backupItems || 0) + '</b></li><li>Связей: <b>' + Number(summary.usages || 0) + '</b></li><li>Замечаний: <b>' + Number(summary.issues || 0) + '</b></li><li>Записей аудита: <b>' + Number(summary.auditRows || 0) + '</b></li><li>Привязок ролей: <b>' + Number(summary.roleAssignments || 0) + '</b></li></ul></div>' +
      '<div><h3>Текущее состояние сервера</h3><ul><li>Карточек сейчас: <b>' + Number(summary.currentItems || 0) + '</b></li><li>Дата backup: <b>' + esc(summary.exportedAt || 'не указана') + '</b></li></ul><p>Подтверждение заменит состояние КБ на снимок backup. Учётные записи, сессии и чаты SEGA-CHAT не затрагиваются; ваш текущий admin-доступ сохраняется.</p></div></div>' +
      '<p class="kb-import-warning">Восстановление намеренно заменит карточки, связи, замечания, аудит, счётчики, migration state и назначения ролей КБ из выбранного снимка. Проверьте дату и количество записей перед применением.</p>' +
      '<div class="kb-card-actions"><button type="button" class="kb-button" data-kb-restore-apply>Восстановить из этого backup</button><button type="button" class="kb-button secondary" data-kb-restore-cancel>Отменить</button></div></section>';
    $('kb-stats').innerHTML = '<b>' + Number(summary.backupItems || 0) + '</b> карточек в backup · на сервере сейчас <b>' + Number(summary.currentItems || 0) + '</b>';
    setStatus('Backup проверен. Для замены серверного реестра понадобится отдельное подтверждение.');
  }
  async function previewKbRestoreFile(file) {
    if (!file || state.role !== 'admin') return;
    let id = '';
    try {
      setStatus('Читаю файл backup…');
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!bytes.length || bytes.length > 64 * 1024 * 1024) throw new Error('Файл должен быть непустым JSON не больше 64 МБ');
      const chunkBytes = 256 * 1024, parts = Math.ceil(bytes.length / chunkBytes);
      const init = await window.SEGA_KB_API('/api/kb/restore/upload', { method: 'POST', body: { step: 'init', size: bytes.length, parts } });
      id = init.id;
      for (let i = 0; i < parts; i++) {
        const chunk = bytes.subarray(i * chunkBytes, Math.min(bytes.length, (i + 1) * chunkBytes));
        await window.SEGA_KB_API('/api/kb/restore/upload', { method: 'POST', body: { step: 'chunk', id, i, data: bytesBase64(chunk) } });
        if (i % 8 === 7 || i === parts - 1) setStatus('Загружено частей backup: ' + (i + 1) + ' из ' + parts + '…');
      }
      state.pendingRestore = { id };
      const preview = await window.SEGA_KB_API('/api/kb/restore/upload', { method: 'POST', body: { step: 'preview', id } });
      drawKbRestorePreview(preview);
    } catch (error) {
      if (id) window.SEGA_KB_API('/api/kb/restore/upload', { method: 'POST', body: { step: 'cancel', id } }).catch(() => {});
      state.pendingRestore = null;
      setStatus(error.message || 'Не удалось проверить JSON backup', true);
    }
  }
  async function cancelKbRestore() {
    const pending = state.pendingRestore;
    state.pendingRestore = null;
    if (pending && pending.id) {
      try { await window.SEGA_KB_API('/api/kb/restore/upload', { method: 'POST', body: { step: 'cancel', id: pending.id } }); } catch (_) {}
    }
    draw(); setStatus('Восстановление отменено; данные сервера не изменены.');
  }
  async function applyKbRestoreFromPreview() {
    const pending = state.pendingRestore;
    if (state.role !== 'admin' || !pending || !pending.sourceHash || !pending.targetHash || !pending.restoreHash) return;
    const message = 'Подтвердите полное восстановление КБ из backup: будут заменены карточки, связи, замечания, аудит, счётчики и назначения ролей КБ (' + Number(pending.summary.backupItems || 0) + ' карточек). Данные чатов и учётные записи SEGA-CHAT не меняются. Продолжить?';
    if (!window.confirm(message)) return;
    const button = $('kb-tree').querySelector('[data-kb-restore-apply]');
    if (button) button.disabled = true;
    setStatus('Восстанавливаю серверный снимок КБ…');
    try {
      const result = await window.SEGA_KB_API('/api/kb/restore/upload', { method: 'POST', body: {
        step: 'apply', id: pending.id, sourceHash: pending.sourceHash, targetHash: pending.targetHash,
        restoreHash: pending.restoreHash, confirm: true
      } });
      try { await window.SEGA_KB_API('/api/kb/restore/upload', { method: 'POST', body: { step: 'cancel', id: pending.id } }); } catch (_) {}
      state.pendingRestore = null;
      const payload = await window.SEGA_KB_API('/api/kb/seed');
      state.importApplied = payload.importStatus === 'applied';
      $('kb-source-import-trigger').classList.toggle('hidden', state.role !== 'admin' || state.importApplied);
      state.dataVersion = payload.dataVersion || 'seed-v1';
      state.serverIssues = Array.isArray(payload.issues) ? payload.issues : [];
      await loadViewData();
      state.view = 'tree'; state.focusedItem = null; state.tree = null;
      useRecords(KBStructure.normalizeStructureRows(payload.rows));
      setStatus('Backup восстановлен: ' + Number(result.summary.restoredItems || 0) + ' карточек. Учётные записи и чаты сохранены; операция внесена в журнал КБ.');
    } catch (error) {
      setStatus(error.message || 'Backup не восстановлен', true);
      if (button) button.disabled = false;
    }
  }
  async function openAccess() {
    if (state.role !== 'admin') return;
    $('kb-access-dialog').classList.remove('hidden');
    $('kb-access-list').innerHTML = '<div class="kb-empty">Загружаю участников…</div>';
    $('kb-access-status').textContent = '';
    try {
      const data = await window.SEGA_KB_API('/api/kb/access');
      const selfId = window.SEGA_KB_GET_UID && window.SEGA_KB_GET_UID();
      $('kb-access-list').innerHTML = (data.users || []).map(user => '<label class="kb-access-row"><span><b>' + esc(user.name) + '</b>' + (user.id === selfId ? '<small>это вы</small>' : '') + '</span><select data-kb-user="' + esc(user.id) + '" data-original="' + esc(user.role) + '">' +
        '<option value="">Нет доступа</option><option value="reader"' + (user.role === 'reader' ? ' selected' : '') + '>Читатель</option><option value="editor"' + (user.role === 'editor' ? ' selected' : '') + '>Редактор</option><option value="admin"' + (user.role === 'admin' ? ' selected' : '') + '>Администратор КБ</option></select></label>').join('') || '<div class="kb-empty">Нет участников.</div>';
    } catch (error) { $('kb-access-list').innerHTML = '<div class="kb-error-text">' + esc(error.message) + '</div>'; }
  }
  async function saveAccess() {
    if (state.role !== 'admin') return;
    const button = $('kb-access-save'); button.disabled = true;
    $('kb-access-status').textContent = 'Сохраняю…';
    try {
      const selects = [...$('kb-access-list').querySelectorAll('[data-kb-user]')];
      const changed = selects.filter(el => el.value !== el.dataset.original)
        .sort((a, b) => (a.value === 'admin' ? 0 : 1) - (b.value === 'admin' ? 0 : 1));
      for (const el of changed) await window.SEGA_KB_API('/api/kb/access', { method: 'POST', body: { userId: el.dataset.kbUser, role: el.value } });
      $('kb-access-status').textContent = changed.length ? 'Права сохранены.' : 'Изменений нет.';
      if (typeof window.SEGA_KB_REFRESH === 'function') await window.SEGA_KB_REFRESH();
      await openAccess();
    } catch (error) { $('kb-access-status').textContent = error.message || 'Не удалось сохранить права'; }
    button.disabled = false;
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('btn-kb-open').addEventListener('click', open);
    $('kb-close').addEventListener('click', close);
    $('kb-tools-menu').addEventListener('click', event => { if (event.target.closest('button')) $('kb-tools').open = false; });
    document.addEventListener('click', event => { if (!$('kb-tools').contains(event.target)) $('kb-tools').open = false; });
    window.addEventListener('beforeunload', event => { if (!state.dirtyCard) return; event.preventDefault(); event.returnValue = 'В карточку внесены изменения, сохраните их.'; });
    $('kb-access-open').addEventListener('click', async () => { if (await confirmCardLeave()) openAccess(); });
    $('kb-access-close').addEventListener('click', () => $('kb-access-dialog').classList.add('hidden'));
    $('kb-access-save').addEventListener('click', saveAccess);
    $('kb-import-trigger').addEventListener('click', () => $('kb-file').click());
    $('kb-source-import-trigger').addEventListener('click', runSourceImportPreview);
    $('kb-migration-trigger').addEventListener('click', runMigrationPreview);
    $('kb-export-json').addEventListener('click', () => downloadKbExport('json'));
    $('kb-export-csv').addEventListener('click', () => downloadKbExport('csv'));
    $('kb-export-xlsx').addEventListener('click', () => downloadKbExport('xlsx'));
    $('kb-restore-trigger').addEventListener('click', () => $('kb-restore-file').click());
    $('kb-restore-file').addEventListener('change', event => { previewKbRestoreFile(event.target.files && event.target.files[0]); event.target.value = ''; });
    document.querySelectorAll('[data-kb-view]').forEach(button => button.addEventListener('click', () => switchView(button.dataset.kbView)));
    $('kb-tree').addEventListener('input', event => { if (event.target.closest('#kb-card-designation, #kb-card-name, #kb-card-type, #kb-card-drive, #kb-card-notes, #kb-card-parents')) updateCardDirty(); });
    $('kb-tree').addEventListener('change', event => {
      if (event.target.closest('#kb-card-designation, #kb-card-name, #kb-card-type, #kb-card-drive, #kb-card-notes, #kb-card-parents')) updateCardDirty();
      if (event.target.id === 'kb-filter-type') state.typeFilter = event.target.value;
      else if (event.target.id === 'kb-filter-status') state.statusFilter = event.target.value;
      else if (event.target.id === 'kb-filter-sort') state.sortBy = event.target.value;
      else return;
      draw();
    });
    $('kb-tree').addEventListener('click', async event => {
      const button = event.target.closest('[data-kb-toggle], [data-kb-import], [data-kb-source-import], [data-kb-import-apply], [data-kb-drive-copy], [data-kb-drive-share], [data-kb-restore-apply], [data-kb-restore-cancel], [data-kb-card], [data-kb-back], [data-kb-save-card], [data-kb-available], [data-kb-delete], [data-kb-archive], [data-kb-issue], [data-kb-issue-filter], [data-kb-create], [data-kb-create-main], [data-kb-create-save], [data-kb-migration-apply], [data-kb-migration-verify], [data-kb-counter-save], [data-kb-issue-recheck], [data-kb-issue-recheck-apply]');
      if (!button) return;
      if (button.hasAttribute('data-kb-import')) { $('kb-file').click(); return; }
      if (button.hasAttribute('data-kb-source-import')) { runSourceImportPreview(); return; }
      if (button.hasAttribute('data-kb-import-apply')) { applyWorkbook(); return; }
      if (button.hasAttribute('data-kb-drive-copy')) { const link = safeDriveLink(button.dataset.driveUrl); if (link) copyDriveLink(link); return; }
      if (button.hasAttribute('data-kb-drive-share')) { const link = safeDriveLink(button.dataset.driveUrl); if (link) shareDriveLink(link, state.focusedItem && state.focusedItem.designation); return; }
      if (button.hasAttribute('data-kb-restore-apply')) { applyKbRestoreFromPreview(); return; }
      if (button.hasAttribute('data-kb-restore-cancel')) { cancelKbRestore(); return; }
      if (button.hasAttribute('data-kb-card')) { openCard(button.dataset.kbCard); return; }
      if (button.hasAttribute('data-kb-create')) { if (!(await confirmCardLeave())) return; state.focusedItem = { isNew: true }; state.dirtyCard = false; state.cardSnapshot = null; draw(); return; }
      if (button.hasAttribute('data-kb-create-main')) { if (!(await confirmCardLeave())) return; state.focusedItem = { isNew: true, isNewMain: true }; state.dirtyCard = false; state.cardSnapshot = null; draw(); return; }
      if (button.hasAttribute('data-kb-create-save')) { createCard(); return; }
      if (button.hasAttribute('data-kb-migration-apply')) { applyMigration(); return; }
      if (button.hasAttribute('data-kb-migration-verify')) { verifyMigration(); return; }
      if (button.hasAttribute('data-kb-counter-save')) { saveCounter(button.dataset.kbCounterSave); return; }
      if (button.hasAttribute('data-kb-issue-recheck')) { runIssueRecheck(); return; }
      if (button.hasAttribute('data-kb-issue-recheck-apply')) { applyIssueRecheck(); return; }
      if (button.hasAttribute('data-kb-back')) { switchView('registry'); return; }
      if (button.hasAttribute('data-kb-save-card')) { saveCard(button.dataset.kbSaveCard); return; }
      if (button.hasAttribute('data-kb-available')) { markNumberAvailable(button.dataset.kbAvailable); return; }
      if (button.hasAttribute('data-kb-delete')) { deleteCard(button.dataset.kbDelete); return; }
      if (button.hasAttribute('data-kb-archive')) { if (await confirmCardLeave()) toggleArchive(button.dataset.kbArchive, button.dataset.nextArchive); return; }
      if (button.hasAttribute('data-kb-issue')) { changeIssue(button.dataset.kbIssue, button.dataset.nextIssue); return; }
      if (button.hasAttribute('data-kb-issue-filter')) { state.showClosedIssues = !state.showClosedIssues; switchView('issues'); return; }
      const id = button.getAttribute('data-kb-toggle');
      if (state.opened.has(id)) state.opened.delete(id); else state.opened.add(id);
      draw();
    });
    $('kb-file').addEventListener('change', event => { importFile(event.target.files && event.target.files[0]); event.target.value = ''; });
    $('kb-search').addEventListener('input', event => { state.query = event.target.value.trim(); draw(); });
    $('kb-expand-all').addEventListener('click', () => { if (state.tree) { for (const item of state.records) state.opened.add(item.id); draw(); } });
    $('kb-collapse-all').addEventListener('click', () => { state.opened.clear(); draw(); });
    window.addEventListener('sega:usage', event => updateUsage(event.detail));
    window.addEventListener('sega:kb-role', event => {
      state.role = event.detail || null;
      updateExportVisibility(state.role);
      $('kb-tools').classList.toggle('hidden', !['admin', 'editor'].includes(state.role));
      if (!['admin', 'editor'].includes(state.role)) $('kb-tools').open = false;
      $('btn-kb-open').classList.toggle('hidden', !state.role);
      $('kb-access-open').classList.toggle('hidden', state.role !== 'admin');
      $('kb-restore-trigger').classList.toggle('hidden', state.role !== 'admin');
      $('kb-import-trigger').classList.toggle('hidden', state.role !== 'admin');
      $('kb-source-import-trigger').classList.toggle('hidden', state.role !== 'admin' || state.importApplied);
      $('kb-migration-trigger').classList.toggle('hidden', state.role !== 'admin');
      document.querySelector('[data-kb-view="counters"]').classList.toggle('hidden', state.role !== 'admin');
      if (!state.role) { clearLocalData(); close(); state.pendingWorkbook = null; state.pendingSource = false; state.pendingPreviewHash = null; state.serverIssues = []; }
    });
    document.addEventListener('keydown', event => { if (event.key === 'Escape') {
      if (!$('kb-access-dialog').classList.contains('hidden')) $('kb-access-dialog').classList.add('hidden');
      else if (!$('kb-workspace').classList.contains('hidden')) close();
    }});
  });
})();
