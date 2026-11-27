// Генерирует вымышленные данные в формате data/board.json — для показа приложения без доступа к Jira.
// Запуск: node scripts/demo-data.mjs [путь-к-файлу]

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const OUT = process.argv[2] || 'data/board.json';
const now = Date.now();
const DAY = 86400000;
const at = (daysAgo, hours = 0) => new Date(now - daysAgo * DAY - hours * 3600000).toISOString();
const date = (daysFromNow) => new Date(now + daysFromNow * DAY).toISOString().slice(0, 10);

const people = ['Айгерим Сапарова', 'Данияр Ахметов', 'Мария Ким', 'Ерлан Жумабеков', 'Ольга Петрова'];
const statuses = ['Бэклог', 'Целевой бэклог', 'Актуализация', 'В разработке', 'Тестирование', 'Анализ'];
const topics = [
  'Отчёт по страховым выплатам за квартал', 'Витрина данных по агентским продажам', 'Сверка начислений комиссии',
  'Дашборд убыточности по продуктам', 'Выгрузка для актуариев', 'Автоматизация отчёта для регулятора',
  'Доработка справочника продуктов', 'Миграция отчётов в новое хранилище', 'Контроль качества данных полисов',
  'Анализ пролонгаций', 'Отчёт по резервам', 'Модель оттока клиентов', 'Сегментация клиентской базы',
  'Расчёт KPI отделов продаж', 'Интеграция с CRM', 'Отчёт по жалобам клиентов', 'Еженедельная сводка для правления',
  'Обновление ETL-процессов', 'Справочник филиалов', 'Отчёт по дебиторской задолженности'
];

let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];

const active = topics.map((summary, n) => {
  const key = 'RW-' + (400 + n * 3);
  const idle = Math.floor(rnd() * 25);
  const hasDue = rnd() < 0.6;
  return {
    key, summary,
    status: pick(statuses),
    type: rnd() < 0.7 ? 'Задача' : 'Ошибка',
    assignee: rnd() < 0.15 ? '' : pick(people),
    priority: pick(['Высокий', 'Средний', 'Низкий']),
    created: at(30 + Math.floor(rnd() * 60)),
    updated: at(idle, Math.floor(rnd() * 20)),
    due: hasDue ? date(Math.floor(rnd() * 30) - 12) : '',
    labels: rnd() < 0.4 ? pick(['регулятор', 'срочно', 'данные', 'BI']) : '',
    flagged: rnd() < 0.1,
    blocked_by: rnd() < 0.12 ? [{ key: 'RW-' + (300 + Math.floor(rnd() * 50)), status: 'В разработке', cat: 'done' }] : []
  };
});

const changes = [];
for (const r of active) {
  const upd = Date.parse(r.updated);
  if (now - upd > 7 * DAY) continue;
  const n = 1 + Math.floor(rnd() * 3);
  for (let k = 0; k < n; k++) {
    const t = new Date(upd - k * rnd() * 2 * DAY).toISOString();
    const kind = pick(['status', 'assignee', 'comment', 'other']);
    const who = pick(people);
    const base = { key: r.key, summary: r.summary, at: t, who, kind };
    if (kind === 'status') changes.push({ ...base, what: 'Статус', from: pick(statuses), to: r.status });
    else if (kind === 'assignee') changes.push({ ...base, what: 'Исполнитель', from: pick(people), to: r.assignee || '' });
    else if (kind === 'comment') changes.push({ ...base, what: 'Комментарий', from: '', to: pick(['Уточнили требования с заказчиком.', 'Жду доступ к источнику данных.', 'Передал на проверку.', 'Нужна консультация с бизнесом.']) });
    else changes.push({ ...base, what: pick(['Срок', 'Приоритет', 'Метки']), from: '', to: 'изменено' });
  }
}
changes.push({ key: 'RW-470', summary: 'Новая заявка на отчёт по продажам онлайн', at: at(0, 3), who: pick(people), kind: 'created', what: 'Создана', from: '', to: 'Новая заявка' });
changes.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).forEach((r, n) => { r.id = r.key + '#' + n; });

const board = { generatedAt: new Date(now).toISOString(), source: 'demo', truncated: { active: false, changes: false }, active, changes };
await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, JSON.stringify(board));
console.log(`Демо-данные: ${active.length} заявок, ${changes.length} событий → ${OUT}`);
