import { all, get, run } from './db.js';
import { esc, asInt, fold, nowIso, truncate } from './util.js';
import { randomBytes } from 'node:crypto';
import { LANGS, isLang } from './i18n.js';
import { baseUrl, requireCsrf } from './http.js';
import { createSession, destroySession, isAdminEmail, rateLimit, validEmail } from './auth.js';
import {
  countPublished, getPublishedBySlug, listPublished, popular, recommended, recordView,
} from './articles.js';
import {
  card, catName, emptyState, errorPage, fmtDate, layout, nm, pageUrl, pager, regName, section, shareLinks, taxonomy,
} from './views.js';

const PER_PAGE = 18;

export const routes = [];
const r = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp(`^${pattern.replace(/:([a-z]+)/g, (_, k) => (keys.push(k), '([^/]+)'))}/?$`);
  routes.push({ method, re, keys, handler });
};

const safeNext = (n) => (typeof n === 'string' && /^\/(?!\/)[^\s\\]*$/.test(n) ? n : '/account');

/* ---------- Home ---------- */
r('GET', '/', (ctx) => {
  const { t, lang } = ctx;
  const breaking = listPublished(lang, { where: 'a.breaking=1', limit: 3, order: 'a.published_at DESC' });
  let hero = listPublished(lang, { where: 'a.featured=1', limit: 4 });
  const latestAll = listPublished(lang, { limit: 16 });
  if (!hero.length) hero = latestAll.slice(0, 4);
  const heroIds = new Set(hero.map((a) => a.id));
  const latest = latestAll.filter((a) => !heroIds.has(a.id)).slice(0, 10);
  const pop = popular(lang, 5);
  const shown = [...heroIds, ...latest.map((a) => a.id)];
  const rec = recommended(lang, ctx.user, 4, shown);
  const { cats, regs } = taxonomy();

  let body;
  if (!latestAll.length) {
    body = `<h1 class="sr-only">DayNews</h1>${emptyState(ctx, t('home.empty'), t('home.emptyHint'))}`;
  } else {
    const parts = [`<h1 class="sr-only">DayNews — ${esc(t('site.tagline'))}</h1>`];
    if (breaking.length) {
      parts.push(`<section class="breaking" aria-label="${esc(t('home.breaking'))}"><span class="tag-breaking big">${esc(t('home.breaking'))}</span><ul>${breaking.map((a) => `<li><a href="/a/${esc(a.slug)}">${esc(a.title)}</a></li>`).join('')}</ul></section>`);
    }
    const [h0, ...hrest] = hero;
    parts.push(`<section class="hero" aria-label="${esc(t('home.featured'))}">${card(h0, ctx, 'lg')}<div class="hero-side">${hrest.map((a) => card(a, ctx, 'row')).join('')}</div></section>`);
    const popHtml = pop.length ? `<ol class="poplist">${pop.map((a) => `<li><a href="/a/${esc(a.slug)}">${esc(a.title)}</a><span>${a.views} ${esc(t('common.views'))}</span></li>`).join('')}</ol>` : '';
    parts.push(`<div class="cols"><div>${section(t('home.latest'), `<div class="grid">${latest.map((a) => card(a, ctx)).join('')}</div>`)}</div>
      <aside>${pop.length ? section(t('home.popular'), popHtml, { cls: 'side' }) : ''}</aside></div>`);
    if (rec.length) parts.push(section(t('home.recommended'), `<div class="grid grid-4">${rec.map((a) => card(a, ctx, 'sm')).join('')}</div>`));
    const uzRegs = regs.filter((x) => x.kind === 'uz');
    const regional = listPublished(lang, { where: "a.region_id IN (SELECT id FROM regions WHERE kind='uz')", limit: 4 });
    if (regional.length) {
      parts.push(section(t('home.regional'), `<div class="chips">${uzRegs.map((x) => `<a href="/r/${esc(x.slug)}">${esc(nm(x, lang))}</a>`).join('')}</div><div class="grid grid-4">${regional.map((a) => card(a, ctx, 'sm')).join('')}</div>`));
    }
    let n = 0;
    for (const c of cats) {
      if (n >= 4) break;
      const rows = listPublished(lang, { where: 'a.category_id=?', params: [c.id], limit: 3 });
      if (!rows.length) continue;
      n++;
      parts.push(section(nm(c, lang), `<div class="grid grid-3">${rows.map((a) => card(a, ctx, 'sm')).join('')}</div>`, { more: { href: `/c/${c.slug}`, label: t('common.more') } }));
    }
    body = parts.join('\n');
  }
  ctx.html(layout(ctx, { body, active: 'home' }));
});

/* ---------- Category / Region listings ---------- */
function listing(ctx, { title, where, params, path, active, desc }) {
  const { t, lang } = ctx;
  const page = Math.max(1, asInt(ctx.query.page, 1));
  const total = countPublished(where, params);
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));
  const rows = listPublished(lang, { where, params, limit: PER_PAGE, offset: (page - 1) * PER_PAGE });
  const body = `<h1 class="page-title">${esc(title)}</h1>${rows.length ? `<div class="grid">${rows.map((a) => card(a, ctx)).join('')}</div>` : emptyState(ctx, t('home.empty'))}${pager(ctx, path, {}, page, pages)}`;
  ctx.html(layout(ctx, { title, desc, body, active, canonical: `${baseUrl()}${path}${page > 1 ? `?page=${page}` : ''}` }));
}

r('GET', '/c/:slug', (ctx) => {
  const c = get('SELECT * FROM categories WHERE slug=? AND enabled=1', ctx.params.slug);
  if (!c) return notFound(ctx);
  listing(ctx, { title: nm(c, ctx.lang), where: 'a.category_id=?', params: [c.id], path: `/c/${c.slug}`, active: `c:${c.slug}` });
});
r('GET', '/r/:slug', (ctx) => {
  const rg = get('SELECT * FROM regions WHERE slug=? AND enabled=1', ctx.params.slug);
  if (!rg) return notFound(ctx);
  // "Uzbekistan" as a region also includes every Uzbek province.
  const where = rg.slug === 'uzbekistan' ? "a.region_id IN (SELECT id FROM regions WHERE kind='uz')" : 'a.region_id=?';
  listing(ctx, { title: nm(rg, ctx.lang), where, params: rg.slug === 'uzbekistan' ? [] : [rg.id], path: `/r/${rg.slug}` });
});

export function notFound(ctx) {
  ctx.html(errorPage(ctx, 404), 404);
}

/* ---------- Article ---------- */
r('GET', '/a/:slug', (ctx) => {
  const { t, lang } = ctx;
  const a = getPublishedBySlug(lang, ctx.params.slug);
  if (!a) return notFound(ctx);
  if (ctx.method !== 'HEAD') recordView(a.id, ctx.user?.id);
  const url = `${baseUrl()}/a/${a.slug}`;
  const orig = get('SELECT original_url FROM articles WHERE id=?', a.id).original_url;
  const savedNow = ctx.user ? !!get('SELECT 1 AS x FROM saved WHERE user_id=? AND article_id=?', ctx.user.id, a.id) : false;
  const related = listPublished(lang, {
    where: 'a.id<>? AND (a.category_id=(SELECT category_id FROM articles WHERE id=?) OR a.region_id=(SELECT region_id FROM articles WHERE id=?))',
    params: [a.id, a.id, a.id], limit: 4, order: 'a.published_at DESC',
  });
  const img = a.image_ok && a.image_url ? `<figure class="lead-img"><img src="${esc(a.image_url)}" alt="" referrerpolicy="no-referrer" width="1200" height="675"></figure>` : '';
  const paragraphs = (a.body || '').split(/\n{2,}|\n/).map((p) => p.trim()).filter(Boolean);
  const bodyHtml = paragraphs.filter((p) => p !== a.summary).map((p) => `<p>${esc(p)}</p>`).join('');
  const saveBtn = ctx.user
    ? `<button type="button" class="btn ghost" data-save="${a.id}" data-on="${savedNow ? 1 : 0}" data-label-on="${esc(t('common.saved'))}" data-label-off="${esc(t('common.save'))}" aria-pressed="${savedNow}">${esc(savedNow ? t('common.saved') : t('common.save'))}</button>`
    : `<a class="btn ghost" href="/login?next=${encodeURIComponent(`/a/${a.slug}`)}">${esc(t('common.save'))}</a>`;
  const body = `<article class="article">
  <div class="kicker">${a.breaking ? `<span class="tag-breaking">${esc(t('home.breaking'))}</span>` : ''}${a.cat ? `<a class="tag" href="/c/${esc(a.cat)}">${esc(catName(a.cat, ctx))}</a>` : ''}${a.region ? `<a class="tag" href="/r/${esc(a.region)}">${esc(regName(a.region, ctx))}</a>` : ''}</div>
  <h1>${esc(a.title)}</h1>
  <p class="byline"><time datetime="${esc(a.published_at)}">${esc(fmtDate(a.published_at, lang))}</time> · ${esc(t('common.source'))}: <strong>${esc(a.source_name)}</strong> · ${a.reading_min} ${esc(t('common.min'))}</p>
  ${img}
  ${a.summary ? `<p class="lede">${esc(a.summary)}</p>` : ''}
  <div class="prose">${bodyHtml}</div>
  ${a.fallback ? `<p class="note">${esc(t('common.fallback'))}</p>` : ''}
  ${a.kind === 'ai' || (a.kind === 'edited' && lang !== a.orig_lang) ? `<p class="note">${esc(t('common.ai'))}</p>` : ''}
  <div class="source-box"><p>${esc(t('article.sourceNote'))}</p>
    <a class="btn" href="${esc(orig)}" target="_blank" rel="noopener noreferrer nofollow">${esc(t('article.openOriginal'))} — ${esc(a.source_name)} ↗</a></div>
  <div class="actions">${saveBtn}${shareLinks(url, a.title, t)}</div>
</article>
${related.length ? section(t('common.related'), `<div class="grid grid-4">${related.map((x) => card(x, ctx, 'sm')).join('')}</div>`) : ''}`;
  const jsonld = {
    '@context': 'https://schema.org', '@type': 'NewsArticle', headline: truncate(a.title, 110), datePublished: a.published_at,
    inLanguage: lang, mainEntityOfPage: url, url, isBasedOn: orig,
    publisher: { '@type': 'Organization', name: 'DayNews', logo: { '@type': 'ImageObject', url: `${baseUrl()}/logo.svg` } },
    author: { '@type': 'Organization', name: a.source_name }, description: truncate(a.summary, 200),
    ...(a.image_ok && a.image_url ? { image: [a.image_url] } : {}),
  };
  ctx.html(layout(ctx, { title: a.title, desc: a.summary, canonical: url, og: { type: 'article' }, body, jsonld }));
});

/* ---------- Search ---------- */
r('GET', '/search', (ctx) => {
  const { t, lang } = ctx;
  const q = String(ctx.query.q || '').trim().slice(0, 100);
  const cat = String(ctx.query.cat || '');
  const reg = String(ctx.query.region || '');
  const from = /^\d{4}-\d{2}-\d{2}$/.test(ctx.query.from || '') ? ctx.query.from : '';
  const sort = ctx.query.sort === 'relevant' && q ? 'relevant' : 'newest';
  const page = Math.max(1, asInt(ctx.query.page, 1));
  const { cats, regs } = taxonomy();
  const where = [];
  const params = [];
  const scoreParts = [];
  const scoreParams = [];
  const tokens = fold(q).split(/\s+/).filter(Boolean).slice(0, 6);
  for (const tok of tokens) {
    const like = `%${tok.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    where.push(`EXISTS (SELECT 1 FROM translations x WHERE x.article_id=a.id AND (x.title_lc LIKE ? ESCAPE '\\' OR x.sum_lc LIKE ? ESCAPE '\\'))`);
    params.push(like, like);
    scoreParts.push(`(SELECT COUNT(*) FROM translations x WHERE x.article_id=a.id AND x.title_lc LIKE ? ESCAPE '\\')*3 + (SELECT COUNT(*) FROM translations x WHERE x.article_id=a.id AND x.sum_lc LIKE ? ESCAPE '\\')`);
    scoreParams.push(like, like);
  }
  const c = cats.find((x) => x.slug === cat);
  if (c) { where.push('a.category_id=?'); params.push(c.id); }
  const rg = regs.find((x) => x.slug === reg);
  if (rg) {
    if (rg.slug === 'uzbekistan') where.push("a.region_id IN (SELECT id FROM regions WHERE kind='uz')");
    else { where.push('a.region_id=?'); params.push(rg.id); }
  }
  if (from) { where.push('a.published_at>=?'); params.push(`${from}T00:00:00Z`); }
  const hasFilter = tokens.length || c || rg || from;
  const w = where.join(' AND ');
  let rows = [];
  let total = 0;
  if (hasFilter) {
    total = countPublished(w, params);
    const order = sort === 'relevant' ? `(${scoreParts.join(' + ')}) DESC, a.published_at DESC` : 'a.published_at DESC';
    rows = listPublished(lang, {
      where: w, params, order, orderParams: sort === 'relevant' ? scoreParams : [], limit: PER_PAGE, offset: (page - 1) * PER_PAGE,
    });
  }
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));
  const opt = (v, label, cur) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(label)}</option>`;
  const form = `<form class="filters" action="/search" method="get">
  <label class="f-q"><span class="sr-only">${esc(t('search.title'))}</span><input type="search" name="q" value="${esc(q)}" maxlength="100" placeholder="${esc(t('search.placeholder'))}"></label>
  <label>${esc(t('search.category'))}<select name="cat">${opt('', t('search.any'), cat)}${cats.map((x) => opt(x.slug, nm(x, lang), cat)).join('')}</select></label>
  <label>${esc(t('search.region'))}<select name="region">${opt('', t('search.any'), reg)}${regs.map((x) => opt(x.slug, nm(x, lang), reg)).join('')}</select></label>
  <label>${esc(t('search.from'))}<input type="date" name="from" value="${esc(from)}"></label>
  <label>${esc(t('search.sort'))}<select name="sort">${opt('newest', t('search.newest'), sort)}${opt('relevant', t('search.relevant'), sort)}</select></label>
  <button class="btn" type="submit">${esc(t('search.apply'))}</button></form>`;
  const result = !hasFilter
    ? emptyState(ctx, t('search.prompt'))
    : rows.length
      ? `<p class="small">${total} ${esc(t('search.results'))}</p><div class="grid">${rows.map((a) => card(a, ctx)).join('')}</div>`
      : emptyState(ctx, t('search.none'));
  const body = `<h1 class="page-title">${esc(t('search.title'))}</h1>${form}${result}${pager(ctx, '/search', { q, cat, region: reg, from, sort }, page, pages)}`;
  ctx.html(layout(ctx, { title: q ? `${t('search.title')}: ${q}` : t('search.title'), body, robots: 'noindex,follow', canonical: `${baseUrl()}/search` }));
});

/* ---------- Language switch (kept for no-JS fallbacks) ---------- */
r('GET', '/lang/:l', (ctx) => {
  const l = ctx.params.l;
  if (isLang(l)) ctx.cookie('lang', l, { maxAge: 31536000, httpOnly: false });
  const n = String(ctx.query.next || '');
  ctx.redirect(/^\/(?!\/)[^\s\\]*$/.test(n) ? n : '/');
});

/* ---------- Auth: readers sign in with Google only (no passwords for readers) ---------- */
const GOOGLE_AUTH_URL = () => process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = () => process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const googleOn = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

r('GET', '/login', (ctx) => {
  if (ctx.user) return ctx.redirect('/account');
  const { t } = ctx;
  const err = ctx.query.err === 'google' ? t('auth.googleFail') : '';
  const next = safeNext(ctx.query.next || '');
  ctx.html(layout(ctx, {
    title: t('auth.login'), robots: 'noindex',
    body: `<section class="auth"><h1>${esc(t('auth.login'))}</h1>
    ${err ? `<p class="alert" role="alert">${esc(err)}</p>` : ''}
    ${googleOn()
      ? `<p><a class="btn" href="/auth/google?next=${encodeURIComponent(next)}">${esc(t('auth.google'))}</a></p><p class="small">${esc(t('auth.googleHint'))}</p>`
      : `<p class="alert">${esc(t('auth.googleOff'))}</p>`}
    <p class="small">${esc(t('auth.why'))}</p></section>`,
  }));
});
r('GET', '/register', (ctx) => ctx.redirect('/login'));

r('GET', '/auth/google', (ctx) => {
  if (!googleOn()) return ctx.redirect('/login?err=google');
  const state = randomBytes(16).toString('base64url');
  ctx.cookie('gstate', state, { maxAge: 600 });
  ctx.cookie('gnext', safeNext(ctx.query.next || ''), { maxAge: 600 });
  const q = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: `${baseUrl()}/auth/google/callback`, response_type: 'code',
    scope: 'openid email profile', state, prompt: 'select_account',
  });
  ctx.redirect(`${GOOGLE_AUTH_URL()}?${q}`, 302);
});

r('GET', '/auth/google/callback', async (ctx) => {
  const fail = () => ctx.redirect('/login?err=google');
  const { code, state } = ctx.query;
  if (!googleOn() || !rateLimit(`g:${ctx.ip}`, 30, 15 * 60_000)) return fail();
  if (!code || !state || state !== ctx.cookies.gstate) return fail();
  const next = safeNext(ctx.cookies.gnext || '');
  ctx.cookie('gstate', '', { maxAge: 0 });
  ctx.cookie('gnext', '', { maxAge: 0 });
  let p;
  try {
    const resp = await fetch(GOOGLE_TOKEN_URL(), {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({
        code, client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: `${baseUrl()}/auth/google/callback`, grant_type: 'authorization_code',
      }),
    });
    if (!resp.ok) return fail();
    // The id_token comes straight from Google's token endpoint over TLS in exchange for our secret, so it is trusted;
    // we still check issuer, audience, expiry and that Google verified the email.
    const tok = await resp.json();
    p = JSON.parse(Buffer.from(String(tok.id_token).split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return fail();
  }
  const email = String(p.email || '').trim().toLowerCase();
  const okClaims = ['https://accounts.google.com', 'accounts.google.com'].includes(p.iss) && p.aud === process.env.GOOGLE_CLIENT_ID
    && p.exp * 1000 > Date.now() && p.email_verified === true && validEmail(email);
  // The administrator's email can only ever sign in with the admin password, never through Google.
  if (!okClaims || isAdminEmail(email)) return fail();
  let u = get('SELECT id FROM users WHERE email=?', email);
  if (!u) {
    const name = String(p.name || email.split('@')[0]).trim().slice(0, 60) || 'User';
    u = { id: Number(run("INSERT INTO users(email,name,pass_hash,lang,created_at) VALUES(?,?,'!',?,?)", email, name, ctx.lang, nowIso()).lastInsertRowid) };
  }
  const s = createSession(u.id);
  ctx.cookie('sid', s.token, { maxAge: s.maxAge });
  ctx.redirect(next);
});

r('POST', '/logout', (ctx) => {
  requireCsrf(ctx);
  destroySession(ctx.sid);
  ctx.cookie('sid', '', { maxAge: 0 });
  ctx.redirect('/');
});

/* ---------- Account ---------- */
const needUser = (ctx) => {
  if (!ctx.user) {
    ctx.redirect(`/login?next=${encodeURIComponent(ctx.path)}`);
    return false;
  }
  return true;
};
const acctNav = (ctx, cur) => {
  const { t } = ctx;
  const unread = get('SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND is_read=0', ctx.user.id).n;
  const items = [['saved', t('account.saved')], ['history', t('account.history')], ['notifications', `${t('account.notifications')}${unread ? ` (${unread})` : ''}`], ['settings', t('account.settings')]];
  return `<nav class="tabs" aria-label="${esc(t('account.title'))}">${items.map(([k, l]) => `<a href="/account/${k}"${k === cur ? ' aria-current="page"' : ''}>${esc(l)}</a>`).join('')}
  <form method="post" action="/logout"><input type="hidden" name="_csrf" value="${esc(ctx.csrf)}"><button class="linkbtn" type="submit">${esc(t('auth.logout'))}</button></form></nav>`;
};
const acctPage = (ctx, cur, inner) => ctx.html(layout(ctx, { title: ctx.t('account.title'), robots: 'noindex', body: `<h1 class="page-title">${esc(ctx.t('account.title'))}: ${esc(ctx.user.name)}</h1>${acctNav(ctx, cur)}${inner}` }));

r('GET', '/account', (ctx) => ctx.redirect('/account/saved'));
r('GET', '/account/saved', (ctx) => {
  if (!needUser(ctx)) return;
  const rows = listPublished(ctx.lang, { where: 'a.id IN (SELECT article_id FROM saved WHERE user_id=?)', params: [ctx.user.id], limit: 60 });
  acctPage(ctx, 'saved', rows.length ? `<div class="grid">${rows.map((a) => card(a, ctx)).join('')}</div>` : emptyState(ctx, ctx.t('account.emptySaved')));
});
r('GET', '/account/history', (ctx) => {
  if (!needUser(ctx)) return;
  const ids = all('SELECT article_id FROM history WHERE user_id=? ORDER BY viewed_at DESC LIMIT 60', ctx.user.id).map((x) => x.article_id);
  const rows = ids.length ? listPublished(ctx.lang, { where: `a.id IN (${ids.map(() => '?').join(',')})`, params: ids, limit: 60 }) : [];
  const ordered = ids.map((id) => rows.find((x) => x.id === id)).filter(Boolean);
  const clear = `<form method="post" action="/account/history/clear"><input type="hidden" name="_csrf" value="${esc(ctx.csrf)}"><button class="btn ghost" type="submit">${esc(ctx.t('account.clearHistory'))}</button></form>`;
  acctPage(ctx, 'history', ordered.length ? `${clear}<div class="grid">${ordered.map((a) => card(a, ctx)).join('')}</div>` : emptyState(ctx, ctx.t('account.emptyHistory')));
});
r('POST', '/account/history/clear', (ctx) => {
  requireCsrf(ctx);
  run('DELETE FROM history WHERE user_id=?', ctx.user.id);
  ctx.redirect('/account/history');
});
r('GET', '/account/notifications', (ctx) => {
  if (!needUser(ctx)) return;
  const items = all(
    `SELECT n.id, n.is_read, n.kind, n.created_at, a.slug, COALESCE(t.title, o.title) AS title FROM notifications n
     JOIN articles a ON a.id=n.article_id AND a.status='published'
     LEFT JOIN translations t ON t.article_id=a.id AND t.lang=? LEFT JOIN translations o ON o.article_id=a.id AND o.lang=a.lang
     WHERE n.user_id=? ORDER BY n.id DESC LIMIT 50`, ctx.lang, ctx.user.id);
  run('UPDATE notifications SET is_read=1 WHERE user_id=?', ctx.user.id);
  acctPage(ctx, 'notifications', items.length
    ? `<ul class="notifs">${items.map((n) => `<li class="${n.is_read ? '' : 'new'}"><a href="/a/${esc(n.slug)}">${esc(n.title)}</a><time datetime="${esc(n.created_at)}">${esc(fmtDate(n.created_at, ctx.lang))}</time></li>`).join('')}</ul>`
    : emptyState(ctx, ctx.t('account.emptyNotif')));
});
r('GET', '/account/settings', (ctx) => {
  if (!needUser(ctx)) return;
  const { t, lang, user } = ctx;
  const { cats, regs } = taxonomy();
  const myCats = user.notify_cats.split(',');
  const myRegs = user.notify_regions.split(',');
  const chk = (name, val, on, label) => `<label class="chk"><input type="checkbox" name="${name}[]" value="${esc(val)}"${on ? ' checked' : ''}> ${esc(label)}</label>`;
  const saved = ctx.query.saved ? `<p class="ok" role="status">${esc(t('account.prefSaved'))}</p>` : '';
  acctPage(ctx, 'settings', `${saved}<form class="prefs" method="post" action="/account/settings"><input type="hidden" name="_csrf" value="${esc(ctx.csrf)}">
    <p class="small">${esc(t('account.prefsHint'))}</p>
    <label class="chk"><input type="checkbox" name="breaking" value="1"${user.notify_breaking ? ' checked' : ''}> ${esc(t('account.prefBreaking'))}</label>
    <fieldset><legend>${esc(t('account.prefCats'))}</legend>${cats.map((c) => chk('cats', c.slug, myCats.includes(c.slug), nm(c, lang))).join('')}</fieldset>
    <fieldset><legend>${esc(t('account.prefRegions'))}</legend>${regs.map((x) => chk('regions', x.slug, myRegs.includes(x.slug), nm(x, lang))).join('')}</fieldset>
    <button class="btn" type="submit">${esc(t('account.save'))}</button></form>`);
});
r('POST', '/account/settings', (ctx) => {
  requireCsrf(ctx);
  const { cats, regs } = taxonomy();
  const okC = new Set(cats.map((c) => c.slug));
  const okR = new Set(regs.map((x) => x.slug));
  const pick = (v, ok) => [].concat(v || []).filter((s) => ok.has(s)).join(',');
  run('UPDATE users SET notify_breaking=?, notify_cats=?, notify_regions=? WHERE id=?', ctx.body.breaking === '1' ? 1 : 0, pick(ctx.body.cats, okC), pick(ctx.body.regions, okR), ctx.user.id);
  ctx.redirect('/account/settings?saved=1');
});

/* ---------- JSON API used by the Save button ---------- */
r('POST', '/api/save/:id', (ctx) => {
  if (!ctx.user) return ctx.json({ error: 'login' }, 401);
  requireCsrf(ctx);
  const id = asInt(ctx.params.id);
  if (!get("SELECT 1 AS x FROM articles WHERE id=? AND status='published'", id)) return ctx.json({ error: 'not_found' }, 404);
  const has = get('SELECT 1 AS x FROM saved WHERE user_id=? AND article_id=?', ctx.user.id, id);
  if (has) run('DELETE FROM saved WHERE user_id=? AND article_id=?', ctx.user.id, id);
  else run('INSERT INTO saved(user_id,article_id,created_at) VALUES(?,?,?)', ctx.user.id, id, nowIso());
  ctx.json({ saved: !has });
});

/* ---------- SEO files & health ---------- */
r('GET', '/robots.txt', (ctx) => {
  const admin = process.env.ADMIN_PATH || '/admin';
  ctx.send(200, `User-agent: *\nAllow: /\nDisallow: ${admin}\nDisallow: /account\nDisallow: /api/\nDisallow: /search\nSitemap: ${baseUrl()}/sitemap.xml\n`, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
});
r('GET', '/sitemap.xml', (ctx) => {
  const b = baseUrl();
  const urls = [`<url><loc>${b}/</loc></url>`];
  for (const c of all('SELECT slug FROM categories WHERE enabled=1')) urls.push(`<url><loc>${b}/c/${esc(c.slug)}</loc></url>`);
  for (const x of all('SELECT slug FROM regions WHERE enabled=1')) urls.push(`<url><loc>${b}/r/${esc(x.slug)}</loc></url>`);
  for (const a of all("SELECT slug, updated_at FROM articles WHERE status='published' ORDER BY published_at DESC LIMIT 5000")) {
    urls.push(`<url><loc>${b}/a/${esc(a.slug)}</loc><lastmod>${esc(a.updated_at.slice(0, 10))}</lastmod></url>`);
  }
  ctx.send(200, `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`, { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=900' });
});
r('GET', '/health', (ctx) => ctx.json({ ok: true, time: nowIso(), published: countPublished() }));

void LANGS;
