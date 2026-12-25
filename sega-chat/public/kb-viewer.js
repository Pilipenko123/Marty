/* KB-UZNTECH: isolated first-stage structure viewer and role manager. */
(function () {
  'use strict';
  const KEY = 'sega.kbuzntech.structure.v1';
  const $ = id => document.getElementById(id);
  const state = { records: [], tree: null, opened: new Set(), query: '', role: null, userId: null, dataVersion: null, pendingWorkbook: null, pendingPreviewHash: null, serverIssues: [] };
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
  function draw() {
    const treeEl = $('kb-tree'), statsEl = $('kb-stats');
    if (!treeEl || !state.tree) return;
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
    $('kb-tree').innerHTML = '<div class="kb-welcome"><div class="kb-welcome-mark">КБ</div><h1>Структура изделий UZNTECH</h1><p>' + esc(message || 'Не удалось загрузить начальную структуру. Импортируйте data.js или JSON. JavaScript-код из файла не исполняется.') + '</p><button class="kb-button" type="button" data-kb-import>Выбрать файл</button></div>';
    $('kb-stats').textContent = 'Нет сохранённых данных';
  }
  async function open() {
    if (typeof window.SEGA_KB_API !== 'function' || !window.SEGA_KB_GET_ROLE || !window.SEGA_KB_GET_ROLE()) return;
    const currentUser = window.SEGA_KB_GET_UID && window.SEGA_KB_GET_UID();
    if (currentUser !== state.userId) { state.userId = currentUser; state.dataVersion = null; state.records = []; state.tree = null; state.opened.clear(); state.pendingWorkbook = null; state.pendingPreviewHash = null; state.serverIssues = []; }
    $('kb-workspace').classList.remove('hidden');
    document.body.classList.add('kb-open');
    updateUsage(window.SEGA_KB_GET_USAGE && window.SEGA_KB_GET_USAGE());
    $('kb-access-open').classList.toggle('hidden', window.SEGA_KB_GET_ROLE() !== 'admin');
    $('kb-import-trigger').classList.toggle('hidden', window.SEGA_KB_GET_ROLE() !== 'admin');
    state.role = window.SEGA_KB_GET_ROLE();
    $('kb-tree').innerHTML = '<div class="kb-empty">Проверяю доступ и загружаю структуру…</div>';
    try {
      const payload = await window.SEGA_KB_API('/api/kb/seed');
      state.role = payload.role;
      state.serverIssues = Array.isArray(payload.issues) ? payload.issues : [];
      $('kb-access-open').classList.toggle('hidden', state.role !== 'admin');
      $('kb-import-trigger').classList.toggle('hidden', state.role !== 'admin');
      const incomingVersion = payload.dataVersion || 'seed-v1';
      if (state.dataVersion !== incomingVersion) { state.dataVersion = incomingVersion; state.records = []; state.tree = null; state.opened.clear(); }
      if (!state.tree && !loadSaved()) {
        const rows = KBStructure.normalizeStructureRows(payload.rows);
        useRecords(rows);
        try { saveRecords(rows); setStatus('Начальная структура сохранена в кэше этого браузера.'); }
        catch (e) { setStatus('Структура доступна для просмотра, но кэш браузера не сохранён: ' + e.message, true); }
      } else draw();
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
  function close() { $('kb-workspace').classList.add('hidden'); $('kb-access-dialog').classList.add('hidden'); document.body.classList.remove('kb-open'); }
  function showImportPreview(preview) {
    state.pendingPreviewHash = preview.sourceHash || null;
    const s = preview.summary || {};
    const typeLabels = { detail: 'Детали', assembly: 'Сборочные единицы', 'unknown/legacy': 'Тип не указан / legacy' };
    const types = Object.entries(s.types || {}).map(([type, count]) => '<li>' + esc(typeLabels[type] || type) + ': <b>' + Number(count) + '</b></li>').join('');
    const mappings = (preview.legacyMappings || []).map(row => '<li><code>' + esc(row.oldIdentifier) + '</code> → <code>' + esc(row.newIdentifier) + '</code><span class="' + (row.status === 'ready' ? 'kb-import-ready' : 'kb-import-conflict') + '">' + (row.status === 'ready' ? 'конфликтов нет' : 'конфликт — миграция заблокирована') + '</span></li>').join('');
    const next = (preview.counters || []).map(row => '<li>' + esc(row.sourceType) + ': <code>' + esc(row.nextIdentifier || row.error || 'не определён') + '</code></li>').join('');
    const canApply = !!state.pendingWorkbook && !!state.pendingPreviewHash && !(preview.duplicates || []).length
      && (preview.legacyMappings || []).every(row => row.status === 'ready')
      && (preview.counters || []).every(row => !row.error && !row.nextIdentifierConflict);
    $('kb-tree').innerHTML = '<section class="kb-import-report"><h2>Предварительный отчёт импорта</h2><p class="kb-import-warning">Это только проверка: записи не сохранены и обозначения не изменены.</p>' +
      '<div class="kb-import-columns"><div><h3>Данные STORY</h3><ul><li>Записей: <b>' + Number(s.rows || 0) + '</b></li><li>Обозначений без дублей: <b>' + Number(s.uniqueDesignations || 0) + '</b></li><li>Пустых наименований: <b>' + Number(s.missingNames || 0) + '</b></li><li>Значений «Файл»: <b>' + Number(s.filenameValues || 0) + '</b></li><li>Сохранённых формул: <b>' + Number(s.filenameFormulas || 0) + '</b></li><li>Временных записей: <b>' + Number(s.temporaryRows || 0) + '</b></li><li>Ошибок структуры: <b>' + Number(s.structureErrors || 0) + '</b></li></ul><h3>Типы</h3><ul>' + types + '</ul></div>' +
      '<div><h3>Кандидаты миграции ЛЭУТ → ЦТНД</h3><ul>' + (mappings || '<li>Старых обозначений не найдено</li>') + '</ul><h3>Следующие номера (проверка)</h3><ul>' + next + '</ul><p>Переход группы при переполнении: +' + Number((preview.rollover || {}).groupIncrement || 0) + ' (настраиваемое правило).</p><p>Ссылки на Google Диск пока не назначались; исходные значения «Файл» сохранены отдельно от будущего URL.</p></div></div>' +
      ((preview.legacyTextMentions || []).length ? '<details><summary>Упоминания ЛЭУТ в текстовых полях: ' + preview.legacyTextMentions.length + '</summary><ul>' + preview.legacyTextMentions.map(row => '<li>строка ' + Number(row.sourceRow) + ', ' + esc(row.field) + ': ' + esc(row.value) + '</li>').join('') + '</ul></details>' : '') +
      '<p class="kb-import-warning">' + (canApply ? 'Импорт сохранит исходные обозначения; переименование ЛЭУТ будет отдельным этапом.' : 'Импорт заблокирован: устраните дубли, конфликты или некорректные счётчики.') + '</p><button type="button" class="kb-button" data-kb-import-apply ' + (canApply ? '' : 'disabled') + '>Подтвердить импорт ' + Number(s.rows || 0) + ' строк</button></section>';
    $('kb-stats').innerHTML = '<b>' + Number(s.rows || 0) + '</b> строк в источнике · <b>' + Number(s.structureErrors || 0) + '</b> замечаний · предварительный просмотр';
    setStatus('Предварительный отчёт готов. База и локальный кэш не изменены.');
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
        state.pendingPreviewHash = null;
        const result = await window.SEGA_KB_API('/api/kb/import/preview', { method: 'POST', body: { workbook: parsed } });
        showImportPreview(result.preview);
        return;
      }
      state.pendingWorkbook = null; state.pendingPreviewHash = null; state.serverIssues = [];
      const rows = KBStructure.parseStructureData(text);
      useRecords(rows);
      try { saveRecords(rows); setStatus('Импортировано и сохранено локально в этом браузере: ' + rows.length + ' записей.'); }
      catch (e) { setStatus('Данные загружены для просмотра, но браузер не смог их сохранить: ' + e.message, true); }
    }).catch(error => setStatus(error.message || 'Не удалось импортировать файл', true));
  }
  async function applyWorkbook() {
    if (state.role !== 'admin' || !state.pendingWorkbook || !state.pendingPreviewHash) return;
    if (!window.confirm('Импортировать ' + (state.pendingWorkbook.sheets.find(sheet => sheet.name === 'STORY') || {}).rows.length + ' строк в КБ? Источник сохранится, старые обозначения пока останутся до отдельной миграции.')) return;
    const button = $('kb-tree').querySelector('[data-kb-import-apply]');
    if (button) button.disabled = true;
    setStatus('Сохраняю реестр и связи…');
    try {
      const result = await window.SEGA_KB_API('/api/kb/import/apply', { method: 'POST', body: {
        workbook: state.pendingWorkbook, sourceHash: state.pendingPreviewHash, confirm: true
      } });
      state.pendingWorkbook = null; state.pendingPreviewHash = null;
      const payload = await window.SEGA_KB_API('/api/kb/seed');
      state.dataVersion = payload.dataVersion || 'seed-v1';
      state.serverIssues = Array.isArray(payload.issues) ? payload.issues : [];
      const rows = KBStructure.normalizeStructureRows(payload.rows);
      useRecords(rows);
      try { saveRecords(rows); } catch (_) {}
      setStatus(result.alreadyApplied ? 'Эта версия книги уже была импортирована.' : 'Реестр сохранён в КБ: ' + rows.length + ' карточек. Старые обозначения ожидают отдельной миграции.');
    } catch (error) {
      setStatus(error.message || 'Не удалось сохранить импорт', true);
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
    $('kb-access-open').addEventListener('click', openAccess);
    $('kb-access-close').addEventListener('click', () => $('kb-access-dialog').classList.add('hidden'));
    $('kb-access-save').addEventListener('click', saveAccess);
    $('kb-import-trigger').addEventListener('click', () => $('kb-file').click());
    $('kb-tree').addEventListener('click', event => {
      const button = event.target.closest('[data-kb-toggle], [data-kb-import], [data-kb-import-apply]');
      if (!button) return;
      if (button.hasAttribute('data-kb-import')) { $('kb-file').click(); return; }
      if (button.hasAttribute('data-kb-import-apply')) { applyWorkbook(); return; }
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
      $('btn-kb-open').classList.toggle('hidden', !state.role);
      $('kb-access-open').classList.toggle('hidden', state.role !== 'admin');
      $('kb-import-trigger').classList.toggle('hidden', state.role !== 'admin');
      if (!state.role) { clearLocalData(); close(); state.pendingWorkbook = null; state.pendingPreviewHash = null; state.serverIssues = []; }
    });
    document.addEventListener('keydown', event => { if (event.key === 'Escape') {
      if (!$('kb-access-dialog').classList.contains('hidden')) $('kb-access-dialog').classList.add('hidden');
      else if (!$('kb-workspace').classList.contains('hidden')) close();
    }});
  });
})();
