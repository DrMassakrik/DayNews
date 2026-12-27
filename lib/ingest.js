import { all, get, run, tx, log } from './db.js';
import { categoryIdBySlug, regionIdBySlug, finalizeSlug, publishArticle } from './articles.js';
import { cleanUrl, decodeEntities, fold, jaccard, nowIso, readingMinutes, safeHttpUrl, stripHtml, titleTokens, truncate } from './util.js';

const MAX_ITEMS = 40;
const SUMMARY_MAX = 600; // we store a short excerpt only — never full copyrighted articles
const UA = 'DayNewsBot/2.0 (news aggregator; respects publisher terms; contact via site)';

const unCdata = (s) => s.replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1');

function tag(block, name) {
  const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i');
  const m = block.match(re);
  return m ? unCdata(m[1]).trim() : '';
}
function attr(block, tagName, attrName, filter) {
  const re = new RegExp(`<${tagName}\\b([^>]*)>`, 'gi');
  for (const m of block.matchAll(re)) {
    if (filter && !filter(m[1])) continue;
    const a = m[1].match(new RegExp(`${attrName}\\s*=\\s*["']([^"']+)["']`, 'i'));
    if (a) return decodeEntities(a[1]);
  }
  return '';
}

export function parseFeed(xml) {
  const blocks = [...String(xml).matchAll(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi)].map((m) => m[0]);
  const items = [];
  for (const b of blocks) {
    const title = stripHtml(tag(b, 'title'));
    let link = stripHtml(tag(b, 'link'));
    if (!link) link = attr(b, 'link', 'href', (a) => !/rel\s*=\s*["'](?!alternate)/i.test(a));
    if (!link) link = stripHtml(tag(b, 'guid'));
    const rawSummary = tag(b, 'description') || tag(b, 'summary') || tag(b, 'content:encoded') || tag(b, 'content');
    const summary = stripHtml(rawSummary);
    const dateStr = tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated') || tag(b, 'dc:date');
    let published = dateStr ? new Date(stripHtml(dateStr)) : null;
    if (published && Number.isNaN(published.getTime())) published = null;
    let image =
      attr(b, 'enclosure', 'url', (a) => /type\s*=\s*["']image/i.test(a) || /\.(jpe?g|png|webp)/i.test(a)) ||
      attr(b, 'media:content', 'url') ||
      attr(b, 'media:thumbnail', 'url');
    if (!image) {
      const m = decodeEntities(rawSummary).match(/<img[^>]+src\s*=\s*["']([^"']+)["']/i);
      if (m) image = m[1];
    }
    items.push({ title, link, summary, published, image: safeHttpUrl(image) });
  }
  return items;
}

const REGION_WORDS = {
  tashkent: ['toshkent', 'ташкент', 'tashkent'],
  andijan: ['andijon', 'андижан', 'andijan'],
  fergana: ['fargʻona', "farg'ona", 'fargona', 'фергана', 'ферган', 'fergana'],
  namangan: ['namangan', 'наманган'],
  samarkand: ['samarqand', 'самарканд', 'samarkand'],
  bukhara: ['buxoro', 'бухар', 'bukhara'],
  khorezm: ['xorazm', 'хорезм', 'khorezm', 'urganch', 'хива', 'xiva'],
  kashkadarya: ['qashqadaryo', 'кашкадарь', 'kashkadarya', 'qarshi'],
  surkhandarya: ['surxondaryo', 'сурхандарь', 'surkhandarya', 'termiz'],
  jizzakh: ['jizzax', 'джизак', 'jizzakh'],
  syrdarya: ['sirdaryo', 'сырдарь', 'syrdarya', 'guliston'],
  navoi: ['navoiy', 'навои', 'navoi'],
};
export function guessRegion(text, fallbackSlug) {
  const s = String(text).toLowerCase();
  for (const [slug, words] of Object.entries(REGION_WORDS)) if (words.some((w) => s.includes(w))) return slug;
  return fallbackSlug || null;
}

function recentTokenSets() {
  const since = new Date(Date.now() - 5 * 864e5).toISOString();
  return all(
    `SELECT a.id, o.title FROM articles a JOIN translations o ON o.article_id=a.id AND o.lang=a.lang
     WHERE a.created_at>=? AND a.status<>'duplicate' ORDER BY a.id DESC LIMIT 1500`,
    since,
  ).map((r) => ({ id: r.id, tokens: titleTokens(r.title) }));
}

/** Insert parsed items for a source. Returns { added, duplicates, skipped }. */
export function storeItems(source, items) {
  const recent = recentTokenSets();
  const res = { added: 0, duplicates: 0, skipped: 0 };
  for (const it of items.slice(0, MAX_ITEMS)) {
    const url = cleanUrl(it.link);
    const title = truncate(it.title, 300);
    if (!url || !title) {
      res.skipped++;
      continue;
    }
    if (get('SELECT 1 AS x FROM articles WHERE original_url=?', url)) {
      res.skipped++;
      continue;
    }
    const tokens = titleTokens(title);
    let dupOf = null;
    for (const r of recent) {
      if (jaccard(tokens, r.tokens) >= 0.7) {
        dupOf = r.id;
        break;
      }
    }
    const summary = truncate(it.summary, SUMMARY_MAX);
    const regionSlug = guessRegion(`${title} ${summary}`, source.default_region);
    const published = (it.published && it.published.getTime() <= Date.now() + 36e5 ? it.published : new Date()).toISOString();
    const status = dupOf ? 'duplicate' : source.auto_publish ? 'approved' : 'pending';
    try {
      const id = tx(() => {
        const r = run(
          `INSERT INTO articles(source_id,source_name,original_url,image_url,image_ok,lang,category_id,region_id,status,duplicate_of,published_at,fetched_at,reading_min)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          source.id, source.name, url, it.image, source.show_images ? 1 : 0, source.lang,
          categoryIdBySlug(source.default_category), regionIdBySlug(regionSlug), status, dupOf, published, nowIso(), readingMinutes(summary),
        );
        const aid = Number(r.lastInsertRowid);
        run('INSERT INTO translations(article_id,lang,title,summary,body,title_lc,sum_lc,kind,updated_at) VALUES(?,?,?,?,?,?,?,?,?)', aid, source.lang, title, summary, summary, fold(title), fold(summary), 'original', nowIso());
        finalizeSlug(aid, title);
        return aid;
      });
      if (status === 'approved') publishArticle(id);
      recent.unshift({ id, tokens });
      if (dupOf) res.duplicates++;
      else res.added++;
    } catch (e) {
      res.skipped++;
      log('ingest', 'error', `Insert failed for ${url}: ${e.message}`);
    }
  }
  return res;
}

export async function fetchSource(source, fetchImpl = fetch) {
  const started = Date.now();
  try {
    const url = safeHttpUrl(source.feed_url);
    if (!url) throw new Error('Feed URL must be http(s)');
    const r = await fetchImpl(url, {
      headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8' },
      redirect: 'follow',
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const text = (await r.text()).slice(0, 5_000_000);
    const items = parseFeed(text);
    if (!items.length) throw new Error('Feed contains no readable items (not an RSS/Atom feed, or blocked)');
    const res = storeItems(source, items);
    run("UPDATE sources SET last_status='ok', last_error=NULL, last_fetched_at=?, last_count=? WHERE id=?", nowIso(), res.added, source.id);
    log('ingest', 'info', `${source.name}: +${res.added} new, ${res.duplicates} duplicates, ${res.skipped} skipped (${Date.now() - started} ms)`);
    return { ok: true, ...res };
  } catch (e) {
    const msg = e.name === 'TimeoutError' ? 'Timed out after 20 s' : e.message;
    run("UPDATE sources SET last_status='error', last_error=?, last_fetched_at=? WHERE id=?", String(msg).slice(0, 500), nowIso(), source.id);
    log('ingest', 'error', `${source.name}: ${msg}`);
    return { ok: false, error: msg };
  }
}

let running = false;
export async function fetchAllSources(fetchImpl) {
  if (running) return { busy: true };
  running = true;
  const out = [];
  try {
    for (const s of all('SELECT * FROM sources WHERE enabled=1 ORDER BY id')) out.push({ id: s.id, name: s.name, ...(await fetchSource(s, fetchImpl)) });
  } finally {
    running = false;
  }
  return { results: out };
}

export function startIngestLoop() {
  const min = Number(process.env.INGEST_INTERVAL_MIN ?? 20);
  if (!min || min < 1) return null;
  setTimeout(() => fetchAllSources().catch((e) => log('ingest', 'error', e.message)), 5000).unref();
  return setInterval(() => fetchAllSources().catch((e) => log('ingest', 'error', e.message)), min * 60_000).unref();
}
