(function () {
  'use strict';

  const CONFIG = {
    STALE_DAYS: 7,
    BROWSE: 'https://halyklife.atlassian.net/browse/',
    DATA_URL: 'data/board.json',
    // Статусы из категории Done в Jira, которые на этой доске на самом деле активные.
    DONE_CATEGORY_BUT_ACTIVE: ['Целевой бэклог', 'Актуализация', 'В разработке', 'Тестирование'],
    BACKLOG: ['Бэклог', 'Целевой бэклог'],
    REFRESH_MS: 5 * 60 * 1000
  };
  const S = { focus: 'attention', person: '', q: '', hideBacklog: false, period: 1, kind: 'all' };
  const D = { status: 'loading', issues: [], changes: [], meta: null };

  const $ = (sel) => document.querySelector(sel);
  const all = (sel) => Array.from(document.querySelectorAll(sel));
  const pad = (n) => String(n).padStart(2, '0');
  const fmtDate = (s) => { if (!s) return ''; const p = String(s).slice(0, 10).split('-'); return p.length === 3 ? p[2] + '.' + p[1] + '.' + p[0] : String(s); };
  const fmtDT = (s) => { const t = new Date(s); return isNaN(t) ? '' : pad(t.getDate()) + '.' + pad(t.getMonth() + 1) + ' ' + pad(t.getHours()) + ':' + pad(t.getMinutes()); };
  const fmtFull = (s) => { const t = new Date(s); return isNaN(t) ? '' : pad(t.getDate()) + '.' + pad(t.getMonth() + 1) + '.' + t.getFullYear() + ' ' + pad(t.getHours()) + ':' + pad(t.getMinutes()); };
  const plural = (n, a, b, c) => { const m10 = n % 10, m100 = n % 100; return m10 === 1 && m100 !== 11 ? a : (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) ? b : c; };
  const FOCUS = { attention: 'Требуют внимания', blocked: 'С блокером', stale: 'Зависшие', unassigned: 'Без исполнителя', overdue: 'Просроченные', all: 'Все активные' };
  const SECTIONS = ['zayavki', 'lenta', 'ispolniteli'];

  function el(tag, cls, txt) { const e = document.createElement(tag); if (cls) e.className = cls; if (txt !== undefined && txt !== null) e.textContent = String(txt); return e; }

  // ---------- Правила контроля (из PRD) ----------
  function classify(active, now) {
    const d = new Date(now);
    const today = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
    return active.map((r) => {
      const idle = r.updated ? Math.floor((now - Date.parse(r.updated)) / 86400000) : null;
      const open = (r.blocked_by || []).filter((l) => l.cat !== 'done' || CONFIG.DONE_CATEGORY_BUT_ACTIVE.includes(l.status));
      let overdueDays = 0;
      if (r.due) {
        const p = String(r.due).split('-').map(Number);
        const due = Date.UTC(p[0], p[1] - 1, p[2]);
        if (due < today) overdueDays = Math.round((today - due) / 86400000);
      }
      const flagged = !!r.flagged;
      const blocked = flagged || open.length > 0;
      const stale = idle !== null && idle > CONFIG.STALE_DAYS;
      const unassigned = !r.assignee;
      const overdue = overdueDays > 0;
      const reasons = [];
      if (blocked) reasons.push('Блокер');
      if (overdue) reasons.push('Просрочена');
      if (stale) reasons.push('Без движения');
      if (unassigned) reasons.push('Без исполнителя');
      const blockers = (flagged ? ['флаг «Impediment»'] : []).concat(open.map((l) => l.key + ' (' + l.status + ')')).join(', ');
      return {
        key: r.key, summary: r.summary || '', status: r.status || '', assignee: r.assignee || '', due: r.due || '', labels: r.labels || '',
        idle_days: idle, overdue_days: overdueDays,
        blocked: blocked ? 1 : 0, stale: stale ? 1 : 0, unassigned: unassigned ? 1 : 0, overdue: overdue ? 1 : 0,
        attention: reasons.length ? 1 : 0, reasons, blockers,
        score: (blocked ? 8 : 0) + (overdue ? 4 : 0) + (stale ? 2 : 0) + (unassigned ? 1 : 0)
      };
    });
  }

  function kpi(issues) {
    const sum = (k) => issues.reduce((a, r) => a + r[k], 0);
    return { total: issues.length, attention: sum('attention'), blocked: sum('blocked'), stale: sum('stale'), unassigned: sum('unassigned'), overdue: sum('overdue') };
  }

  function feed24(changes) {
    const since = Date.now() - 86400000;
    const recent = changes.filter((e) => Date.parse(e.at) >= since);
    return { events: recent.length, issues_changed: new Set(recent.map((e) => e.key)).size };
  }

  function byPerson(issues) {
    const m = new Map();
    for (const r of issues) {
      const k = r.assignee || 'Не назначен';
      if (!m.has(k)) m.set(k, { assignee: k, active: 0, attention: 0, blocked: 0, stale: 0, overdue: 0 });
      const g = m.get(k);
      g.active++; g.attention += r.attention; g.blocked += r.blocked; g.stale += r.stale; g.overdue += r.overdue;
    }
    return Array.from(m.values()).sort((a, b) => b.attention - a.attention || b.active - a.active);
  }

  function filterRows(rows) {
    let out = rows.filter((r) => S.focus === 'all' || r[S.focus] === 1);
    if (S.person === '__none') out = out.filter((r) => !r.assignee);
    else if (S.person) out = out.filter((r) => r.assignee === S.person);
    if (S.hideBacklog) out = out.filter((r) => !CONFIG.BACKLOG.includes(r.status));
    const q = S.q.trim().toLowerCase();
    if (q) out = out.filter((r) => (r.key + ' ' + r.summary + ' ' + r.labels).toLowerCase().includes(q));
    const idle = (a, b) => (b.idle_days || 0) - (a.idle_days || 0);
    const sorters = { overdue: (a, b) => b.overdue_days - a.overdue_days || idle(a, b), stale: idle, all: idle };
    return out.slice().sort(sorters[S.focus] || ((a, b) => b.score - a.score || idle(a, b)));
  }

  function feedRows() {
    const since = Date.now() - S.period * 86400000;
    return D.changes.filter((r) => Date.parse(r.at) >= since && (S.kind === 'all' || r.kind === S.kind));
  }

  // ---------- Отрисовка ----------
  function keyCell(key) {
    const td = el('td', 'urp-key');
    if (/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) { const a = el('a', '', key); a.href = CONFIG.BROWSE + key; a.target = '_blank'; a.rel = 'noopener'; td.append(a); }
    else td.textContent = key;
    return td;
  }
  function message(tb, cols, txt) { const tr = el('tr'); const td = el('td', 'urp-empty', txt); td.colSpan = cols; tr.append(td); tb.replaceChildren(tr); }

  function drawSummary() {
    const lead = $('#itog');
    if (D.status === 'error') { lead.textContent = 'Не удалось загрузить данные. Попробуйте обновить страницу позже.'; return; }
    if (D.status !== 'ok') return;
    const k = kpi(D.issues);
    const f = feed24(D.changes);
    const vals = Object.assign({}, k, { changed24: f.issues_changed });
    all('[data-k]').forEach((e) => { e.textContent = String(vals[e.dataset.k]); });
    const b = (n) => { const x = el('b', '', n); return x; };
    lead.replaceChildren(
      'Активных заявок — ', b(k.total), ', из них требуют внимания ', b(k.attention),
      ': с блокером ', b(k.blocked), ', без движения больше ' + CONFIG.STALE_DAYS + ' дн. — ', b(k.stale),
      ', без исполнителя ', b(k.unassigned), ', просрочены ', b(k.overdue),
      '. За последние 24 часа менялись ', b(f.issues_changed), ' ' + plural(f.issues_changed, 'заявка', 'заявки', 'заявок') + ' (событий: ', b(f.events), ').'
    );
    const m = D.meta || {};
    $('#obnovleno').textContent = 'Данные выгружены из Jira: ' + (fmtFull(m.generatedAt) || '—') + '. Страница обновляется сама каждые 5 минут.';
    const badge = $('#istochnik');
    if (m.source === 'demo') { badge.hidden = false; badge.textContent = 'Демо-данные'; badge.title = 'Синхронизация с Jira не настроена — показаны вымышленные заявки. См. README.'; }
    else badge.hidden = true;
  }

  function drawPersonSelect() {
    const sel = $('#ispolnitel');
    const names = Array.from(new Set(D.issues.map((r) => r.assignee).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'ru'));
    sel.replaceChildren(new Option('Все исполнители', ''), new Option('— не назначен —', '__none'), ...names.map((n) => new Option(n, n)));
    sel.value = S.person;
    if (sel.value !== S.person) { S.person = ''; sel.value = ''; }
  }

  function drawList() {
    const tb = $('#list-rows');
    const cap = $('#list-caption');
    if (D.status === 'loading') { message(tb, 7, 'Загрузка…'); cap.textContent = '—'; return; }
    if (D.status === 'error') { message(tb, 7, 'Не удалось загрузить заявки.'); cap.textContent = '—'; return; }
    const rows = filterRows(D.issues);
    const parts = [FOCUS[S.focus]];
    if (S.person) parts.push(S.person === '__none' ? 'без исполнителя' : S.person);
    if (S.hideBacklog) parts.push('без бэклога');
    if (S.q.trim()) parts.push('поиск «' + S.q.trim() + '»');
    cap.textContent = parts.join(' · ') + ' — ' + rows.length + ' ' + plural(rows.length, 'заявка', 'заявки', 'заявок') + (D.meta && D.meta.truncated && D.meta.truncated.active ? ' (Jira вернула не все заявки)' : '');
    if (!rows.length) { message(tb, 7, 'Под эти условия заявок нет.'); return; }
    tb.replaceChildren(...rows.map((r) => {
      const tr = el('tr');
      tr.append(keyCell(r.key));
      const sum = el('td', 'urp-sum', r.summary);
      if (r.labels) sum.append(el('span', 'urp-sub', r.labels));
      tr.append(sum);
      const st = el('td'); st.append(el('span', 'urp-pill', r.status)); tr.append(st);
      tr.append(r.assignee ? el('td', 'urp-nowrap', r.assignee) : el('td', 'urp-nowrap t-warn', 'не назначен'));
      const idle = r.idle_days;
      tr.append(el('td', 'urp-num' + (idle > 30 ? ' t-bad' : idle > CONFIG.STALE_DAYS ? ' t-warn' : ''), idle === null ? '' : idle));
      const due = el('td', 'urp-nowrap' + (r.overdue ? ' t-bad' : ''), fmtDate(r.due));
      if (r.overdue) due.append(el('span', 'urp-sub t-bad', 'просрочка ' + r.overdue_days + ' дн.'));
      tr.append(due);
      const why = el('td');
      const chips = el('div', 'urp-chips');
      r.reasons.forEach((x) => chips.append(el('span', 'urp-chip ' + (x === 'Блокер' || x === 'Просрочена' ? 't-bad' : 't-warn'), x)));
      why.append(chips);
      if (r.blockers) why.append(el('span', 'urp-sub', 'Блокирует: ' + r.blockers));
      tr.append(why);
      return tr;
    }));
  }

  function drawFeed() {
    const tb = $('#feed-rows');
    const cap = $('#feed-caption');
    if (D.status === 'loading') { message(tb, 5, 'Загрузка…'); cap.textContent = '—'; return; }
    if (D.status === 'error') { message(tb, 5, 'Не удалось загрузить изменения.'); cap.textContent = '—'; return; }
    const rows = feedRows();
    const n = new Set(rows.map((r) => r.key)).size;
    cap.textContent = 'Событий: ' + rows.length + ' · заявок: ' + n + (D.meta && D.meta.truncated && D.meta.truncated.changes ? ' · часть старых событий могла не попасть: у некоторых заявок очень длинная история' : '');
    if (!rows.length) { message(tb, 5, 'За этот период изменений нет.'); return; }
    tb.replaceChildren(...rows.slice(0, 400).map((r) => {
      const tr = el('tr');
      tr.append(el('td', 'urp-nowrap', fmtDT(r.at)));
      const k = keyCell(r.key);
      const s = r.summary || '';
      k.append(el('span', 'urp-sub', s.length > 70 ? s.slice(0, 69) + '…' : s));
      tr.append(k);
      tr.append(el('td', 'urp-nowrap' + (r.kind === 'status' ? '' : ' t-muted'), r.what));
      const ch = el('td', 'urp-sum');
      ch.textContent = (r.kind === 'comment' || r.kind === 'created' || !r.from) ? (r.to || '—') : r.from + ' → ' + (r.to || '—');
      tr.append(ch);
      tr.append(el('td', 'urp-nowrap', r.who));
      return tr;
    }));
  }

  function drawPeople() {
    const tb = $('#person-rows');
    if (D.status === 'loading') { message(tb, 6, 'Загрузка…'); return; }
    if (D.status === 'error') { message(tb, 6, 'Не удалось загрузить заявки.'); return; }
    const rows = byPerson(D.issues);
    if (!rows.length) { message(tb, 6, 'Активных заявок нет.'); return; }
    tb.replaceChildren(...rows.map((r) => {
      const tr = el('tr', 'urp-clickrow');
      tr.tabIndex = 0;
      tr.append(el('td', 'urp-nowrap' + (r.assignee === 'Не назначен' ? ' t-warn' : ''), r.assignee));
      tr.append(el('td', 'urp-num', r.active));
      tr.append(el('td', 'urp-num' + (r.attention ? ' t-warn' : ''), r.attention));
      tr.append(el('td', 'urp-num' + (r.blocked ? ' t-bad' : ''), r.blocked));
      tr.append(el('td', 'urp-num', r.stale));
      tr.append(el('td', 'urp-num' + (r.overdue ? ' t-bad' : ''), r.overdue));
      const open = () => { S.person = r.assignee === 'Не назначен' ? '__none' : r.assignee; drawPersonSelect(); setFocus('attention'); };
      tr.addEventListener('click', open);
      tr.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') open(); });
      return tr;
    }));
  }

  function drawAll() { drawSummary(); drawPersonSelect(); drawList(); drawFeed(); drawPeople(); }

  // ---------- Управление ----------
  function showTab(id) {
    if (!SECTIONS.includes(id)) id = 'zayavki';
    all('.urp-tab').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === id)));
    all('.urp-section').forEach((s) => { s.hidden = s.id !== id; });
    history.replaceState(null, '', '#' + id);
  }
  function pressed(sel, attr, val) { all(sel).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset[attr] === String(val)))); }
  function setFocus(f) { S.focus = f; pressed('.urp-tile[data-focus]', 'focus', f); showTab('zayavki'); drawList(); }

  all('[data-stale-days]').forEach((e) => { e.textContent = String(CONFIG.STALE_DAYS); });
  all('.urp-tab').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  all('.urp-tile[data-focus]').forEach((t) => t.addEventListener('click', () => setFocus(t.dataset.focus)));
  all('.urp-tile[data-goto]').forEach((t) => t.addEventListener('click', () => {
    S.period = 1; S.kind = 'all'; pressed('[data-period]', 'period', 1); pressed('[data-kind]', 'kind', 'all'); showTab('lenta'); drawFeed();
  }));
  all('[data-period]').forEach((b) => b.addEventListener('click', () => { S.period = Number(b.dataset.period); pressed('[data-period]', 'period', S.period); drawFeed(); }));
  all('[data-kind]').forEach((b) => b.addEventListener('click', () => { S.kind = b.dataset.kind; pressed('[data-kind]', 'kind', S.kind); drawFeed(); }));
  $('#poisk').addEventListener('input', (e) => { S.q = e.target.value; drawList(); });
  $('#bez-backlog').addEventListener('change', (e) => { S.hideBacklog = e.target.checked; drawList(); });
  $('#ispolnitel').addEventListener('change', (e) => { S.person = e.target.value; drawList(); });
  $('#sbros').addEventListener('click', () => {
    S.q = ''; S.person = ''; S.hideBacklog = false;
    $('#poisk').value = ''; $('#bez-backlog').checked = false;
    drawPersonSelect(); setFocus('attention');
  });
  window.addEventListener('beforeprint', () => all('.urp-section').forEach((s) => { s.hidden = false; }));
  window.addEventListener('afterprint', () => { const cur = all('.urp-tab').find((b) => b.getAttribute('aria-selected') === 'true'); showTab(cur ? cur.dataset.tab : 'zayavki'); });
  const h = (location.hash || '').replace('#', '');
  if (SECTIONS.includes(h)) showTab(h);

  // ---------- Загрузка данных ----------
  async function load() {
    try {
      const res = await fetch(CONFIG.DATA_URL + '?t=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json();
      D.meta = { generatedAt: j.generatedAt, source: j.source, truncated: j.truncated || {} };
      D.issues = classify(Array.isArray(j.active) ? j.active : [], Date.now());
      D.changes = (Array.isArray(j.changes) ? j.changes : []).slice().sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
      D.status = 'ok';
    } catch (e) {
      console.error('Ошибка загрузки данных', e);
      if (D.status !== 'ok') D.status = 'error';
    }
    drawAll();
  }
  drawAll();
  load();
  setInterval(load, CONFIG.REFRESH_MS);
})();
