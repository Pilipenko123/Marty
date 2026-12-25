/* KB-UZNTECH: isolated, browser-local first-stage structure viewer. */
(function () {
  'use strict';
  const KEY = 'sega.kbuzntech.structure.v1';
  const $ = id => document.getElementById(id);
  const state = { records: [], tree: null, opened: new Set(), query: '' };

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
  function saveRecords(records) {
    try { localStorage.setItem(KEY, JSON.stringify(records)); }
    catch (_) { throw new Error('Недостаточно места в хранилище браузера — импорт не сохранён'); }
  }
  function useRecords(records) {
    state.records = records;
    state.tree = KBStructure.buildStructureTree(records);
    state.opened.clear();
    draw();
  }
  function loadSaved() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return false;
      useRecords(KBStructure.normalizeStructureRows(JSON.parse(raw)));
      return true;
    } catch (_) { localStorage.removeItem(KEY); return false; }
  }
  function markMatchesAndAncestors(query) {
    const matching = new Set();
    if (!query) return matching;
    const q = query.toLocaleLowerCase('ru');
    for (const item of state.records) if ((item.id + ' ' + item.name).toLocaleLowerCase('ru').includes(q)) matching.add(item.id);
    for (const id of [...matching]) {
      const todo = [id], visited = new Set();
      while (todo.length) {
        const current = todo.pop(); if (visited.has(current)) continue; visited.add(current);
        const item = state.tree.map.get(current);
        if (!item) continue;
        for (const parentId of item.parents) {
          if (state.tree.map.has(parentId)) { matching.add(parentId); todo.push(parentId); }
        }
      }
    }
    return matching;
  }
  function nodeHtml(node, path, reveal) {
    const cycle = path.has(node.id);
    const children = cycle ? [] : node.children;
    const hasChildren = children.length > 0;
    const isOpen = hasChildren && (state.opened.has(node.id) || (reveal && reveal.has(node.id)));
    const nextPath = new Set(path); nextPath.add(node.id);
    const highlighted = reveal && reveal.has(node.id) && state.query;
    const label = esc(node.name || 'Без наименования');
    const childBody = isOpen ? '<div class="kb-children">' + children.map(child => nodeHtml(child, nextPath, reveal)).join('') + '</div>' : '';
    return '<div class="kb-node' + (highlighted ? ' is-match' : '') + '">' +
      '<div class="kb-node-row">' +
      (hasChildren ? '<button class="kb-toggle" type="button" data-kb-toggle="' + esc(node.id) + '" aria-expanded="' + isOpen + '" aria-label="' + (isOpen ? 'Свернуть' : 'Раскрыть') + '">' + (isOpen ? '−' : '+') + '</button>' : '<span class="kb-toggle-spacer"></span>') +
      '<span class="kb-node-code">' + esc(node.id) + '</span><span class="kb-node-name">' + label + '</span>' +
      (node.parents.length > 1 ? '<span class="kb-multiparent" title="Несколько родителей">' + node.parents.length + ' род.</span>' : '') +
      (cycle ? '<span class="kb-cycle">цикл</span>' : '') +
      '</div>' + childBody + '</div>';
  }
  function draw() {
    const treeEl = $('kb-tree'), statsEl = $('kb-stats');
    if (!treeEl || !state.tree) return;
    const t = state.tree, query = state.query.trim(), reveal = markMatchesAndAncestors(query);
    const groups = [
      ['Основные изделия', t.mainRoots],
      ['Прочие изделия и компоненты', t.otherRoots],
      ['Связанные циклом записи', t.detached]
    ];
    if (query) {
      const matches = state.records.filter(x => (x.id + ' ' + x.name).toLocaleLowerCase('ru').includes(query.toLocaleLowerCase('ru')));
      if (!matches.length) treeEl.innerHTML = '<div class="kb-empty">Ничего не найдено по запросу «' + esc(query) + '».</div>';
      else treeEl.innerHTML = '<div class="kb-section-title">Результаты поиска · ' + matches.length + '</div>' + matches.map(item => {
        const parentText = item.parents.length ? item.parents.join(', ') : 'Корневой элемент';
        return '<article class="kb-result"><strong>' + esc(item.id) + '</strong><span>' + esc(item.name || 'Без наименования') + '</span><small>Родители: ' + esc(parentText) + '</small></article>';
      }).join('');
    } else {
      treeEl.innerHTML = groups.filter(g => g[1].length).map(([title, nodes]) => '<section class="kb-section"><h2 class="kb-section-title">' + esc(title) + '<span>' + nodes.length + '</span></h2><div class="kb-root-list">' + nodes.map(node => nodeHtml(node, new Set(), reveal)).join('') + '</div></section>').join('') || '<div class="kb-empty">В структуре пока нет корневых записей.</div>';
    }
    statsEl.innerHTML = '<b>' + t.stats.records + '</b> записей <span>·</span> <b>' + t.stats.roots + '</b> корневых <span>·</span> <b>' + t.stats.multiParent + '</b> с несколькими родителями' + (t.missingParents.length ? '<div class="kb-warning">Не найдены родительские записи: ' + t.missingParents.length + '</div>' : '');
  }
  function showWelcome(message) {
    $('kb-tree').innerHTML = '<div class="kb-welcome"><div class="kb-welcome-mark">KB</div><h1>Структура изделий UZNTECH</h1><p>' + esc(message || 'Не удалось загрузить начальные данные. Импортируйте подготовленный data.js или JSON-массив записей. JavaScript-код из файла не исполняется.') + '</p><button class="kb-button" type="button" data-kb-import>Выбрать файл</button></div>';
    $('kb-stats').textContent = 'Нет сохранённых данных';
  }
  function open() {
    $('kb-workspace').classList.remove('hidden');
    document.body.classList.add('kb-open');
    if (!state.tree && !loadSaved()) {
      $('kb-tree').innerHTML = '<div class="kb-empty">Загружаю начальную структуру…</div>';
      if (typeof window.SEGA_KB_API === 'function') {
        window.SEGA_KB_API('/api/kb/seed').then(payload => {
          if (state.tree) return;
          const rows = KBStructure.normalizeStructureRows(payload && payload.rows);
          useRecords(rows);
          try { saveRecords(rows); setStatus('Начальная структура сохранена только в этом браузере.'); }
          catch (e) { setStatus('Структура загружена для просмотра, но браузер не смог сохранить её: ' + e.message, true); }
        }).catch(error => {
          if (!state.tree) showWelcome('Не получилось получить начальную структуру (' + (error.message || 'ошибка сети') + '). Можно повторить позже или импортировать data.js вручную.');
        });
      } else showWelcome();
    }
    setTimeout(() => $('kb-search').focus(), 40);
  }
  function close() { $('kb-workspace').classList.add('hidden'); document.body.classList.remove('kb-open'); }
  function importFile(file) {
    if (!file) return;
    setStatus('Читаю «' + file.name + '»…');
    readText(file).then(text => {
      const rows = KBStructure.parseStructureData(text);
      useRecords(rows);
      try { saveRecords(rows); setStatus('Импортировано и сохранено локально в этом браузере: ' + rows.length + ' записей.'); }
      catch (e) { setStatus('Данные загружены для просмотра, но браузер не смог их сохранить: ' + e.message, true); }
    }).catch(error => setStatus(error.message || 'Не удалось импортировать файл', true));
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('btn-kb-open').addEventListener('click', open);
    $('kb-close').addEventListener('click', close);
    $('kb-import-trigger').addEventListener('click', () => $('kb-file').click());
    $('kb-tree').addEventListener('click', event => {
      const button = event.target.closest('[data-kb-toggle], [data-kb-import]');
      if (!button) return;
      if (button.hasAttribute('data-kb-import')) { $('kb-file').click(); return; }
      const id = button.getAttribute('data-kb-toggle');
      if (state.opened.has(id)) state.opened.delete(id); else state.opened.add(id);
      draw();
    });
    $('kb-file').addEventListener('change', event => { importFile(event.target.files && event.target.files[0]); event.target.value = ''; });
    $('kb-search').addEventListener('input', event => { state.query = event.target.value; draw(); });
    $('kb-expand-all').addEventListener('click', () => { if (state.tree) { for (const item of state.records) state.opened.add(item.id); draw(); } });
    $('kb-collapse-all').addEventListener('click', () => { state.opened.clear(); draw(); });
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && !$('kb-workspace').classList.contains('hidden')) close(); });
  });
})();
