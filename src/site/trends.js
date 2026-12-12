// Google Trends: список «Зараз у пошуку» країни (публічна RSS-стрічка) і новини, які Google показує біля кожного тренду
import { decode } from '../util.js';

const tag = (s, name) => {
  const m = s.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? decode(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).trim() : '';
};
const all = (s, name) => [...s.matchAll(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'gi'))].map((m) => m[1]);

// «200+», «50K+», «2 тис.+», «1M+» → число запитів
export function traffic(text) {
  const m = String(text || '').replace(/\s/g, '').match(/([\d.,]+)(K|M|тис|млн|тыс)?/i);
  if (!m) return 0;
  const n = parseFloat(m[1].replace(',', '.')) || 0;
  const k = (m[2] || '').toLowerCase();
  return Math.round(n * (k === 'k' || k === 'тис' || k === 'тыс' ? 1e3 : k === 'm' || k === 'млн' ? 1e6 : 1));
}

export function parseTrends(xml) {
  return all(xml, 'item').map((item) => ({
    title: tag(item, 'title'),
    traffic: traffic(tag(item, 'ht:approx_traffic')),
    date: Date.parse(tag(item, 'pubDate')) || 0,
    news: all(item, 'ht:news_item').map((n) => ({
      title: tag(n, 'ht:news_item_title'), url: tag(n, 'ht:news_item_url'), pic: tag(n, 'ht:news_item_picture'), source: tag(n, 'ht:news_item_source'),
    })).filter((n) => /^https?:\/\//.test(n.url) && n.title),
  })).filter((t) => t.title);
}

export async function fetchTrends(geo, hl = 'uk') {
  const res = await fetch(`https://trends.google.com/trending/rss?geo=${encodeURIComponent(geo)}&hl=${encodeURIComponent(hl)}`, {
    headers: { 'user-agent': 'Mozilla/5.0 (compatible; NewsBot/1.0)', accept: 'application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.8', 'accept-language': hl },
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`Google Trends відповів помилкою ${res.status}`);
  const list = parseTrends(await res.text());
  if (!list.length) throw new Error('У відповіді Google Trends немає трендів: змінився формат або доступ обмежено');
  return list;
}

const STOP = new Set(['після', 'перед', 'через', 'щодо', 'який', 'яка', 'його', 'вона', 'вони', 'буде', 'були', 'було', 'this', 'that', 'with', 'from', 'what', 'will', 'after', 'about', 'для', 'при', 'или', 'как', 'что']);

// складові тренду: слова самої фрази і ключові слова, що повторюються в заголовках новин
export function trendParts(trend, news) {
  const words = (s) => (s.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []);
  const own = [...new Set(words(trend).filter((w) => w.length >= 3))];
  const df = new Map();
  for (const n of news) for (const w of new Set(words(n.title))) if (w.length >= 4 && !STOP.has(w) && !own.includes(w)) df.set(w, (df.get(w) || 0) + 1);
  const extra = [...df].filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([w]) => w);
  return [...new Set([...own, ...extra])].slice(0, 8);
}
