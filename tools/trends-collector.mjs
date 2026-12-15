// Збирач трендів Google: забирає список «Зараз у пошуку» й надсилає на сайт (POST /api/site/trends/push).
// Запускається в GitHub Actions (.github/workflows/trends.yml). Змінна середовища TRENDS_SITES - JSON-масив:
// [{ "url": "https://site.example", "password": "пароль адмінки", "lang": "ua", "geo": "UA", "hl": "uk", "browser": true (додатково збирати повний список зі сторінки через Chrome; типово вимкнено, лише RSS), "hours": 4 (4, 24, 48, 168; типово 4), "limit": 30, "rss": "необов'язково: повне посилання з кнопки «RSS-фід» на сторінці трендів" }]
import { parseTrends } from '../src/site/trends.js';
import { browserTrends } from './trends-browser.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sites = JSON.parse(process.env.TRENDS_SITES || '[]');
if (!sites.length) { console.error('TRENDS_SITES порожній'); process.exit(1); }

// Google відповідає 429, коли з однієї адреси (спільний IP GitHub) йде багато запитів поспіль: тому пауза між мовами,
// різні User-Agent і зростаюча затримка між повторами
const AGENTS = [
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  'Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:127.0) Gecko/20100101 Firefox/127.0',
];
async function load(site) {
  const hl = site.hl || 'en';
  const links = site.rss ? [site.rss] : [
    `https://trends.google.com/trending/rss?geo=${encodeURIComponent(site.geo)}&hl=${encodeURIComponent(hl)}`,
    `https://trends.google.com/trending/rss?geo=${encodeURIComponent(site.geo)}`,
    `https://trends.google.com/trending/rss?geo=${encodeURIComponent(site.geo)}&hl=${encodeURIComponent(hl)}&hours=24`,
  ];
  const waits = [15000, 30000, 60000, 90000];
  for (let attempt = 1; attempt <= 5; attempt++) {
    const res = await fetch(links[(attempt - 1) % links.length], { headers: { 'user-agent': AGENTS[(attempt - 1) % AGENTS.length], accept: 'application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.8', 'accept-language': hl } });
    if (res.ok) return parseTrends(await res.text());
    console.log(`${site.geo}: Google відповів ${res.status}, спроба ${attempt}`);
    if (res.status !== 429 && res.status < 500) break;
    if (attempt < 5) await sleep(waits[attempt - 1] + Math.random() * 5000);
  }
  throw new Error(`${site.geo}: Google не віддав список трендів`);
}

async function run(site) {
  try {
    let list = [];
    try { list = await load(site); } catch (e) { console.log(String(e.message || e)); }
    // повний список зі сторінки (RSS дає лише 10); "browser": false у налаштуваннях сайту вимикає
    if (site.browser === true) {
      try {
        const known = new Map(list.map((x) => [x.title.toLowerCase(), x]));
        const full = await browserTrends({ geo: site.geo, hl: site.hl || 'uk', hours: site.hours || 4, limit: site.limit || 30, known, parseXml: parseTrends });
        const have = new Set(full.map((x) => x.title.toLowerCase()));
        list = [...full, ...list.filter((x) => !have.has(x.title.toLowerCase()))];
      } catch (e) { console.log('Браузерний збір не вдався, лишається RSS: ' + String(e.message || e).slice(0, 200)); }
    }
    if (!list.length) throw new Error(`${site.geo}: порожній список трендів`);
    const res = await fetch(`${site.url.replace(/\/$/, '')}/api/site/trends/push`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${site.password}` }, body: JSON.stringify({ lang: site.lang, trends: list, force: process.env.GITHUB_EVENT_NAME === 'workflow_dispatch' }) });
    console.log(`[${site.lang}]: трендів ${list.length}, відповідь сайту ${res.status} ${(await res.text()).slice(0, 200)}`);
    return res.ok;
  } catch (e) { console.error(String(e.message || e)); return false; }
}

// мови йдуть по черзі з паузою; ті, що не вдалися, повторюються наприкінці, коли Google «заспокоївся»
const order = [...sites].sort(() => Math.random() - 0.5);
let retry = [];
for (const [i, site] of order.entries()) {
  if (i) await sleep(8000 + Math.random() * 12000);
  if (!(await run(site))) retry.push(site);
}
let failed = 0;
if (retry.length) {
  console.log(`Повтор для: ${retry.map((s) => s.lang).join(', ')}`);
  await sleep(90000);
  for (const [i, site] of retry.entries()) {
    if (i) await sleep(20000 + Math.random() * 15000);
    if (!(await run(site))) failed++;
  }
}
process.exit(failed ? 1 : 0);
