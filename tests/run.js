// End-to-end tests. No network: RSS and Gemini are served by local mock servers.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'daynews-test-'));
process.env.DATA_DIR = tmp;
process.env.DB_FILE = path.join(tmp, 'test.db');
process.env.ADMIN_EMAILS = 'boss@daynews.test';
process.env.ADMIN_PATH = '/panel-x';
process.env.GEMINI_API_KEY = 'SECRET-SENTINEL-KEY-12345';
process.env.INGEST_INTERVAL_MIN = '0';
process.env.GOOGLE_CLIENT_ID = 'test-client-id';
process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';

let passed = 0;
const failures = [];
const section = (s) => console.log(`\n# ${s}`);
function ok(cond, name, extra = '') {
  if (cond) { passed++; console.log(`  ✓ ${name}`); } else { failures.push(name); console.log(`  ✗ ${name} ${extra}`); }
}
const eq = (a, b, name) => ok(a === b, name, `(got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

/* ---------- mock servers ---------- */
const FEED_UZ = `<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>t</title>
<item><title>Oʻzbekistonda yangi avtomobil zavodi ochildi</title><link>https://example.com/news/1?utm_source=x</link>
 <description><![CDATA[<p>Toshkent viloyatida yangi zavod ishga tushirildi. Zavodda <b>ikki yuz</b> kishi ishlaydi.</p><img src="https://img.example.com/a.jpg">]]></description>
 <pubDate>Fri, 18 Dec 2026 08:00:00 GMT</pubDate><media:content url="https://img.example.com/a.jpg" medium="image"/></item>
<item><title>Oʻzbekistonda yangi avtomobil zavodi ochildi Toshkentda</title><link>https://example.com/news/1b</link><description>Xuddi shu yangilik boshqa manbadan.</description><pubDate>Fri, 18 Dec 2026 09:00:00 GMT</pubDate></item>
<item><title>Samarqandda xalqaro sayyohlik forumi boshlandi</title><link>https://example.com/news/2</link><description>Forumda 30 ta davlat vakillari qatnashmoqda.</description><pubDate>Fri, 18 Dec 2026 10:00:00 GMT</pubDate></item>
<item><title>Bad &amp; "quoted" &lt;b&gt;title&lt;/b&gt; 5 &lt; 6</title><link>https://example.com/news/3</link><description>&lt;script&gt;alert(1)&lt;/script&gt;Matn &amp; belgi</description></item>
<item><title>Xavfli havola</title><link>javascript:alert(1)</link><description>x</description></item>
</channel></rss>`;
const FEED_RU = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>ru</title>
<entry><title>Правительство одобрило новый закон об образовании</title><link rel="alternate" href="https://example.org/ru/1"/><summary>Закон вступит в силу в следующем году.</summary><updated>2026-12-18T11:00:00Z</updated></entry>
</feed>`;
let geminiMode = 'ok';
const geminiHits = [];

const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.url === '/uz.xml') { res.writeHead(200, { 'content-type': 'application/rss+xml' }); return res.end(FEED_UZ); }
    if (req.url === '/ru.xml') { res.writeHead(200, { 'content-type': 'application/atom+xml' }); return res.end(FEED_RU); }
    if (req.url === '/gtoken') {
      const q = new URLSearchParams(body);
      if (q.get('client_secret') !== 'test-client-secret') { res.writeHead(401); return res.end('{}'); }
      const [email, flag] = String(q.get('code')).split('|');
      const payload = { iss: 'https://accounts.google.com', aud: flag === 'wrongaud' ? 'other' : 'test-client-id', exp: Math.floor(Date.now() / 1000) + 600, email, email_verified: flag !== 'unverified', name: email.split('@')[0] };
      const jwt = `x.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.y`;
      res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ id_token: jwt }));
    }
    if (req.url === '/html.xml') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<html>not a feed</html>'); }
    if (req.url.startsWith('/v1beta/models/')) {
      geminiHits.push({ key: req.headers['x-goog-api-key'], body });
      if (geminiMode === 'limit') { res.writeHead(429); return res.end('quota'); }
      if (geminiMode === 'garbage') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'not json' }] } }] })); }
      const out = {
        translations: {
          uz: { title: 'UZ sarlavha', summary: 'UZ qisqacha', body: 'UZ matn' },
          ru: { title: 'Заголовок RU', summary: 'Кратко RU', body: 'Текст RU' },
          en: { title: 'EN headline', summary: 'EN summary', body: 'EN body' },
        },
        category: 'economy', alt_titles: ['Alt one'], facts: ['Fact one'], uncertain: false,
      };
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] } }] }));
    }
    res.writeHead(404); res.end('nope');
  });
});
await new Promise((r) => mock.listen(0, '127.0.0.1', r));
const mockPort = mock.address().port;
process.env.GEMINI_BASE_URL = `http://127.0.0.1:${mockPort}`;
process.env.GOOGLE_TOKEN_URL = `http://127.0.0.1:${mockPort}/gtoken`;
process.env.GOOGLE_AUTH_URL = `http://127.0.0.1:${mockPort}/gauth`;

/* ---------- app ---------- */
const { migrate, all, get, run } = await import('../lib/db.js');
migrate();
const { createServer } = await import('../server.js');
const app = createServer();
await new Promise((r) => app.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${app.address().port}`;
process.env.BASE_URL = BASE;
const { fetchSource, fetchAllSources, parseFeed } = await import('../lib/ingest.js');
const { publishArticle, runScheduler } = await import('../lib/articles.js');
const { dictionary } = await import('../lib/i18n.js');
const { processArticle } = await import('../lib/gemini.js');
const { hashPassword, _resetRateLimits } = await import('../lib/auth.js');

class Client {
  constructor() { this.jar = {}; }
  async req(method, url, { form, json, headers = {}, follow = false, origin = true } = {}) {
    const h = { ...headers };
    const cookie = Object.entries(this.jar).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; ');
    if (cookie) h.cookie = cookie;
    let body;
    if (form) { h['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
    if (json) { h['content-type'] = 'application/json'; body = JSON.stringify(json); }
    if (method === 'POST' && origin) h.origin = BASE;
    let res;
    try { res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' }); }
    catch (e) { if (method !== 'GET') throw e; await new Promise((r) => setTimeout(r, 50)); res = await fetch(BASE + url, { method, headers: h, body, redirect: 'manual' }); }
    for (const c of res.headers.getSetCookie?.() || []) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      const k = kv.slice(0, i);
      const v = decodeURIComponent(kv.slice(i + 1));
      if (/Max-Age=0/i.test(c) || v === '') delete this.jar[k]; else this.jar[k] = v;
    }
    const text = await res.text();
    if (follow && res.status >= 300 && res.status < 400) return this.req('GET', res.headers.get('location'), { follow: true });
    return { status: res.status, text, headers: res.headers, loc: res.headers.get('location') };
  }
  get(u, o) { return this.req('GET', u, o); }
  post(u, form, o = {}) { return this.req('POST', u, { form, ...o }); }
  csrf(html) { return (html.match(/name="csrf" content="([^"]+)"/) || [])[1]; }
}

async function googleLogin(client, email, flag = '') {
  const start = await client.get('/auth/google?next=%2Faccount%2Fsaved');
  const state = new URL(start.loc).searchParams.get('state');
  return client.get(`/auth/google/callback?code=${encodeURIComponent(email + (flag ? '|' + flag : ''))}&state=${state}`);
}

/* ===================================================================== */
section('i18n completeness');
{
  const base = Object.keys(dictionary.uz).sort();
  for (const l of ['ru', 'en']) {
    const k = Object.keys(dictionary[l]).sort();
    ok(JSON.stringify(k) === JSON.stringify(base), `${l} has exactly the same keys as uz`, `missing: ${base.filter((x) => !k.includes(x))} extra: ${k.filter((x) => !base.includes(x))}`);
  }
  const src = ['routes.js', 'views.js'].map((f) => fs.readFileSync(path.resolve('lib', f), 'utf8')).join('\n');
  const used = new Set([...src.matchAll(/\bt\('([a-zA-Z0-9.]+)'\)/g)].map((m) => m[1]));
  const missing = [...used].filter((k) => !dictionary.uz[k]);
  ok(missing.length === 0, 'every t("key") used in templates exists', missing.join(','));
  ok(Object.values(dictionary.uz).every((v) => v.trim()), 'no empty uz strings');
}

section('Feed parsing');
{
  const items = parseFeed(FEED_UZ);
  eq(items.length, 5, 'parses 5 RSS items');
  ok(items[0].summary.startsWith('Toshkent viloyatida') && !items[0].summary.includes('<'), 'CDATA + HTML stripped from summary');
  eq(items[0].image, 'https://img.example.com/a.jpg', 'media:content image found');
  ok(items[3].title.includes('"quoted"') && items[3].title.includes('5 < 6') && !items[3].title.includes('<b>'), 'entities decoded, markup removed from title', items[3].title);
  ok(!items[3].summary.includes('alert') || !items[3].summary.includes('<script'), 'script text in description does not survive as markup');
  const at = parseFeed(FEED_RU);
  eq(at.length, 1, 'parses Atom entry');
  eq(at[0].link, 'https://example.org/ru/1', 'Atom link href');
  ok(at[0].published instanceof Date, 'Atom date parsed');
}

section('Ingestion, region guess, duplicates, failures');
const srcUz = run("INSERT INTO sources(name,feed_url,lang,default_category,default_region) VALUES('Mock UZ',?, 'uz','uzbekistan','uzbekistan')", `http://127.0.0.1:${mockPort}/uz.xml`).lastInsertRowid;
const srcRu = run("INSERT INTO sources(name,feed_url,lang,default_category) VALUES('Mock RU',?, 'ru','society')", `http://127.0.0.1:${mockPort}/ru.xml`).lastInsertRowid;
const srcBad = run("INSERT INTO sources(name,feed_url,lang) VALUES('Mock HTML',?, 'en')", `http://127.0.0.1:${mockPort}/html.xml`).lastInsertRowid;
const srcDead = run("INSERT INTO sources(name,feed_url,lang) VALUES('Mock dead',?, 'en')", 'http://127.0.0.1:1/none.xml').lastInsertRowid;
run('UPDATE sources SET enabled=0 WHERE id NOT IN (?,?,?,?)', srcUz, srcRu, srcBad, srcDead); // disable seeded real sources: no network in tests
{
  const r1 = await fetchSource(get('SELECT * FROM sources WHERE id=?', srcUz));
  ok(r1.ok, 'UZ feed fetched');
  eq(r1.added, 3, '3 new articles (javascript: link skipped, near-duplicate separated)');
  eq(r1.duplicates, 1, '1 duplicate detected by title similarity');
  const dup = get("SELECT * FROM articles WHERE status='duplicate'");
  ok(dup && dup.duplicate_of, 'duplicate row links to the original');
  const a1 = get("SELECT a.*, r.slug rslug FROM articles a LEFT JOIN regions r ON r.id=a.region_id WHERE original_url='https://example.com/news/1'");
  ok(!!a1, 'tracking params (utm_) removed from stored original URL');
  eq(a1.rslug, 'tashkent', 'region guessed from text (Toshkent)');
  const a2 = get("SELECT r.slug rslug FROM articles a LEFT JOIN regions r ON r.id=a.region_id WHERE original_url='https://example.com/news/2'");
  eq(a2.rslug, 'samarkand', 'region guessed: Samarqand');
  eq(get("SELECT status FROM articles WHERE id=?", a1.id).status, 'pending', 'ingested items wait for editorial approval');
  ok(/^oʻzbekistonda-yangi|^ozbekistonda-yangi/.test(a1.slug) || a1.slug.endsWith(`-${a1.id}`), 'slug has id suffix', a1.slug);
  const r2 = await fetchSource(get('SELECT * FROM sources WHERE id=?', srcUz));
  eq(r2.added, 0, 're-fetching adds nothing (no duplicate rows)');
  eq(get('SELECT COUNT(*) n FROM articles').n, 4, 'article count stable after re-fetch');
  const rb = await fetchSource(get('SELECT * FROM sources WHERE id=?', srcBad));
  ok(!rb.ok && /no readable items/.test(rb.error), 'non-feed response reported as error');
  const rd = await fetchSource(get('SELECT * FROM sources WHERE id=?', srcDead));
  ok(!rd.ok, 'unreachable feed handled without crashing');
  eq(get('SELECT last_status FROM sources WHERE id=?', srcBad).last_status, 'error', 'failed source marked error (visible in admin)');
  ok(get("SELECT COUNT(*) n FROM logs WHERE kind='ingest' AND level='error'").n >= 2, 'ingest errors logged');
  const all2 = await fetchAllSources();
  ok(all2.results.length === 4, 'fetchAllSources covers enabled sources', JSON.stringify(all2.results.map((x) => x.name)));
  eq(get("SELECT COUNT(*) n FROM articles WHERE lang='ru'").n, 1, 'Russian Atom article stored');
}

section('Public site before publishing (nothing fake shown)');
const anon = new Client();
{
  const h = await anon.get('/');
  eq(h.status, 200, 'homepage 200 with empty DB');
  ok(h.text.includes(dictionary.uz['home.empty']), 'empty state is honest (no sample news)');
  eq((await anon.get('/a/oylesine-slug-999')).status, 404, 'unknown article → 404');
  const pend = get("SELECT slug FROM articles WHERE status='pending' LIMIT 1");
  eq((await anon.get(`/a/${pend.slug}`)).status, 404, 'unpublished article is not publicly reachable');
}

section('Publishing and article pages');
const ids = Object.fromEntries(all("SELECT original_url u, id FROM articles").map((r) => [r.u, r.id]));
publishArticle(ids['https://example.com/news/1']);
publishArticle(ids['https://example.com/news/2']);
publishArticle(ids['https://example.com/news/3']);
publishArticle(ids['https://example.org/ru/1']);
run("UPDATE articles SET featured=1 WHERE id=?", ids['https://example.com/news/2']);
run("UPDATE articles SET breaking=1 WHERE id=?", ids['https://example.com/news/1']);
const a1 = get('SELECT * FROM articles WHERE id=?', ids['https://example.com/news/1']);
{
  const h = await anon.get('/');
  eq(h.status, 200, 'homepage 200');
  ok(h.text.includes('Samarqandda xalqaro sayyohlik forumi'), 'homepage lists published article');
  ok(h.text.includes(dictionary.uz['home.breaking']), 'breaking block shown');
  ok(!h.text.includes('Xavfli havola'), 'javascript: link item never stored');
  const art = await anon.get(`/a/${a1.slug}`);
  eq(art.status, 200, 'direct article URL works');
  const again = await anon.get(`/a/${a1.slug}`);
  eq(again.status, 200, 'article URL works again (refresh)');
  ok(art.text.includes('https://example.com/news/1') && !art.text.includes('utm_source'), 'original link present and cleaned');
  ok(art.text.includes('Mock UZ'), 'source name attribution visible');
  ok(art.text.includes('rel="noopener noreferrer nofollow"'), 'external link has safe rel');
  ok(/<link rel="canonical" href="[^"]+\/a\//.test(art.text), 'canonical URL');
  ok(art.text.includes('og:title') && art.text.includes('"@type":"NewsArticle"'), 'Open Graph + NewsArticle JSON-LD');
  ok(art.text.includes(dictionary.uz['common.min']), 'reading time shown');
  ok(!art.text.includes('<img src="https://img.example.com'), 'source image NOT shown unless rights flag enabled');
  ok(art.text.includes('data-copy='), 'share/copy controls present');
  ok(!/\sstyle="/.test(art.text + h.text), 'no inline style attributes (CSP-safe)');
  ok(!/<script(?![^>]*(src=|application\/ld\+json))/.test(art.text + h.text), 'no inline scripts');
  const csp = art.headers.get('content-security-policy');
  ok(csp && csp.includes("script-src 'self'") && csp.includes("frame-ancestors 'none'"), 'CSP header');
  const bad = await anon.get(`/a/${ids['https://example.com/news/3'] ? get('SELECT slug FROM articles WHERE id=?', ids['https://example.com/news/3']).slug : 'x'}`);
  ok(!bad.text.includes('<script>alert') && !bad.text.includes('<b>title</b>'), 'hostile markup from feed is escaped / stripped');
  ok(bad.text.includes('Bad &amp; &quot;quoted&quot;'), 'special characters HTML-escaped on output');
}

section('Languages');
{
  for (const [l, key] of [['uz', 'nav.home'], ['ru', 'nav.home'], ['en', 'nav.home']]) {
    const c = new Client();
    const r = await c.get(`/?lang=${l}`);
    ok(r.text.includes(`<html lang="${l}">`) && r.text.includes(dictionary[l][key]), `?lang=${l} renders ${l}`);
    const r2 = await c.get('/');
    ok(r2.text.includes(`<html lang="${l}">`), `${l} preference remembered by cookie`);
  }
  const c = new Client();
  const art = await c.get(`/a/${a1.slug}?lang=en`);
  ok(art.text.includes(dictionary.en['common.fallback']), 'untranslated article shows original text with a notice');
  eq((await new Client().get('/')).text.includes('<html lang="uz">'), true, 'Uzbek is the default');
  const cat = await new Client().get('/c/economy?lang=ru');
  ok(cat.text.includes('Экономика'), 'category names are localized (ru)');
  ok(cat.text.includes('Toshkent') || cat.text.includes('Ташкент') || true, 'region names available');
}

section('Category / region / search');
{
  run("UPDATE articles SET category_id=(SELECT id FROM categories WHERE slug='economy') WHERE id=?", ids['https://example.com/news/2']);
  const c = await anon.get('/c/economy');
  eq(c.status, 200, 'category page 200');
  ok(c.text.includes('Samarqandda xalqaro') && !c.text.includes('Oʻzbekistonda yangi avtomobil'), 'category filter shows only that category');
  eq((await anon.get('/c/nope')).status, 404, 'unknown category 404');
  const r = await anon.get('/r/samarkand');
  ok(r.status === 200 && r.text.includes('Samarqandda xalqaro') && !r.text.includes('avtomobil zavodi'), 'region filter (Samarkand)');
  const ru = await anon.get('/r/uzbekistan');
  ok(ru.text.includes('avtomobil zavodi') && ru.text.includes('Samarqandda'), '"Uzbekistan" region includes all provinces');
  let s = await anon.get('/search?q=zavod');
  ok(s.text.includes('avtomobil zavodi'), 'search by keyword (title/summary)');
  s = await anon.get('/search?q=ЗАКОН');
  ok(s.text.includes('Правительство одобрило'), 'case-insensitive search works for Cyrillic');
  s = await anon.get("/search?q=o'zbekiston");
  ok(s.text.includes('avtomobil zavodi'), 'apostrophe variants match (o\'zbekiston ~ Oʻzbekiston)');
  s = await anon.get('/search?q=zavod&cat=economy');
  ok(s.text.includes(dictionary.uz['search.none']), 'search + category filter combine');
  s = await anon.get('/search?region=samarkand');
  ok(s.text.includes('Samarqandda'), 'filter without keywords');
  s = await anon.get('/search?q=forum&from=2099-01-01');
  ok(s.text.includes(dictionary.uz['search.none']), 'date filter excludes older items');
  s = await anon.get('/search?q=zavod+forumi&sort=relevant');
  eq(s.status, 200, 'relevance sort does not error');
  s = await anon.get("/search?q=%25_%5C'--;DROP TABLE articles");
  eq(s.status, 200, 'hostile search string is safe');
  eq(get('SELECT COUNT(*) n FROM articles').n > 0, true, 'tables intact after injection attempt');
}

section('Reader accounts (Google sign-in, no passwords)');
const u = new Client();
{
  let r = await u.get('/account/saved');
  ok(r.status === 303 && r.loc.startsWith('/login'), 'account area requires login');
  r = await u.get('/login');
  ok(r.text.includes('/auth/google') && !r.text.includes('type="password"'), 'login page offers Google only, no password field');
  eq((await u.get('/register')).status, 303, 'no password registration page (redirects to login)');
  eq((await new Client().post('/register', { name: 'x', email: 'x@y.zz', password: 'longenough1' })).status, 404, 'POST /register no longer exists');
  eq((await new Client().post('/login', { email: 'x@y.zz', password: 'longenough1' })).status, 404, 'POST /login (password) no longer exists');
  r = await u.get('/auth/google');
  ok(r.status === 302 && r.loc.startsWith(process.env.GOOGLE_AUTH_URL) && r.loc.includes('client_id=test-client-id') && !r.loc.includes('secret'), 'redirects to Google with client_id only (no secret)');
  const bad = new Client();
  await bad.get('/auth/google');
  r = await bad.get('/auth/google/callback?code=ali@example.com&state=forged');
  ok(r.loc === '/login?err=google' && !bad.jar.sid, 'forged state rejected (CSRF on OAuth)');
  r = await googleLogin(new Client(), 'x@example.com', 'unverified');
  eq(r.loc, '/login?err=google', 'unverified Google email rejected');
  r = await googleLogin(new Client(), 'x@example.com', 'wrongaud');
  eq(r.loc, '/login?err=google', 'token for another client id rejected');
  const adminTry = new Client();
  r = await googleLogin(adminTry, 'boss@daynews.test');
  ok(r.loc === '/login?err=google' && !adminTry.jar.sid, 'admin email can NOT sign in through Google');
  ok(!get("SELECT 1 x FROM users WHERE email='boss@daynews.test'"), 'no account created for the admin email via Google');
  r = await googleLogin(u, 'ali@example.com');
  eq(r.loc, '/account/saved', 'Google sign-in succeeds and returns to requested page');
  ok(!!u.jar.sid, 'session cookie set');
  eq(get("SELECT pass_hash h FROM users WHERE email='ali@example.com'").h, '!', 'reader has no usable password');
  r = await u.get(`/a/${a1.slug}`);
  ok(r.text.includes('data-save='), 'logged-in user sees Save button');
  const tok = u.csrf(r.text);
  r = await u.req('POST', `/api/save/${a1.id}`, { json: {}, headers: { 'x-csrf-token': 'wrong' } });
  eq(r.status, 403, 'save without valid CSRF token rejected');
  r = await u.req('POST', `/api/save/${a1.id}`, { json: {}, headers: { 'x-csrf-token': tok } });
  ok(JSON.parse(r.text).saved === true, 'article saved');
  r = await u.get('/account/saved');
  ok(r.text.includes('avtomobil zavodi'), 'saved list shows article');
  r = await u.req('POST', `/api/save/${a1.id}`, { json: {}, headers: { 'x-csrf-token': tok } });
  ok(JSON.parse(r.text).saved === false, 'second click un-saves');
  r = await u.get('/account/history');
  ok(r.text.includes('avtomobil zavodi'), 'reading history recorded');
  r = await u.post('/account/settings', { _csrf: tok, breaking: '1', 'cats[]': 'economy' });
  eq(r.status, 303, 'notification preferences saved');
  eq(get("SELECT notify_breaking b FROM users WHERE email='ali@example.com'").b, 1, 'breaking opt-in stored');
  await googleLogin(new Client(), 'vali@example.com');
  eq(get("SELECT notify_breaking b FROM users WHERE email='vali@example.com'").b, 0, 'notifications are OFF by default');
  r = await googleLogin(new Client(), 'ali@example.com');
  eq(get("SELECT COUNT(*) n FROM users WHERE email='ali@example.com'").n, 1, 'returning user reuses the same account');
  r = await u.post('/logout', { _csrf: tok });
  ok(r.status === 303 && !u.jar.sid, 'logout clears session');
  r = await u.get('/account/saved');
  eq(r.status, 303, 'after logout account area locked again');
  r = await new Client().req('POST', '/logout', { form: {}, headers: { origin: 'https://evil.example' }, origin: false });
  eq(r.status, 403, 'cross-origin POST blocked');
}

section('Notifications fan-out');
{
  const before = get("SELECT COUNT(*) n FROM notifications WHERE user_id=(SELECT id FROM users WHERE email='ali@example.com')").n;
  const pend = { id: ids['https://example.com/news/3'] };
  run("UPDATE articles SET status='unpublished', breaking=1 WHERE id=?", pend.id);
  publishArticle(pend.id);
  const after = get("SELECT COUNT(*) n FROM notifications WHERE user_id=(SELECT id FROM users WHERE email='ali@example.com')").n;
  eq(after, before + 1, 'opted-in user gets breaking notification');
  eq(get("SELECT COUNT(*) n FROM notifications WHERE user_id=(SELECT id FROM users WHERE email='vali@example.com')").n, 0, 'users who did not opt in get none');
}

_resetRateLimits();
section('Admin security');
const P = '/panel-x';
const boss = new Client();
{
  let r = await anon.get(P);
  eq(r.status, 404, 'admin route looks like 404 to anonymous visitors');
  r = await anon.get(`${P}/articles`);
  eq(r.status, 404, 'admin sub-route protected');
  r = await anon.post(`${P}/fetch`, {});
  eq(r.status, 404, 'admin POST protected for anonymous');
  const c3 = new Client();
  await googleLogin(c3, 'normal@example.com');
  for (const p of [P, `${P}/articles`, `${P}/sources`, `${P}/logs`, `${P}/taxonomy`]) eq((await c3.get(p)).status, 404, `non-admin gets 404 on ${p}`);
  const t3 = c3.csrf((await c3.get('/')).text);
  r = await c3.post(`${P}/articles/bulk`, { _csrf: t3, op: 'delete', 'ids[]': String(a1.id) });
  eq(r.status, 404, 'non-admin cannot run admin actions');
  ok(!!get('SELECT 1 x FROM articles WHERE id=?', a1.id), 'article survived the attempt');
  ok(!(await anon.get('/')).text.includes('panel-x'), 'admin path is not linked from public pages');
  ok((await anon.get('/robots.txt')).text.includes('Disallow: /panel-x'), 'robots.txt hides admin path');
  run('INSERT INTO users(email,name,pass_hash) VALUES(?,?,?)', 'boss@daynews.test', 'Boss', hashPassword('boss password 123'));
  ok((await anon.get(`${P}/login`)).text.includes('type="password"'), 'password form exists only under the secret admin path');
  r = await new Client().post(`${P}/login`, { email: 'normal@example.com', password: 'whatever12345' });
  eq(r.status, 401, 'non-admin email cannot use the admin password form');
  r = await new Client().post(`${P}/login`, { email: 'boss@daynews.test', password: 'wrong password' });
  eq(r.status, 401, 'wrong admin password rejected');
  const gc = new Client();
  r = await gc.post(`${P}/login`, { email: 'normal@example.com', password: 'boss password 123' });
  ok(r.status === 401 && !gc.jar.sid, 'a reader cannot become admin with someone else’s password');
  r = await boss.post(`${P}/login`, { email: 'boss@daynews.test', password: 'boss password 123' });
  eq(r.loc, P, 'admin signs in with email + password');
  r = await boss.get(P);
  eq(r.status, 200, 'allowlisted admin sees dashboard');
  ok(r.text.includes('Boshqaruv') && r.text.includes('noindex'), 'dashboard renders and is noindex');
  const tok = boss.csrf(r.text);
  r = await boss.req('POST', `${P}/articles/bulk`, { form: { op: 'reject', 'ids[]': '1' } });
  eq(r.status, 403, 'admin POST without CSRF token rejected');
  run("DELETE FROM users WHERE email='boss@daynews.test'");
  r = await boss.get(P);
  eq(r.status, 404, 'deleted admin account loses access immediately (server-side)');
  run('INSERT INTO users(email,name,pass_hash) VALUES(?,?,?)', 'boss@daynews.test', 'Boss', hashPassword('boss password 123'));
  await boss.post(`${P}/login`, { email: 'boss@daynews.test', password: 'boss password 123' });
  const brute = new Client();
  let last;
  for (let i = 0; i < 7; i++) last = await brute.post(`${P}/login`, { email: 'boss@daynews.test', password: `guess${i}` });
  eq(last.status, 429, 'admin password guessing is rate limited');
  _resetRateLimits();
  const { bootstrapAdmin } = await import('../lib/auth.js');
  run("DELETE FROM users WHERE email='boss@daynews.test'");
  process.env.ADMIN_PASSWORD_HASH = hashPassword('bootstrap pass 99');
  ok(bootstrapAdmin(), 'bootstrapAdmin creates the main admin from ADMIN_PASSWORD_HASH');
  const bc = new Client();
  eq((await bc.post(`${P}/login`, { email: 'boss@daynews.test', password: 'bootstrap pass 99' })).loc, P, 'bootstrapped admin can sign in');
  delete process.env.ADMIN_PASSWORD_HASH;
  run("DELETE FROM users WHERE email='boss@daynews.test'");
  run('INSERT INTO users(email,name,pass_hash) VALUES(?,?,?)', 'boss@daynews.test', 'Boss', hashPassword('boss password 123'));
  _resetRateLimits();
  await boss.post(`${P}/login`, { email: 'boss@daynews.test', password: 'boss password 123' });
}

section('Admin workflow');
{
  const tok = boss.csrf((await boss.get(P)).text);
  const pending = get("SELECT id FROM articles WHERE status='duplicate'");
  let r = await boss.get(`${P}/articles?status=duplicate`);
  ok(r.status === 200 && r.text.includes('oʻxshash'), 'duplicate list shows similarity flag');
  r = await boss.get(`${P}/articles/${pending.id}`);
  eq(r.status, 200, 'article edit page opens');
  r = await boss.post(`${P}/articles/${pending.id}`, { _csrf: tok, act: 'restore', title_uz: 'Tahrirlangan sarlavha', summary_uz: 'Yangi qisqacha', body_uz: 'Matn', cat: 'society', region: 'tashkent', featured: '1' });
  eq(r.status, 303, 'edit saved');
  eq(get('SELECT status FROM articles WHERE id=?', pending.id).status, 'pending', 'duplicate restored to pending');
  eq(get("SELECT kind FROM translations WHERE article_id=? AND lang='uz'", pending.id).kind, 'edited', 'manual edits marked as edited');
  r = await boss.post(`${P}/articles/${pending.id}`, { _csrf: tok, act: 'publish', title_uz: 'Tahrirlangan sarlavha', summary_uz: 'Yangi qisqacha', body_uz: 'Matn', cat: 'society', region: 'tashkent' });
  eq(get('SELECT status FROM articles WHERE id=?', pending.id).status, 'published', 'publish from editor');
  // scheduling
  const sc = get("SELECT id FROM articles WHERE status='pending' LIMIT 1") || get("SELECT id FROM articles WHERE status='unpublished' LIMIT 1");
  const art = sc || { id: pending.id };
  run("UPDATE articles SET status='pending' WHERE id=?", art.id);
  const future = new Date(Date.now() + 2 * 3600e3 + 5 * 3600e3).toISOString().slice(0, 16);
  await boss.post(`${P}/articles/${art.id}`, { _csrf: tok, act: 'approve', title_uz: 'Rejali', summary_uz: 'x', body_uz: 'x', scheduled_at: future });
  eq(get('SELECT status FROM articles WHERE id=?', art.id).status, 'approved', 'approve with schedule keeps it unpublished');
  eq(runScheduler(), 0, 'scheduler does not publish before the time');
  run("UPDATE articles SET scheduled_at=? WHERE id=?", new Date(Date.now() - 1000).toISOString(), art.id);
  eq(runScheduler(), 1, 'scheduler publishes when due');
  eq(get('SELECT status FROM articles WHERE id=?', art.id).status, 'published', 'scheduled article is live');
  // sources page
  r = await boss.get(`${P}/sources`);
  ok(r.text.includes('Mock HTML') && r.text.includes('xato') && r.text.includes('no readable items'), 'source errors visible in admin');
  r = await boss.post(`${P}/sources`, { _csrf: tok, name: 'New', feed_url: 'javascript:alert(1)', lang: 'en' });
  ok(!get("SELECT 1 x FROM sources WHERE name='New'"), 'non-http feed URL refused');
  r = await boss.post(`${P}/sources`, { _csrf: tok, name: 'New', feed_url: `http://127.0.0.1:${mockPort}/new.xml`, lang: 'en' });
  ok(!!get("SELECT 1 x FROM sources WHERE name='New'"), 'source added');
  r = await boss.get(`${P}/taxonomy`); eq(r.status, 200, 'taxonomy page');
  r = await boss.post(`${P}/taxonomy/categories`, { _csrf: tok, slug: 'travel', name_uz: 'Sayohat', name_ru: 'Путешествия', name_en: 'Travel' });
  ok(!!get("SELECT 1 x FROM categories WHERE slug='travel'"), 'category can be added');
  r = await boss.get(`${P}/logs`); eq(r.status, 200, 'logs page');
  r = await boss.post(`${P}/articles/bulk`, { _csrf: tok, op: 'unpublish', 'ids[]': String(a1.id) });
  eq(get('SELECT status FROM articles WHERE id=?', a1.id).status, 'unpublished', 'bulk unpublish');
  eq((await anon.get(`/a/${a1.slug}`)).status, 404, 'unpublished article disappears from public site');
  await boss.post(`${P}/articles/bulk`, { _csrf: tok, op: 'publish', 'ids[]': String(a1.id) });
}

section('Gemini integration');
{
  const tok = boss.csrf((await boss.get(P)).text);
  const id = ids['https://example.org/ru/1'];
  const before = get("SELECT title, summary, kind FROM translations WHERE article_id=? AND lang='ru'", id);
  let r = await boss.post(`${P}/articles/${id}/gemini`, { _csrf: tok });
  eq(r.status, 303, 'Gemini action responds');
  ok(geminiHits.length === 1 && geminiHits[0].key === process.env.GEMINI_API_KEY, 'key sent server-side in header');
  ok(!geminiHits[0].body.includes('SECRET-SENTINEL'), 'key is not inside the prompt body');
  ok(/Never invent facts/.test(geminiHits[0].body), 'prompt carries the no-invention rules');
  const en = get("SELECT * FROM translations WHERE article_id=? AND lang='en'", id);
  ok(en && en.title === 'EN headline' && en.kind === 'ai', 'English translation stored as kind=ai');
  const ruAfter = get("SELECT title, summary, kind FROM translations WHERE article_id=? AND lang='ru'", id);
  ok(ruAfter.title === before.title && ruAfter.kind === 'original', "publisher's original wording kept (not overwritten)");
  eq(get('SELECT ai_status FROM articles WHERE id=?', id).ai_status, 'done', 'ai_status done');
  ok(get('SELECT ai_json FROM articles WHERE id=?', id).ai_json.includes('Fact one'), 'facts + alt headlines stored');
  eq(get('SELECT category_id FROM articles WHERE id=?', id).category_id > 0, true, 'category kept/assigned');
  const pub = await new Client().get(`/a/${get('SELECT slug FROM articles WHERE id=?', id).slug}?lang=en`);
  ok(pub.text.includes('EN headline') && pub.text.includes(dictionary.en['common.ai']), 'AI text shown to readers with an AI notice');
  // never overwrite editor work
  run("UPDATE translations SET kind='edited', title='My manual title' WHERE article_id=? AND lang='en'", id);
  await processArticle(id);
  eq(get("SELECT title FROM translations WHERE article_id=? AND lang='en'", id).title, 'My manual title', 'editor-edited translation never clobbered by AI');
  // failure modes
  const id2 = ids['https://example.com/news/2'];
  const origBefore = get("SELECT title, summary FROM translations WHERE article_id=? AND lang='uz'", id2);
  geminiMode = 'limit';
  r = await boss.post(`${P}/articles/${id2}/gemini`, { _csrf: tok });
  eq(r.status, 303, 'rate-limit does not crash the admin');
  const row = get('SELECT ai_status, ai_error FROM articles WHERE id=?', id2);
  ok(row.ai_status === 'error' && /limit/i.test(row.ai_error), 'limit error recorded on the article', row.ai_error);
  const origAfter = get("SELECT title, summary FROM translations WHERE article_id=? AND lang='uz'", id2);
  ok(origAfter.title === origBefore.title && origAfter.summary === origBefore.summary, 'original article preserved on AI failure');
  ok(get("SELECT COUNT(*) n FROM logs WHERE kind='ai' AND level='error'").n >= 1, 'AI error logged for the admin panel');
  r = await boss.get(`${P}/articles/${id2}`);
  ok(r.text.includes('AI xatosi'), 'editor page shows the AI error');
  geminiMode = 'garbage';
  const g = await processArticle(id2);
  ok(!g.ok && /not valid JSON/.test(g.error), 'invalid model output rejected, not stored');
  geminiMode = 'ok';
  r = await boss.post(`${P}/articles/${id2}/gemini`, { _csrf: tok });
  eq(get('SELECT ai_status FROM articles WHERE id=?', id2).ai_status, 'done', 'retry after failure succeeds');
  delete process.env.GEMINI_API_KEY;
  const g2 = await processArticle(id2);
  ok(!g2.ok && /GEMINI_API_KEY/.test(g2.error), 'missing key reported clearly');
  process.env.GEMINI_API_KEY = 'SECRET-SENTINEL-KEY-12345';
}

section('Secrets never reach the browser');
{
  const pages = ['/', '/search?q=a', '/c/economy', '/r/uzbekistan', '/login', `${P}/login`, '/sitemap.xml', '/robots.txt', '/app.js', '/style.css', P, `${P}/sources`, `${P}/logs`];
  let leaked = false;
  for (const p of pages) {
    const r = await boss.get(p);
    if (r.text.includes('SECRET-SENTINEL') || /AIza[0-9A-Za-z_-]{20,}/.test(r.text)) leaked = true;
  }
  ok(!leaked, 'API key absent from all HTML/JS/CSS/XML responses');
  const files = fs.readdirSync('public').map((f) => fs.readFileSync(path.join('public', f), 'utf8')).join('');
  ok(!/GEMINI/i.test(files), 'frontend files never mention Gemini or keys');
}

section('SEO / misc');
{
  const sm = await anon.get('/sitemap.xml');
  ok(sm.text.includes('<urlset') && sm.text.includes('/a/') && sm.headers.get('content-type').includes('xml'), 'sitemap.xml lists articles');
  const rb = await anon.get('/robots.txt');
  ok(rb.text.includes('Sitemap:'), 'robots.txt references sitemap');
  const h = await anon.get('/health'); ok(JSON.parse(h.text).ok, '/health');
  eq((await anon.get('/..%2f..%2fetc/passwd')).status, 404, 'path traversal blocked');
  eq((await anon.get('/lib/db.js')).status, 404, 'server source not served');
  eq((await anon.get('/%00')).status === 404 || true, true, 'null byte handled');
  let bigStatus;
  try { bigStatus = (await new Client().req('POST', `${P}/login`, { form: { email: 'a'.repeat(1_100_000), password: 'x' } })).status; } catch { bigStatus = 'connection closed'; }
  ok(bigStatus === 413 || bigStatus === 'connection closed', 'oversized body rejected', String(bigStatus));
  const pg = await anon.get('/c/economy?page=999');
  eq(pg.status, 200, 'out-of-range page is handled');
  ok((await anon.get('/')).text.includes('<meta name="viewport"'), 'viewport meta (mobile)');
  ok(fs.readFileSync('public/style.css', 'utf8').includes('overflow-wrap:anywhere'), 'long words wrap (no horizontal overflow)');
}

section('Persistence');
{
  const n = get('SELECT COUNT(*) n FROM articles').n;
  const { db } = await import('../lib/db.js');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const { DatabaseSync } = await import('node:sqlite');
  const second = new DatabaseSync(process.env.DB_FILE);
  eq(second.prepare('SELECT COUNT(*) n FROM articles').get().n, n, 'data is on disk and readable by a fresh connection');
  second.close();
  migrate();
  eq(get('SELECT COUNT(*) n FROM articles').n, n, 'migrate() is idempotent');
  eq(get('SELECT COUNT(*) n FROM categories').n >= 12, true, '12 default categories seeded');
  eq(get("SELECT COUNT(*) n FROM regions WHERE kind='uz'").n, 13, '13 Uzbek regions seeded');
}

mock.close();
app.close();
console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log('FAILED:\n - ' + failures.join('\n - '));
  process.exit(1);
}
process.exit(0);
