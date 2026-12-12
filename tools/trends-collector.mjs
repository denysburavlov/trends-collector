// Збирач трендів Google: забирає список «Зараз у пошуку» й надсилає на сайт (POST /api/site/trends/push).
// Запускається в GitHub Actions (.github/workflows/trends.yml). Змінна середовища TRENDS_SITES - JSON-масив:
// [{ "url": "https://site.example", "password": "пароль адмінки", "lang": "ua", "geo": "UA", "hl": "uk", "browser": true (додатково збирати повний список зі сторінки через Chrome; типово вимкнено, лише RSS), "hours": 4 (4, 24, 48, 168; типово 4), "limit": 30, "rss": "необов'язково: повне посилання з кнопки «RSS-фід» на сторінці трендів" }]
import { parseTrends } from '../src/site/trends.js';
import { browserTrends } from './trends-browser.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sites = JSON.parse(process.env.TRENDS_SITES || '[]');
if (!sites.length) { console.error('TRENDS_SITES порожній'); process.exit(1); }

async function load(site) {
  const link = site.rss || `https://trends.google.com/trending/rss?geo=${encodeURIComponent(site.geo)}&hl=${encodeURIComponent(site.hl || 'en')}`;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const res = await fetch(link, { headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', accept: 'application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.8', 'accept-language': site.hl || 'en' } });
    if (res.ok) return parseTrends(await res.text());
    console.log(`${site.geo}: Google відповів ${res.status}, спроба ${attempt}`);
    if (res.status !== 429 && res.status < 500) break;
    await sleep(attempt * 20000);
  }
  throw new Error(`${site.geo}: Google не віддав список трендів`);
}

let failed = 0;
for (const site of sites) {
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
    if (!res.ok) failed++;
  } catch (e) { console.error(String(e.message || e)); failed++; }
}
process.exit(failed ? 1 : 0);
