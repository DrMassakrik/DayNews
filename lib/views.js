import { all } from './db.js';
import { esc, truncate } from './util.js';
import { LANGS, LANG_NAMES, LOCALES } from './i18n.js';
import { baseUrl } from './http.js';

export const taxonomy = () => ({
  cats: all('SELECT * FROM categories WHERE enabled=1 ORDER BY sort'),
  regs: all('SELECT * FROM regions WHERE enabled=1 ORDER BY sort'),
});
export const nm = (row, lang) => (row ? row[`name_${lang}`] || row.name_en : '');

export function fmtDate(iso, lang, withTime = true) {
  try {
    return new Intl.DateTimeFormat(LOCALES[lang] || 'en-GB', {
      dateStyle: 'medium', ...(withTime ? { timeStyle: 'short' } : {}), timeZone: 'Asia/Tashkent',
    }).format(new Date(iso));
  } catch {
    return String(iso).slice(0, 16).replace('T', ' ');
  }
}

const MARK = `<svg viewBox="0 0 48 48" width="40" height="40" aria-hidden="true" focusable="false"><rect width="48" height="48" rx="10" fill="#151a22"/><path d="M8 33h32" stroke="#4f8cff" stroke-width="3" stroke-linecap="round"/><path d="M14 33a10 10 0 0 1 20 0" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/><path d="M24 11v5M11.5 16.5l3.5 3.5M36.5 16.5L33 20" stroke="#4f8cff" stroke-width="3" stroke-linecap="round"/></svg>`;
export const logoMark = MARK;

const ICON_SEARCH = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16 16l5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`;

function langUrl(ctx, l) {
  const q = new URLSearchParams(ctx.query);
  q.set('lang', l);
  return `${ctx.path}?${q}`;
}

export function pageUrl(path, params) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v !== '' && v != null) q.set(k, v);
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}

export function layout(ctx, { title, desc, canonical, og = {}, body, jsonld, robots, active = '', admin = false }) {
  const { t, lang, user } = ctx;
  const { cats, regs } = taxonomy();
  const site = 'DayNews';
  const fullTitle = title ? `${title} — ${site}` : `${site} — ${t('site.tagline')}`;
  const description = desc || t('site.desc');
  const canon = canonical || `${baseUrl()}${ctx.path === '/' ? '/' : ctx.path}`;
  const ogImage = og.image || `${baseUrl()}/logo.svg`;
  const alt = LANGS.map((l) => `<link rel="alternate" hreflang="${l}" href="${esc(`${canon}${canon.includes('?') ? '&' : '?'}lang=${l}`)}">`).join('');
  const catLinks = cats.map((c) => `<a href="/c/${esc(c.slug)}"${active === `c:${c.slug}` ? ' aria-current="page"' : ''}>${esc(nm(c, lang))}</a>`).join('');
  const regGroup = (kind) => regs.filter((r) => r.kind === kind).map((r) => `<a href="/r/${esc(r.slug)}">${esc(nm(r, lang))}</a>`).join('');
  const langLinks = LANGS.map((l) => `<a href="${esc(langUrl(ctx, l))}" lang="${l}" hreflang="${l}"${l === lang ? ' aria-current="true" class="on"' : ''}>${l.toUpperCase()}</a>`).join('');
  const acct = user
    ? `<a class="pill" href="/account">${esc(truncate(user.name, 14))}</a>`
    : `<a class="pill" href="/login">${esc(t('auth.login'))}</a>`;
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(fullTitle)}</title>
<meta name="description" content="${esc(truncate(description, 300))}">
<meta name="theme-color" content="#0b0d11">
${robots ? `<meta name="robots" content="${robots}">` : ''}
<link rel="canonical" href="${esc(canon)}">
${admin ? '' : alt}
<meta property="og:site_name" content="${site}">
<meta property="og:type" content="${og.type || 'website'}">
<meta property="og:title" content="${esc(title || site)}">
<meta property="og:description" content="${esc(truncate(description, 300))}">
<meta property="og:url" content="${esc(canon)}">
<meta property="og:image" content="${esc(ogImage)}">
<meta property="og:locale" content="${esc(LOCALES[lang].replace('-', '_'))}">
<meta name="twitter:card" content="summary">
<meta name="csrf" content="${esc(ctx.csrf)}">
<link rel="icon" href="/logo.svg" type="image/svg+xml">
<link rel="stylesheet" href="/style.css">
${jsonld ? `<script type="application/ld+json">${JSON.stringify(jsonld).replace(/</g, '\\u003c')}</script>` : ''}
</head>
<body>
<a class="skip" href="#main">${esc(t('nav.skip'))}</a>
<header class="site-header">
  <div class="wrap bar">
    <a class="brand" href="/" aria-label="DayNews">${MARK}<span class="brand-name">Day<b>News</b></span></a>
    <form class="search" action="/search" role="search">
      <input type="search" name="q" placeholder="${esc(t('search.placeholder'))}" aria-label="${esc(t('search.placeholder'))}" maxlength="100" value="">
      <button type="submit" aria-label="${esc(t('search.button'))}">${ICON_SEARCH}</button>
    </form>
    <nav class="langs" aria-label="${esc(t('lang.label'))}">${langLinks}</nav>
    ${acct}
    <details class="menu">
      <summary aria-label="${esc(t('nav.menu'))}"><span class="burger" aria-hidden="true"></span></summary>
      <div class="menu-panel">
        <p class="menu-h">${esc(t('nav.sections'))}</p><div class="menu-links">${catLinks}</div>
        <p class="menu-h">${esc(t('nav.regions'))}</p><div class="menu-links">${regGroup('uz')}${regGroup('world')}</div>
      </div>
    </details>
  </div>
  <nav class="catnav" aria-label="${esc(t('nav.sections'))}">
    <div class="wrap catnav-in">
      <a href="/"${active === 'home' ? ' aria-current="page"' : ''}>${esc(t('nav.home'))}</a>${catLinks}
      <details class="regnav"><summary>${esc(t('nav.regions'))}</summary><div class="regnav-panel">${regGroup('uz')}<hr>${regGroup('world')}</div></details>
    </div>
  </nav>
</header>
<main id="main" class="wrap main">${body}</main>
<footer class="site-footer">
  <div class="wrap foot">
    <div><a class="brand" href="/" aria-label="DayNews">${MARK}<span class="brand-name">Day<b>News</b></span></a>
      <p>${esc(t('footer.aboutText'))}</p></div>
    <div><h2>${esc(t('footer.sources'))}</h2><p>${esc(t('footer.sourcesText'))}</p><p class="small">${esc(t('footer.disclaimer'))}</p></div>
    <div><h2>${esc(t('nav.sections'))}</h2><div class="foot-links">${catLinks}</div></div>
  </div>
  <div class="wrap foot-bottom">© ${new Date().getFullYear()} DayNews. ${esc(t('footer.rights'))}</div>
</footer>
<script src="/app.js" defer></script>
</body>
</html>`;
}

const PH = `<div class="ph" aria-hidden="true">${MARK.replace('width="40" height="40"', 'width="56" height="56"')}</div>`;

export function card(a, ctx, kind = 'md') {
  const { t, lang } = ctx;
  const img = a.image_ok && a.image_url
    ? `<img src="${esc(a.image_url)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" width="640" height="360">`
    : PH;
  const href = `/a/${esc(a.slug)}`;
  const tags = `${a.breaking ? `<span class="tag-breaking">${esc(t('home.breaking'))}</span>` : ''}${a.cat ? `<a class="tag" href="/c/${esc(a.cat)}">${esc(catName(a.cat, ctx))}</a>` : ''}`;
  return `<article class="card card-${kind}">
  <a class="card-img" href="${href}" tabindex="-1" aria-hidden="true">${img}</a>
  <div class="card-body">
    <div class="kicker">${tags}<time datetime="${esc(a.published_at)}">${esc(fmtDate(a.published_at, lang))}</time></div>
    <h3><a href="${href}">${esc(a.title)}</a></h3>
    ${kind === 'row' ? '' : `<p class="sum">${esc(truncate(a.summary, kind === 'lg' ? 260 : 150))}</p>`}
    <div class="meta">${esc(a.source_name)} · ${a.reading_min} ${esc(t('common.min'))}</div>
  </div>
</article>`;
}

export function catName(slug, ctx) {
  const c = all('SELECT * FROM categories WHERE slug=?', slug)[0];
  return c ? nm(c, ctx.lang) : slug;
}
export function regName(slug, ctx) {
  const r = all('SELECT * FROM regions WHERE slug=?', slug)[0];
  return r ? nm(r, ctx.lang) : slug;
}

export function section(title, inner, { more, cls = '' } = {}) {
  return `<section class="block ${cls}"><div class="block-h"><h2>${esc(title)}</h2>${more ? `<a href="${esc(more.href)}">${esc(more.label)} →</a>` : ''}</div>${inner}</section>`;
}

export function pager(ctx, path, params, page, pages) {
  if (pages <= 1) return '';
  const { t } = ctx;
  const link = (p, label, rel) => `<a href="${esc(pageUrl(path, { ...params, page: p > 1 ? p : '' }))}"${rel ? ` rel="${rel}"` : ''}>${label}</a>`;
  return `<nav class="pager" aria-label="${esc(t('common.page'))}">
  ${page > 1 ? link(page - 1, `← ${esc(t('common.prev'))}`, 'prev') : '<span></span>'}
  <span>${esc(t('common.page'))} ${page} / ${pages}</span>
  ${page < pages ? link(page + 1, `${esc(t('common.next'))} →`, 'next') : '<span></span>'}
</nav>`;
}

export function emptyState(ctx, text, hint) {
  return `<div class="empty"><p>${esc(text)}</p>${hint ? `<p class="small">${esc(hint)}</p>` : ''}</div>`;
}

export function errorPage(ctx, status) {
  const { t } = ctx;
  const k = status === 404 ? '404' : '500';
  return layout(ctx, {
    title: t(`err.${k}.title`), robots: 'noindex',
    body: `<div class="empty big"><h1>${status}</h1><h2>${esc(t(`err.${k}.title`))}</h2><p>${esc(t(`err.${k}.text`))}</p><p><a class="btn" href="/">${esc(t('nav.home'))}</a></p></div>`,
  });
}

export function shareLinks(url, title, t) {
  const u = encodeURIComponent(url);
  const x = encodeURIComponent(title);
  return `<div class="share"><span>${esc(t('common.share'))}:</span>
  <a rel="noopener nofollow" target="_blank" href="https://t.me/share/url?url=${u}&amp;text=${x}">Telegram</a>
  <a rel="noopener nofollow" target="_blank" href="https://wa.me/?text=${x}%20${u}">WhatsApp</a>
  <a rel="noopener nofollow" target="_blank" href="https://www.facebook.com/sharer/sharer.php?u=${u}">Facebook</a>
  <a rel="noopener nofollow" target="_blank" href="https://x.com/intent/post?text=${x}&amp;url=${u}">X</a>
  <button type="button" data-copy="${esc(url)}" data-done="${esc(t('common.copied'))}">${esc(t('common.copy'))}</button></div>`;
}
