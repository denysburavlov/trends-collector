// Повний список «Зараз у пошуку» зі сторінки Google Trends через браузер (Playwright).
// RSS віддає лише 10 трендів, а сторінка показує 25 і більше. Новини до тренду беруться з бічної панелі після натискання на рядок.
// Селектори Google змінюються, тому тут немає прив'язки до класів: рядки таблиці й нові зовнішні посилання після кліку.
const BAD_HOST = /(^|\.)(google|gstatic|googleusercontent|youtube|gvt1|goo\.gl)\./i;

function realUrl(href) {
  try {
    const u = new URL(href);
    if (/(^|\.)google\.[a-z.]+$/i.test(u.hostname) && u.pathname === '/url') return u.searchParams.get('q') || u.searchParams.get('url') || '';
    return BAD_HOST.test(u.hostname + '.') ? '' : u.href;
  } catch { return ''; }
}

const volume = (text) => {
  const m = text.match(/(\d[\d\s.,]*)\s*(тис|млн|тыс|K|M|k|m)?\.?\s*\+/);
  if (!m) return 0;
  const n = parseFloat(m[1].replace(/\s/g, '').replace(',', '.')) || 0;
  return Math.round(n * (/млн|M|m/.test(m[2] || '') ? 1e6 : /тис|тыс|K|k/.test(m[2] || '') ? 1e3 : 1));
};

// «Вибрати тренди» → «Експортувати» → «RSS-фід»: Google сам складає RSS із новинами для обраних трендів (значки лишаються незмінними в усіх мовах)
async function exportRss(page, ctx) {
  const pick = page.locator('button[aria-pressed]').filter({ hasText: 'checklist' }).first();
  await pick.click({ timeout: 5000 });
  await page.waitForTimeout(1000);
  const marked = await page.evaluate(() => {
    const head = [...document.querySelectorAll('thead input[type=checkbox], thead [role=checkbox]')];
    const boxes = head.length ? head.slice(0, 1) : [...document.querySelectorAll('tbody input[type=checkbox], tbody [role=checkbox]')];
    boxes.forEach((b) => b.click());
    return { head: head.length, boxes: boxes.length };
  });
  if (!marked.boxes) {
    // у режимі вибору рядок відмічається кліком (галочка поверх мініатюри)
    const n = await page.locator('tbody tr[data-row-id], tbody tr[role=row]').count();
    for (let i = 0; i < n; i++) await page.locator('tbody tr[data-row-id], tbody tr[role=row]').nth(i).locator('td').first().click({ timeout: 2000 }).catch(() => {});
    console.log(`вибір трендів кліками по рядках: ${n}`);
  }
  await page.waitForTimeout(800);
  const checked = await page.evaluate(() => document.querySelectorAll('tbody input[type=checkbox]:checked, tbody [role=checkbox][aria-checked=true], tbody tr[aria-selected=true]').length);
  console.log(`вибір трендів: заголовок ${marked.head}, чекбоксів клікнуто ${marked.boxes}, позначено ${checked}`);
  await page.locator('button').filter({ hasText: 'ios_share' }).first().click({ timeout: 5000 });
  await page.waitForTimeout(500);
  const [popup] = await Promise.all([ctx.waitForEvent('page', { timeout: 20000 }), page.locator('[data-action="rss"]').first().click({ timeout: 5000 })]);
  await popup.waitForURL((u) => u.href !== 'about:blank', { timeout: 15000 }).catch(() => {});
  const url = popup.url();
  const xml = await (await ctx.request.get(url)).text();
  await popup.close().catch(() => {});
  console.log(`експорт RSS: ${url.slice(0, 120)} (${xml.length} байт)`);
  return xml;
}

export async function browserTrends({ geo, hl = 'uk', hours = 4, limit = 30, known = new Map(), parseXml = null }) {
  let chromium;
  try { ({ chromium } = await import('playwright')); } catch { throw new Error('Playwright не встановлено'); }
  // на runner'ах GitHub вже є Google Chrome: беремо його (завантаження Chromium займає ~8 хвилин)
  const browser = await chromium.launch({ channel: process.env.TRENDS_CHROME === '0' ? undefined : 'chrome' }).catch(() => chromium.launch());
  try {
    const ctx = await browser.newContext({ locale: hl === 'uk' ? 'uk-UA' : hl, viewport: { width: 1400, height: 1000 } });
    const page = await ctx.newPage();
    await page.goto(process.env.TRENDS_PAGE_URL || `https://trends.google.com/trending?geo=${encodeURIComponent(geo)}&hl=${encodeURIComponent(hl)}&hours=${hours}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('tbody tr', { state: 'attached', timeout: 45000 });
    await page.waitForTimeout(2500);
    // більше рядків на сторінці, якщо є такий вибір
    try {
      const sel = page.locator('[aria-label*="Rows per page" i], [aria-label*="Рядків на" i], [aria-label*="рядків на" i]').first();
      if (await sel.count()) {
        await sel.click({ timeout: 3000 });
        const opts = await page.locator('[role=option], li[role=menuitem]').allInnerTexts();
        const best = opts.map((t) => ({ t, n: parseInt(t, 10) || 0 })).sort((a, b) => b.n - a.n)[0];
        if (best?.n) await page.locator('[role=option], li[role=menuitem]').filter({ hasText: best.t }).first().click({ timeout: 3000 });
        await page.waitForTimeout(1500);
      }
    } catch { /* лишається стандартна кількість */ }
    // назва (div.mZ3RIc) і колонка «Складові тренду» читаються прямо з таблиці
    const cells = await page.$$eval('tbody tr', (trs) => {
      const ths = [...document.querySelectorAll('thead th')];
      let pi = ths.findIndex((th) => /(Составляющие тренда|Складові тренду|Trend breakdown|Bestandteile)/i.test(th.innerText || ''));
      if (pi < 0) pi = 4;
      return trs.map((tr) => ({ title: (tr.querySelector('.mZ3RIc')?.innerText || '').trim(), parts: (tr.children[pi]?.innerText || '').split('\n').map((x) => x.trim()).filter((x) => x.length > 1 && x.length < 60 && !/^(\+\s*)?(Ще|Еще|More|Mehr)\s*\+?\d+$/i.test(x)) }));
    });
    const rows = await page.$$eval('tbody tr', (trs) => trs.map((tr) => tr.innerText || ''));
    // готовий RSS від самого Google для всіх трендів сторінки
    if (parseXml) {
      try {
        const xml = await exportRss(page, ctx);
        for (const x of parseXml(xml)) if (x.news?.length) known.set(x.title.toLowerCase(), x);
        console.log(`з експорту: трендів з новинами ${[...known.values()].filter((x) => x.news?.length).length}`);
      } catch (e) { console.log('експорт RSS не вдався: ' + String(e.message).slice(0, 200)); }
    }
    const out = [];
    for (let i = 0; i < rows.length && out.length < limit; i++) {
      const lines = rows[i].split(/[\n\t]/).map((s) => s.trim()).filter(Boolean);
      const title = cells[i]?.title || lines.find((s) => s.length > 1 && !/^[\d\s.,+%]+$/.test(s) && !/^(check|done|more_vert|trending_up|timelapse|arrow)/i.test(s) && !/^\d[\d\s.,]*\s*(тис|млн|K|M)?\.?\+/.test(s)) || '';
      if (!title) continue;
      const item = { title, traffic: volume(rows[i]), date: Date.now(), news: [], parts: cells[i]?.parts || [] };
      const had = known.get(title.toLowerCase());
      if (had?.news?.length) { item.news = had.news; item.traffic = Math.max(had.traffic || 0, item.traffic); out.push(item); continue; }
      // відкриваємо тренд: панель праворуч має блоки «Складові тренду» і «У новинах»
      try {
        const beforeText = i < 2 ? await page.evaluate(() => document.body.innerText.split('\n').map((x) => x.trim()).filter(Boolean)) : [];
        const beforeLinks = new Set(await page.$$eval('a[href]', (as) => as.map((a) => a.href)));
        // клік по назві тренду (клік по самому рядку інколи не відкриває панель)
        await page.locator('tbody tr').nth(i).getByText(title, { exact: true }).first().click({ timeout: 4000 }).catch(() => page.locator('tbody tr').nth(i).click({ timeout: 5000 }));
        // панель підвантажує новини з запізненням: чекаємо заголовок «У новинах» до 12 с
        await page.waitForFunction(() => /(^|\n)(У новинах|В новостях|In the news)(\n|$)/i.test(document.body.innerText), null, { timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(800);
        if (i < 2) {
          const after = await page.evaluate(() => document.body.innerText.split('\n').map((x) => x.trim()).filter(Boolean));
          const fresh = after.filter((x) => !beforeText.includes(x));
          console.log(`діагностика: після кліку «${title}» з'явилися рядки (${fresh.length}): ${JSON.stringify(fresh.slice(0, 60))}; мова сторінки: ${await page.evaluate(() => document.documentElement.lang)}`);
        }
        const panel = await page.evaluate(() => {
          const newsHead = /^(В новостях|У новинах|In the news|In den Nachrichten)$/i, partHead = /^(Составляющие тренда|Складові тренду|Trend breakdown|Bestandteile des Trends)$/i;
          // заголовок може мати поруч кнопку (іконку), тому дивимось на власні текстові вузли
          const own = (e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(' ').trim();
          const find = (re) => [...document.querySelectorAll('div,span,h2,h3,h4')].find((e) => re.test(own(e)));
          const up = (h, test) => { let b = h; for (let k = 0; b && k < 6; k++) { b = b.parentElement; if (b && test(b)) return b; } return null; };
          const out = { news: [], parts: [], dbg: '' };
          const nh = find(newsHead);
          if (nh) {
            const box = up(nh, (b) => b.querySelectorAll('a[href]').length > 0);
            for (const a of box ? box.querySelectorAll('a[href]') : []) {
              const img = a.querySelector('img') || a.parentElement?.querySelector('img');
              out.news.push({ href: a.href, text: (a.getAttribute('aria-label') || a.innerText || '').replace(/\s+/g, ' ').trim(), pic: img?.src || '' });
            }
          }
          const ph = find(partHead);
          if (ph) {
            const skip = /^(Обзор|Поиск|Огляд|Пошук|Overview|Search|Übersicht|Suche|info|content_copy|close|open_in_new|share|trending_up|insights)$/i, junk = /назад|ago|Активн|Google|Trends/i;
            const box = up(ph, (b) => [...b.querySelectorAll('button,[role=button],a,span,div')].some((e) => e.children.length === 0 && e !== ph && (e.textContent || '').trim().length > 1 && !partHead.test((e.textContent || '').trim()) && !skip.test((e.textContent || '').trim())));
            const items = [...(box || document).querySelectorAll('button,[role=button],a,span,div')].filter((e) => e.children.length === 0).map((e) => (e.textContent || '').trim())
              .filter((t) => t.length > 1 && t.length < 50 && !partHead.test(t) && !skip.test(t) && !junk.test(t) && !/^[\d\s.,:%+]+$/.test(t));
            out.parts = [...new Set(items)].slice(0, 8);
          }
          out.dbg = `заголовок новин: ${nh ? 'є' : 'немає'}, складових: ${ph ? 'є' : 'немає'}, посилань у блоці: ${out.news.length}`;
          return out;
        });
        if (i < 2) console.log(`діагностика «${title}»: ${panel.dbg}; приклад: ${JSON.stringify(panel.news.slice(0, 2).map((x) => x.href.slice(0, 90)))}; складові: ${JSON.stringify(panel.parts)}`);
        // запасний шлях: нові зовнішні посилання, що з'явилися після кліку
        if (!panel.news.length) {
          const all = await page.$$eval('a[href]', (as) => as.map((a) => ({ href: a.href, text: (a.getAttribute('aria-label') || a.innerText || '').replace(/\s+/g, ' ').trim(), pic: (a.querySelector('img') || a.parentElement?.querySelector('img'))?.src || '' })));
          panel.news = all.filter((x) => !beforeLinks.has(x.href));
        }
        const seen = new Set();
        for (const f of panel.news) {
          const url = realUrl(f.href);
          if (!url || seen.has(url) || f.text.length < 15) continue;
          seen.add(url);
          item.news.push({ title: f.text.split(/\s·\s|\n/)[0].slice(0, 300), url, pic: /^https?:/.test(f.pic) ? f.pic : '', source: new URL(url).hostname.replace(/^www\./, '') });
          if (item.news.length >= 3) break;
        }
        if (!item.parts.length) item.parts = panel.parts;
        await page.keyboard.press('Escape').catch(() => {});
        await page.waitForTimeout(300);
      } catch (e) { if (i < 2) console.log('діагностика: ' + String(e.message).slice(0, 160)); }
      // новини з RSS мають картинки й точні посилання, тому надаємо їм перевагу
      if (had?.news?.length) { item.news = had.news; item.traffic = Math.max(had.traffic || 0, item.traffic); }
      out.push(item);
    }
    console.log(`браузер: рядків ${rows.length}, трендів ${out.length}, з новинами ${out.filter((x) => x.news.length).length}, зі складовими ${out.filter((x) => x.parts?.length).length}`);
    console.log('приклад: ' + JSON.stringify(out.slice(0, 3).map((x) => ({ t: x.title, v: x.traffic, n: x.news.length, p: x.parts }))));
    return out;
  } finally { await browser.close(); }
}
