// Выгружает данные доски «УРП-аналитика» из Jira и пишет их в data/board.json.
// Только чтение: никаких изменений в Jira.
// Переменные окружения: JIRA_BASE_URL (https://halyklife.atlassian.net), JIRA_EMAIL, JIRA_API_TOKEN.
// Запуск: node scripts/fetch-jira.mjs [путь-к-файлу]

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const BASE = (process.env.JIRA_BASE_URL || 'https://halyklife.atlassian.net').replace(/\/+$/, '');
const EMAIL = process.env.JIRA_EMAIL;
const TOKEN = process.env.JIRA_API_TOKEN;
const OUT = process.argv[2] || 'data/board.json';

// Порог для старых заявок (допущение из PRD, можно изменить).
const OLD_UPDATED_DAYS = Number(process.env.OLD_UPDATED_DAYS || 30);
const SCOPE_FROM = process.env.SCOPE_FROM || '2025-09-01';
const BOARD_FILTER = process.env.BOARD_FILTER || '10153';
const FEED_DAYS = 7;
const MAX_PAGES = 20;

if (!EMAIL || !TOKEN) {
  console.error('Нужны переменные JIRA_EMAIL и JIRA_API_TOKEN.');
  process.exit(1);
}

const AUTH = 'Basic ' + Buffer.from(EMAIL + ':' + TOKEN).toString('base64');

async function jira(path, { method = 'GET', body } = {}) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(BASE + path, {
      method,
      headers: { Authorization: AUTH, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    if (res.status === 429 || res.status >= 500) {
      const wait = Number(res.headers.get('retry-after') || 2 ** attempt * 2);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    if (!res.ok) throw new Error(`Jira ${method} ${path}: HTTP ${res.status} ${await res.text()}`);
    return res.json();
  }
  throw new Error(`Jira ${method} ${path}: слишком много повторов`);
}

async function search(jql, fields) {
  const issues = [];
  let nextPageToken;
  let pages = 0;
  let isLast = true;
  do {
    const page = await jira('/rest/api/3/search/jql', { method: 'POST', body: { jql, fields, maxResults: 100, nextPageToken } });
    issues.push(...(page.issues || []));
    nextPageToken = page.nextPageToken;
    isLast = page.isLast !== false || !nextPageToken;
    pages++;
  } while (!isLast && pages < MAX_PAGES);
  return { issues, truncated: !isLast };
}

const iso = (s) => (s ? String(s).replace(/([+-]\d\d)(\d\d)$/, '$1:$2') : '');
const adf = (n) => (!n || typeof n !== 'object' ? '' : Array.isArray(n) ? n.map(adf).join(' ') : n.type === 'text' ? n.text || '' : n.type === 'mention' ? (n.attrs && n.attrs.text) || '' : adf(n.content));
const text = (s) => String(s && typeof s === 'object' ? adf(s) : s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

async function activeIssues() {
  const jql = `filter = ${BOARD_FILTER} AND status != "Готово" AND (fixVersion in unreleasedVersions() OR fixVersion is EMPTY) AND (created >= "${SCOPE_FROM}" OR updated >= -${OLD_UPDATED_DAYS}d) ORDER BY updated ASC`;
  const fields = ['summary', 'status', 'assignee', 'duedate', 'updated', 'created', 'priority', 'issuetype', 'labels', 'customfield_10021', 'issuelinks'];
  const { issues, truncated } = await search(jql, fields);
  const rows = issues.map((i) => {
    const f = i.fields || {};
    const fl = f.customfield_10021;
    const blocked_by = (f.issuelinks || [])
      .filter((l) => l.inwardIssue && l.type && l.type.inward === 'is blocked by')
      .map((l) => {
        const s = (l.inwardIssue.fields && l.inwardIssue.fields.status) || {};
        return { key: l.inwardIssue.key, status: s.name || '', cat: (s.statusCategory && s.statusCategory.key) || '' };
      });
    return {
      key: i.key,
      summary: f.summary || '',
      status: (f.status && f.status.name) || '',
      type: (f.issuetype && f.issuetype.name) || '',
      assignee: (f.assignee && f.assignee.displayName) || '',
      priority: (f.priority && f.priority.name) || '',
      created: iso(f.created),
      updated: iso(f.updated),
      due: f.duedate || '',
      labels: (f.labels || []).join(', '),
      flagged: !!(fl && (!Array.isArray(fl) || fl.length)),
      blocked_by
    };
  });
  return { rows, truncated };
}

const NAMES = { status: 'Статус', assignee: 'Исполнитель', duedate: 'Срок', priority: 'Приоритет', Link: 'Связь', description: 'Описание', summary: 'Название', Attachment: 'Вложение', labels: 'Метки', Flagged: 'Флаг', resolution: 'Резолюция', issuetype: 'Тип', Rank: 'Порядок', Sprint: 'Спринт', 'Fix Version': 'Версия', Component: 'Компонент', reporter: 'Автор', Comment: 'Комментарий' };

async function changelogSince(key, since) {
  // Последние страницы истории — самые свежие; идём с конца.
  const first = await jira(`/rest/api/3/issue/${encodeURIComponent(key)}/changelog?maxResults=100&startAt=0`);
  const total = first.total || 0;
  let values = first.values || [];
  if (total > values.length) {
    values = [];
    for (let start = Math.max(0, total - 100); ; start = Math.max(0, start - 100)) {
      const p = await jira(`/rest/api/3/issue/${encodeURIComponent(key)}/changelog?maxResults=100&startAt=${start}`);
      values = (p.values || []).concat(values);
      const oldest = Math.min(...(p.values || []).map((h) => Date.parse(iso(h.created))));
      if (start === 0 || oldest < since) break;
    }
  }
  return values;
}

async function changes() {
  const since = Date.now() - FEED_DAYS * 86400000;
  const jql = `filter = ${BOARD_FILTER} AND updated >= -${FEED_DAYS}d ORDER BY updated DESC`;
  const { issues, truncated } = await search(jql, ['summary', 'status', 'reporter', 'created', 'updated', 'comment']);
  let cutComments = false;
  const rows = [];
  for (const i of issues) {
    const f = i.fields || {};
    const base = { key: i.key, summary: f.summary || '' };
    if (f.created) rows.push({ ...base, at: iso(f.created), who: (f.reporter && f.reporter.displayName) || '', kind: 'created', what: 'Создана', from: '', to: 'Новая заявка' });
    const hs = await changelogSince(i.key, since);
    for (const h of hs) {
      for (const it of h.items || []) {
        const long = it.field === 'description';
        rows.push({
          ...base,
          at: iso(h.created),
          who: (h.author && h.author.displayName) || '',
          kind: it.field === 'status' ? 'status' : it.field === 'assignee' ? 'assignee' : 'other',
          what: NAMES[it.field] || it.field || 'Поле',
          from: long ? '' : cut(text(it.fromString), 120),
          to: long ? 'изменено' : cut(text(it.toString), 160)
        });
      }
    }
    const cm = f.comment || {};
    const cs = cm.comments || [];
    if ((cm.total || 0) > cs.length) cutComments = true;
    for (const c of cs) rows.push({ ...base, at: iso(c.created), who: (c.author && c.author.displayName) || '', kind: 'comment', what: 'Комментарий', from: '', to: cut(text(c.body), 300) });
  }
  const out = rows.filter((r) => Date.parse(r.at) >= since).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  out.forEach((r, n) => { r.id = r.key + '#' + n; });
  return { rows: out, truncated: truncated || cutComments };
}

const a = await activeIssues();
const c = await changes();
const board = {
  generatedAt: new Date().toISOString(),
  source: 'jira',
  truncated: { active: a.truncated, changes: c.truncated },
  active: a.rows,
  changes: c.rows
};
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(board));
console.log(`Готово: активных заявок ${a.rows.length}, событий за ${FEED_DAYS} дн. ${c.rows.length} → ${OUT}`);
