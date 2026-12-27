import { all, get, run, log } from './db.js';
import { esc, asInt, nowIso, truncate, safeHttpUrl } from './util.js';
import { LANGS, LANG_NAMES } from './i18n.js';
import { requireCsrf } from './http.js';
import { burnPasswordTime, createSession, isAdminEmail, rateLimit, validEmail, verifyPassword } from './auth.js';
import { layout, fmtDate, pageUrl, pager } from './views.js';
import {
  categoryIdBySlug, deleteArticle, getAdminArticle, publishArticle, regionIdBySlug, setStatus, unpublishArticle, upsertTranslation,
} from './articles.js';
import { fetchAllSources, fetchSource } from './ingest.js';
import { fixGrammar, geminiConfigured, processArticle } from './gemini.js';

export const adminPath = () => (process.env.ADMIN_PATH || '/admin').replace(/\/+$/, '') || '/admin';

const STATUSES = ['pending', 'approved', 'published', 'unpublished', 'duplicate', 'rejected'];
const ST_UZ = { pending: 'Kutilmoqda', approved: 'Tasdiqlangan', published: 'Nashr qilingan', unpublished: 'Nashrdan olingan', duplicate: 'Dublikat', rejected: 'Rad etilgan' };
const toTashkent = (iso) => (iso ? new Date(new Date(iso).getTime() + 5 * 3600e3).toISOString().slice(0, 16) : '');
const fromTashkent = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v || '')) return null;
  const d = new Date(`${v}:00+05:00`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

export function adminRoutes() {
  const P = adminPath();
  const list = [];
  const a = (method, sub, handler) => {
    const keys = [];
    const re = new RegExp(`^${P.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${sub.replace(/:([a-z]+)/g, (_, k) => (keys.push(k), '([^/]+)'))}/?$`);
    list.push({
      method, re, keys,
      handler: async (ctx) => {
        // Server-side authorization on EVERY admin endpoint. Non-admins get a plain 404 so the route is not revealed.
        if (!ctx.user || !ctx.user.isAdmin) return ctx.html('<!doctype html><title>404</title><h1>404</h1>', 404);
        if (method === 'POST') requireCsrf(ctx);
        return handler(ctx);
      },
    });
  };


  /* ---------- Admin sign-in (password). Lives under the secret admin path; the public site never links here. ---------- */
  const escRe = P.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const loginPage = (ctx, error = '', email = '') => layout(ctx, {
    title: 'Admin', robots: 'noindex,nofollow', admin: true,
    body: `<section class="auth"><h1>Admin</h1>${error ? `<p class="alert" role="alert">${esc(error)}</p>` : ''}
    <form method="post" action="${P}/login" autocomplete="on">
      <label>Email<input type="email" name="email" required maxlength="254" value="${esc(email)}" autocomplete="username"></label>
      <label>Parol<input type="password" name="password" required maxlength="200" autocomplete="current-password"></label>
      <button class="btn" type="submit">Kirish</button></form></section>`,
  });
  list.push({ method: 'GET', re: new RegExp(`^${escRe}/login/?$`), keys: [], handler: (ctx) => (ctx.user?.isAdmin ? ctx.redirect(P) : ctx.html(loginPage(ctx))) });
  list.push({
    method: 'POST', re: new RegExp(`^${escRe}/login/?$`), keys: [],
    handler: (ctx) => {
      const email = String(ctx.body.email || '').trim().toLowerCase();
      const pw = String(ctx.body.password || '').slice(0, 200);
      const bad = (status = 401) => ctx.html(loginPage(ctx, 'Email yoki parol notoʻgʻri.', email), status);
      if (!rateLimit(`adm:${ctx.ip}`, 8, 15 * 60_000) || !rateLimit(`adm:${email}`, 5, 15 * 60_000)) return ctx.html(loginPage(ctx, 'Juda koʻp urinish. 15 daqiqadan soʻng qayta urinib koʻring.', email), 429);
      const u = validEmail(email) && isAdminEmail(email) ? get('SELECT id, pass_hash FROM users WHERE email=?', email) : null;
      const ok = u ? verifyPassword(pw, u.pass_hash) : (burnPasswordTime(pw), false);
      if (!ok) { log('system', 'warn', `Failed admin login from ${ctx.ip}`); return bad(); }
      const s = createSession(u.id);
      ctx.cookie('sid', s.token, { maxAge: s.maxAge });
      ctx.redirect(P);
    },
  });

  const csrf = (ctx) => `<input type="hidden" name="_csrf" value="${esc(ctx.csrf)}">`;
  const back = (ctx, to, msg) => ctx.redirect(`${P}${to}${msg ? `${to.includes('?') ? '&' : '?'}msg=${encodeURIComponent(msg)}` : ''}`);

  const page = (ctx, cur, title, inner) => {
    const nav = [['', 'Boshqaruv'], ['/articles', 'Maqolalar'], ['/sources', 'Manbalar'], ['/taxonomy', 'Boʻlim va hududlar'], ['/logs', 'Jurnal']];
    const msg = ctx.query.msg ? `<p class="ok" role="status">${esc(ctx.query.msg)}</p>` : '';
    ctx.html(layout(ctx, {
      title: `Admin — ${title}`, robots: 'noindex,nofollow', admin: true,
      body: `<div class="adm"><h1>DayNews admin</h1>
      <nav class="adm-nav" aria-label="Admin">${nav.map(([k, l]) => `<a href="${P}${k}"${k === cur ? ' aria-current="page"' : ''}>${l}</a>`).join('')}</nav>${msg}${inner}</div>`,
    }));
  };

  /* ---------- Dashboard ---------- */
  a('GET', '', (ctx) => {
    const cnt = Object.fromEntries(all('SELECT status, COUNT(*) n FROM articles GROUP BY status').map((r) => [r.status, r.n]));
    const src = Object.fromEntries(all('SELECT last_status s, COUNT(*) n FROM sources WHERE enabled=1 GROUP BY last_status').map((r) => [r.s, r.n]));
    const users = get('SELECT COUNT(*) n FROM users').n;
    const v7 = get("SELECT COALESCE(SUM(n),0) n FROM views_daily WHERE day>=?", new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10)).n;
    const days = all('SELECT day, SUM(n) n FROM views_daily GROUP BY day ORDER BY day DESC LIMIT 7');
    const maxN = Math.max(1, ...days.map((d) => d.n));
    const top = all("SELECT a.id, a.views, o.title FROM articles a JOIN translations o ON o.article_id=a.id AND o.lang=a.lang WHERE a.status='published' ORDER BY a.views DESC LIMIT 5");
    const ingErr = all("SELECT * FROM logs WHERE kind='ingest' AND level='error' ORDER BY id DESC LIMIT 5");
    const aiErr = all("SELECT * FROM logs WHERE kind='ai' AND level='error' ORDER BY id DESC LIMIT 5");
    const stat = (label, n, bad) => `<div class="stat${bad && n ? ' bad' : ''}"><b>${n}</b><span>${label}</span></div>`;
    const errList = (rows) => (rows.length ? `<ul>${rows.map((l) => `<li class="errtxt">${esc(fmtDate(l.created_at, 'uz'))} — ${esc(l.message)}</li>`).join('')}</ul>` : '<p class="small">Xatolik yoʻq.</p>');
    page(ctx, '', 'Boshqaruv', `
      <div class="stats">${stat('Kutilmoqda', cnt.pending || 0)}${stat('Tasdiqlangan (rejada)', cnt.approved || 0)}${stat('Nashr qilingan', cnt.published || 0)}${stat('Dublikatlar', cnt.duplicate || 0)}
      ${stat('Foydalanuvchilar', users)}${stat('Koʻrishlar (7 kun)', v7)}${stat('Manbalar: ishlayapti', src.ok || 0)}${stat('Manbalar: xato', src.error || 0, true)}${stat('Manbalar: hali tekshirilmagan', src.never || 0)}</div>
      <p>Gemini: <span class="st ${geminiConfigured() ? 'ok' : 'error'}">${geminiConfigured() ? 'kalit oʻrnatilgan' : 'GEMINI_API_KEY yoʻq'}</span>
      <form class="inline" method="post" action="${P}/fetch">${csrf(ctx)}<button class="btn sm" type="submit">Yangiliklarni hozir yigʻish</button></form></p>
      <div class="two"><section><h2>Yigʻish xatolari</h2>${errList(ingErr)}</section><section><h2>AI xatolari</h2>${errList(aiErr)}</section></div>
      <div class="two"><section><h2>Koʻrishlar (kunlik)</h2>${days.length ? `<table class="tbl">${days.map((d) => `<tr><td>${esc(d.day)}</td><td><meter min="0" max="${maxN}" value="${d.n}"></meter></td><td>${d.n}</td></tr>`).join('')}</table>` : '<p class="small">Hali maʼlumot yoʻq.</p>'}</section>
      <section><h2>Eng koʻp oʻqilgan</h2>${top.length ? `<ol>${top.map((t) => `<li><a href="${P}/articles/${t.id}">${esc(truncate(t.title, 70))}</a> — ${t.views}</li>`).join('')}</ol>` : '<p class="small">Hali maʼlumot yoʻq.</p>'}</section></div>`);
  });

  a('POST', '/fetch', async (ctx) => {
    const res = await fetchAllSources();
    if (res.busy) return back(ctx, '', 'Yigʻish allaqachon ishlayapti.');
    const ok = res.results.filter((r) => r.ok).length;
    back(ctx, '', `Yigʻish tugadi: ${ok}/${res.results.length} manba ishladi. Xatolar uchun Manbalar sahifasiga qarang.`);
  });

  /* ---------- Articles ---------- */
  a('GET', '/articles', (ctx) => {
    const status = STATUSES.includes(ctx.query.status) ? ctx.query.status : ctx.query.status === 'all' ? '' : 'pending';
    const q = String(ctx.query.q || '').trim().slice(0, 80);
    const pg = Math.max(1, asInt(ctx.query.page, 1));
    const per = 40;
    const where = [];
    const params = [];
    if (status) { where.push('a.status=?'); params.push(status); }
    if (q) { where.push('(o.title LIKE ? OR a.source_name LIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = get(`SELECT COUNT(*) n FROM articles a JOIN translations o ON o.article_id=a.id AND o.lang=a.lang ${w}`, ...params).n;
    const rows = all(
      `SELECT a.id,a.status,a.source_name,a.published_at,a.featured,a.breaking,a.ai_status,a.duplicate_of,a.slug,o.title,c.slug cat,r.slug region
       FROM articles a JOIN translations o ON o.article_id=a.id AND o.lang=a.lang
       LEFT JOIN categories c ON c.id=a.category_id LEFT JOIN regions r ON r.id=a.region_id ${w}
       ORDER BY a.published_at DESC LIMIT ? OFFSET ?`, ...params, per, (pg - 1) * per);
    const counts = Object.fromEntries(all('SELECT status, COUNT(*) n FROM articles GROUP BY status').map((r2) => [r2.status, r2.n]));
    const tabs = [...STATUSES.map((s) => [s, `${ST_UZ[s]} (${counts[s] || 0})`]), ['all', 'Hammasi']]
      .map(([k, l]) => `<a href="${pageUrl(`${P}/articles`, { status: k, q })}"${(status || 'all') === k ? ' aria-current="page"' : ''}>${esc(l)}</a>`).join('');
    const table = rows.length ? `<form method="post" action="${P}/articles/bulk">${csrf(ctx)}
      <div class="tblwrap"><table class="tbl"><thead><tr><th></th><th>Sarlavha</th><th>Manba</th><th>Holat</th><th>Sana</th><th></th></tr></thead><tbody>
      ${rows.map((x) => `<tr><td><input type="checkbox" name="ids[]" value="${x.id}" aria-label="Tanlash"></td>
        <td><a href="${P}/articles/${x.id}">${esc(truncate(x.title, 110))}</a>${x.featured ? ' ⭐' : ''}${x.breaking ? ' <span class="tag-breaking">shoshilinch</span>' : ''}${x.duplicate_of ? ` <span class="small">(№${x.duplicate_of} ga oʻxshash)</span>` : ''}</td>
        <td>${esc(x.source_name)}</td><td><span class="st ${x.status}">${esc(ST_UZ[x.status] || x.status)}</span>${x.ai_status === 'error' ? ' <span class="st error">AI xato</span>' : ''}</td>
        <td>${esc(fmtDate(x.published_at, 'uz', false))}</td><td><a class="btn sm ghost" href="${P}/articles/${x.id}">Tahrirlash</a></td></tr>`).join('')}
      </tbody></table></div>
      <p class="rowact"><select name="op" aria-label="Amal"><option value="publish">Tanlanganlarni nashr qilish</option><option value="approve">Tasdiqlash</option><option value="unpublish">Nashrdan olish</option><option value="reject">Rad etish</option><option value="restore">Kutilmoqdaga qaytarish</option><option value="delete">Oʻchirish</option></select>
      <button class="btn sm" type="submit">Bajarish</button></p></form>` : '<p class="small">Bu holatda maqola yoʻq.</p>';
    page(ctx, '/articles', 'Maqolalar', `<nav class="adm-nav">${tabs}</nav>
      <form method="get" action="${P}/articles" class="rowact"><input type="hidden" name="status" value="${esc(status || 'all')}"><input type="search" name="q" value="${esc(q)}" placeholder="Sarlavha yoki manba"><button class="btn sm" type="submit">Qidirish</button></form>
      ${table}${pager({ t: (k) => ({ 'common.page': 'Sahifa', 'common.prev': 'Oldingi', 'common.next': 'Keyingi' })[k] }, `${P}/articles`, { status: status || 'all', q }, pg, Math.max(1, Math.ceil(total / per)))}`);
  });

  a('POST', '/articles/bulk', (ctx) => {
    const ids = [].concat(ctx.body.ids || []).map((x) => asInt(x)).filter(Boolean).slice(0, 500);
    const op = ctx.body.op;
    let n = 0;
    for (const id of ids) {
      if (!get('SELECT 1 AS x FROM articles WHERE id=?', id)) continue;
      if (op === 'publish') publishArticle(id);
      else if (op === 'approve') setStatus(id, 'approved');
      else if (op === 'unpublish') unpublishArticle(id);
      else if (op === 'reject') setStatus(id, 'rejected');
      else if (op === 'restore') setStatus(id, 'pending');
      else if (op === 'delete') deleteArticle(id);
      else continue;
      n++;
    }
    back(ctx, '/articles?status=all', `${n} ta maqola ustida amal bajarildi.`);
  });

  const catSel = (name, cur) => `<select name="${name}"><option value="">—</option>${all('SELECT slug,name_uz FROM categories ORDER BY sort').map((c) => `<option value="${esc(c.slug)}"${c.slug === cur ? ' selected' : ''}>${esc(c.name_uz)}</option>`).join('')}</select>`;
  const regSel = (name, cur) => `<select name="${name}"><option value="">—</option>${all('SELECT slug,name_uz FROM regions ORDER BY sort').map((c) => `<option value="${esc(c.slug)}"${c.slug === cur ? ' selected' : ''}>${esc(c.name_uz)}</option>`).join('')}</select>`;

  a('GET', '/articles/:id', (ctx) => {
    const art = getAdminArticle(asInt(ctx.params.id));
    if (!art) return back(ctx, '/articles', 'Maqola topilmadi.');
    const ai = art.ai_json ? JSON.parse(art.ai_json) : null;
    const boxes = LANGS.map((l) => {
      const t = art.tr[l];
      const kind = t ? ({ original: 'asl matn', ai: 'AI tarjimasi', edited: 'tahrirlangan' })[t.kind] || t.kind : 'yoʻq';
      return `<div class="langbox"><h3>${esc(LANG_NAMES[l])} <span class="st">${esc(kind)}</span>${l === art.lang ? ' <span class="st">asl til</span>' : ''}</h3>
        <label>Sarlavha<input name="title_${l}" maxlength="300" value="${esc(t?.title || '')}"></label>
        <label>Qisqacha mazmun<textarea name="summary_${l}" maxlength="1000">${esc(t?.summary || '')}</textarea></label>
        <label>Matn<textarea name="body_${l}" maxlength="4000">${esc(t?.body || '')}</textarea></label></div>`;
    }).join('');
    const fixBtns = LANGS.filter((l) => art.tr[l]).map((l) => `<button class="btn sm ghost" type="submit" name="fix" value="${l}" formaction="${P}/articles/${art.id}/fix">Imlo: ${l.toUpperCase()}</button>`).join('');
    page(ctx, '/articles', `№${art.id}`, `
      <p><a href="${P}/articles?status=${esc(art.status)}">← Roʻyxatga qaytish</a> · <span class="st ${art.status}">${esc(ST_UZ[art.status] || art.status)}</span>
      · Manba: <strong>${esc(art.source_name)}</strong> · <a href="${esc(safeHttpUrl(art.original_url) || '#')}" target="_blank" rel="noopener noreferrer nofollow">asl maqola ↗</a>
      ${art.status === 'published' ? ` · <a href="/a/${esc(art.slug)}" target="_blank">saytda koʻrish</a>` : ''}
      ${art.duplicate_of ? ` · <a href="${P}/articles/${art.duplicate_of}">dublikat: №${art.duplicate_of}</a>` : ''}</p>
      ${art.ai_status === 'error' ? `<p class="alert">AI xatosi: ${esc(art.ai_error)} — keyinroq qayta urinib koʻring. Asl matn saqlangan.</p>` : ''}
      ${ai ? `<details><summary>AI maslahatlari (faqat manba matniga asoslangan)${ai.uncertain ? ' — ⚠ manba noaniq' : ''}</summary>
        <p><strong>Muqobil sarlavhalar:</strong></p><ul>${(ai.alt_titles || []).map((s) => `<li>${esc(s)}</li>`).join('')}</ul>
        <p><strong>Asosiy faktlar:</strong></p><ul>${(ai.facts || []).map((s) => `<li>${esc(s)}</li>`).join('')}</ul></details>` : ''}
      <form method="post" action="${P}/articles/${art.id}">${csrf(ctx)}
        <div class="two">${boxes}</div>
        <div class="two">
          <label>Boʻlim ${catSel('cat', art.cat)}</label><label>Hudud ${regSel('region', art.region)}</label>
          <label>Rejalashtirilgan nashr (Toshkent vaqti)<input type="datetime-local" name="scheduled_at" value="${esc(toTashkent(art.scheduled_at))}"></label>
        </div>
        <p class="rowact"><label class="chk"><input type="checkbox" name="featured" value="1"${art.featured ? ' checked' : ''}> Asosiy yangilik</label>
          <label class="chk"><input type="checkbox" name="breaking" value="1"${art.breaking ? ' checked' : ''}> Shoshilinch</label>
          <label class="chk"><input type="checkbox" name="image_ok" value="1"${art.image_ok ? ' checked' : ''}> Rasmni koʻrsatish (huquqi aniq boʻlsa)</label></p>
        ${art.image_url ? `<p class="small">Manba rasmi: ${esc(art.image_url)}</p>` : ''}
        <p class="rowact"><button class="btn" type="submit" name="act" value="save">Saqlash</button>
          <button class="btn" type="submit" name="act" value="publish">Saqlash va hozir nashr qilish</button>
          <button class="btn ghost" type="submit" name="act" value="approve">Tasdiqlash / rejalashtirish</button>
          <button class="btn ghost" type="submit" name="act" value="unpublish">Nashrdan olish</button>
          <button class="btn ghost" type="submit" name="act" value="reject">Rad etish</button>
          ${art.status === 'duplicate' ? '<button class="btn ghost" type="submit" name="act" value="restore">Dublikat emas</button>' : ''}</p>
        <p class="rowact">${fixBtns}</p>
      </form>
      <form class="rowact" method="post" action="${P}/articles/${art.id}/gemini">${csrf(ctx)}<button class="btn sm" type="submit"${geminiConfigured() ? '' : ' disabled'}>Gemini: qisqartirish + tarjima + boʻlim</button>
        ${geminiConfigured() ? '' : '<span class="errtxt">GEMINI_API_KEY oʻrnatilmagan</span>'}</form>
      <form method="post" action="${P}/articles/${art.id}/delete" class="inline">${csrf(ctx)}<button class="btn sm danger" type="submit">Butunlay oʻchirish</button></form>`);
  });

  a('POST', '/articles/:id', (ctx) => {
    const id = asInt(ctx.params.id);
    const art = getAdminArticle(id);
    if (!art) return back(ctx, '/articles', 'Maqola topilmadi.');
    for (const l of LANGS) {
      const title = String(ctx.body[`title_${l}`] || '').trim().slice(0, 300);
      if (!title) continue;
      const summary = String(ctx.body[`summary_${l}`] || '').trim().slice(0, 1000);
      const body = String(ctx.body[`body_${l}`] || '').trim().slice(0, 4000);
      const old = art.tr[l];
      if (!old || old.title !== title || old.summary !== summary || old.body !== body) upsertTranslation(id, l, { title, summary, body }, 'edited');
    }
    const sched = fromTashkent(ctx.body.scheduled_at);
    run('UPDATE articles SET category_id=?, region_id=?, featured=?, breaking=?, image_ok=?, scheduled_at=?, updated_at=? WHERE id=?',
      categoryIdBySlug(ctx.body.cat), regionIdBySlug(ctx.body.region), ctx.body.featured ? 1 : 0, ctx.body.breaking ? 1 : 0,
      ctx.body.image_ok && art.image_url ? 1 : 0, sched, nowIso(), id);
    const act = ctx.body.act;
    let msg = 'Saqlandi.';
    if (act === 'publish') { publishArticle(id); msg = 'Saqlandi va nashr qilindi.'; }
    else if (act === 'approve') { setStatus(id, 'approved'); msg = sched ? 'Tasdiqlandi: belgilangan vaqtda nashr qilinadi.' : 'Tasdiqlandi (hali nashr qilinmagan).'; }
    else if (act === 'unpublish') { unpublishArticle(id); msg = 'Nashrdan olindi.'; }
    else if (act === 'reject') { setStatus(id, 'rejected'); msg = 'Rad etildi.'; }
    else if (act === 'restore') { setStatus(id, 'pending'); run('UPDATE articles SET duplicate_of=NULL WHERE id=?', id); msg = 'Kutilmoqdaga qaytarildi.'; }
    back(ctx, `/articles/${id}`, msg);
  });

  a('POST', '/articles/:id/gemini', async (ctx) => {
    const id = asInt(ctx.params.id);
    if (!get('SELECT 1 AS x FROM articles WHERE id=?', id)) return back(ctx, '/articles', 'Maqola topilmadi.');
    const res = await processArticle(id);
    back(ctx, `/articles/${id}`, res.ok ? 'Gemini tayyor: tarjimalar qoʻshildi. Nashrdan oldin koʻrib chiqing.' : `Gemini xatosi: ${res.error}`);
  });

  a('POST', '/articles/:id/fix', async (ctx) => {
    const id = asInt(ctx.params.id);
    const l = ctx.body.fix;
    const t = LANGS.includes(l) ? get('SELECT * FROM translations WHERE article_id=? AND lang=?', id, l) : null;
    if (!t) return back(ctx, `/articles/${id}`, 'Til topilmadi.');
    try {
      const summary = t.summary ? await fixGrammar(t.summary, l) : '';
      const body = t.body && t.body !== t.summary ? await fixGrammar(t.body, l) : summary;
      const title = await fixGrammar(t.title, l);
      upsertTranslation(id, l, { title, summary, body }, 'edited');
      log('ai', 'info', `Grammar fix ${id}/${l}`);
      back(ctx, `/articles/${id}`, 'Imlo tuzatildi. Natijani tekshiring.');
    } catch (e) {
      log('ai', 'error', `Grammar fix ${id}/${l}: ${e.message}`);
      back(ctx, `/articles/${id}`, `Gemini xatosi: ${e.message}`);
    }
  });

  a('POST', '/articles/:id/delete', (ctx) => {
    deleteArticle(asInt(ctx.params.id));
    back(ctx, '/articles', 'Maqola oʻchirildi.');
  });

  /* ---------- Sources ---------- */
  a('GET', '/sources', (ctx) => {
    const rows = all('SELECT * FROM sources ORDER BY id');
    const yn = (b) => (b ? 'ha' : 'yoʻq');
    const form = (s) => `<form class="inline" method="post" action="${P}/sources/${s.id}">${csrf(ctx)}`;
    page(ctx, '/sources', 'Manbalar', `
      <p class="small">Hech bir manba "ishlaydi" deb faraz qilinmaydi: holat faqat haqiqiy yuklash natijasidan olinadi. Reuters va AP ochiq RSS bermaydi, shuning uchun ular roʻyxatda yoʻq.</p>
      <div class="tblwrap"><table class="tbl"><thead><tr><th>Manba</th><th>Til</th><th>Holat</th><th>Oxirgi yuklash</th><th>Avto-nashr</th><th>Rasmlar</th><th></th></tr></thead><tbody>
      ${rows.map((s) => `<tr><td><strong>${esc(s.name)}</strong><br><span class="mono">${esc(s.feed_url)}</span></td><td>${esc(s.lang)}</td>
        <td><span class="st ${s.last_status}">${esc({ never: 'tekshirilmagan', ok: 'ishlayapti', error: 'xato' }[s.last_status] || s.last_status)}</span>${s.enabled ? '' : ' <span class="st">oʻchirilgan</span>'}${s.last_error ? `<br><span class="errtxt">${esc(s.last_error)}</span>` : ''}${s.last_status === 'ok' ? `<br><span class="small">+${s.last_count} yangi</span>` : ''}</td>
        <td>${s.last_fetched_at ? esc(fmtDate(s.last_fetched_at, 'uz')) : '—'}</td><td>${yn(s.auto_publish)}</td><td>${yn(s.show_images)}</td>
        <td><div class="rowact">
          ${form(s)}<button class="btn sm" name="op" value="fetch">Hozir yuklash</button></form>
          ${form(s)}<button class="btn sm ghost" name="op" value="toggle">${s.enabled ? 'Oʻchirish' : 'Yoqish'}</button></form>
          ${form(s)}<button class="btn sm ghost" name="op" value="auto">Avto-nashr: ${s.auto_publish ? 'oʻchirish' : 'yoqish'}</button></form>
          ${form(s)}<button class="btn sm ghost" name="op" value="images">Rasmlar: ${s.show_images ? 'oʻchirish' : 'yoqish'}</button></form>
          ${form(s)}<button class="btn sm danger" name="op" value="delete">Oʻchirish</button></form></div></td></tr>`).join('')}
      </tbody></table></div>
      <h2>Yangi manba qoʻshish</h2>
      <form method="post" action="${P}/sources" class="two">${csrf(ctx)}
        <label>Nomi<input name="name" required maxlength="80"></label>
        <label>RSS/Atom manzili (https://…)<input name="feed_url" required maxlength="500" type="url"></label>
        <label>Til<select name="lang"><option value="uz">Oʻzbekcha</option><option value="ru">Русский</option><option value="en">English</option></select></label>
        <label>Odatiy boʻlim ${catSel('default_category', '')}</label><label>Odatiy hudud ${regSel('default_region', '')}</label>
        <label class="chk"><input type="checkbox" name="auto_publish" value="1"> Avto-nashr (asl sarlavha + manba qisqacha matni, AI siz)</label>
        <label class="chk"><input type="checkbox" name="show_images" value="1"> Manba rasmlarini koʻrsatish (faqat ruxsat boʻlsa)</label>
        <button class="btn" type="submit">Qoʻshish</button></form>`);
  });

  a('POST', '/sources', (ctx) => {
    const url = safeHttpUrl(String(ctx.body.feed_url || '').trim());
    const name = String(ctx.body.name || '').trim().slice(0, 80);
    if (!url || !name) return back(ctx, '/sources', 'Nom va toʻgʻri http(s) manzil kerak.');
    if (get('SELECT 1 AS x FROM sources WHERE feed_url=?', url)) return back(ctx, '/sources', 'Bu manba allaqachon bor.');
    const lang = LANGS.includes(ctx.body.lang) ? ctx.body.lang : 'en';
    run('INSERT INTO sources(name,feed_url,site_url,lang,default_category,default_region,auto_publish,show_images) VALUES(?,?,?,?,?,?,?,?)',
      name, url, new URL(url).origin, lang, ctx.body.default_category || null, ctx.body.default_region || null, ctx.body.auto_publish ? 1 : 0, ctx.body.show_images ? 1 : 0);
    log('system', 'info', `Source added: ${name}`);
    back(ctx, '/sources', 'Manba qoʻshildi. "Hozir yuklash" tugmasi bilan tekshiring.');
  });

  a('POST', '/sources/:id', async (ctx) => {
    const id = asInt(ctx.params.id);
    const s = get('SELECT * FROM sources WHERE id=?', id);
    if (!s) return back(ctx, '/sources', 'Manba topilmadi.');
    const op = ctx.body.op;
    if (op === 'fetch') {
      const r = await fetchSource(s);
      return back(ctx, '/sources', r.ok ? `${s.name}: +${r.added} yangi, ${r.duplicates} dublikat.` : `${s.name}: xato — ${r.error}`);
    }
    if (op === 'toggle') run('UPDATE sources SET enabled=1-enabled WHERE id=?', id);
    else if (op === 'auto') run('UPDATE sources SET auto_publish=1-auto_publish WHERE id=?', id);
    else if (op === 'images') run('UPDATE sources SET show_images=1-show_images WHERE id=?', id);
    else if (op === 'delete') run('DELETE FROM sources WHERE id=?', id);
    back(ctx, '/sources', 'Bajarildi.');
  });

  /* ---------- Categories & regions ---------- */
  a('GET', '/taxonomy', (ctx) => {
    const row = (kind, x) => `<tr><td>${esc(x.slug)}</td>
      <td><form class="rowact" method="post" action="${P}/taxonomy/${kind}/${x.id}">${csrf(ctx)}
        <input name="name_uz" value="${esc(x.name_uz)}" aria-label="uz" required maxlength="60"><input name="name_ru" value="${esc(x.name_ru)}" aria-label="ru" required maxlength="60"><input name="name_en" value="${esc(x.name_en)}" aria-label="en" required maxlength="60">
        <label class="chk"><input type="checkbox" name="enabled" value="1"${x.enabled ? ' checked' : ''}> faol</label><button class="btn sm" type="submit">Saqlash</button></form></td></tr>`;
    const add = (kind) => `<form class="rowact" method="post" action="${P}/taxonomy/${kind}">${csrf(ctx)}<input name="slug" placeholder="slug (lotin, kichik harf)" required maxlength="40" pattern="[a-z0-9\\-]+"><input name="name_uz" placeholder="Oʻzbekcha" required><input name="name_ru" placeholder="Русский" required><input name="name_en" placeholder="English" required><button class="btn sm" type="submit">Qoʻshish</button></form>`;
    page(ctx, '/taxonomy', 'Boʻlim va hududlar', `
      <h2>Boʻlimlar</h2><div class="tblwrap"><table class="tbl"><tbody>${all('SELECT * FROM categories ORDER BY sort').map((c) => row('categories', c)).join('')}</tbody></table></div>${add('categories')}
      <h2>Hududlar</h2><div class="tblwrap"><table class="tbl"><tbody>${all('SELECT * FROM regions ORDER BY sort').map((c) => row('regions', c)).join('')}</tbody></table></div>${add('regions')}
      <p class="small">Yangi hudud "xalqaro" turida qoʻshiladi. Oʻchirish oʻrniga "faol" belgisini olib tashlang, shunda maqolalar yoʻqolmaydi.</p>`);
  });
  for (const kind of ['categories', 'regions']) {
    a('POST', `/taxonomy/${kind}`, (ctx) => {
      const slug = String(ctx.body.slug || '').trim().toLowerCase();
      if (!/^[a-z0-9-]{2,40}$/.test(slug)) return back(ctx, '/taxonomy', 'Slug noto‘g‘ri.');
      const n = [ctx.body.name_uz, ctx.body.name_ru, ctx.body.name_en].map((x) => String(x || '').trim().slice(0, 60));
      if (n.some((x) => !x)) return back(ctx, '/taxonomy', 'Uch tildagi nom ham kerak.');
      const sort = get(`SELECT COALESCE(MAX(sort),0)+1 n FROM ${kind}`).n;
      try {
        if (kind === 'categories') run('INSERT INTO categories(slug,name_uz,name_ru,name_en,sort) VALUES(?,?,?,?,?)', slug, ...n, sort);
        else run("INSERT INTO regions(slug,kind,name_uz,name_ru,name_en,sort) VALUES(?,'world',?,?,?,?)", slug, ...n, sort);
      } catch {
        return back(ctx, '/taxonomy', 'Bu slug allaqachon bor.');
      }
      back(ctx, '/taxonomy', 'Qoʻshildi.');
    });
    a('POST', `/taxonomy/${kind}/:id`, (ctx) => {
      const n = [ctx.body.name_uz, ctx.body.name_ru, ctx.body.name_en].map((x) => String(x || '').trim().slice(0, 60));
      if (n.some((x) => !x)) return back(ctx, '/taxonomy', 'Uch tildagi nom ham kerak.');
      run(`UPDATE ${kind} SET name_uz=?, name_ru=?, name_en=?, enabled=? WHERE id=?`, ...n, ctx.body.enabled ? 1 : 0, asInt(ctx.params.id));
      back(ctx, '/taxonomy', 'Saqlandi.');
    });
  }

  /* ---------- Logs ---------- */
  a('GET', '/logs', (ctx) => {
    const kinds = ['ingest', 'ai', 'system'];
    const kind = kinds.includes(ctx.query.kind) ? ctx.query.kind : '';
    const rows = all(`SELECT * FROM logs ${kind ? 'WHERE kind=?' : ''} ORDER BY id DESC LIMIT 200`, ...(kind ? [kind] : []));
    page(ctx, '/logs', 'Jurnal', `<nav class="adm-nav"><a href="${P}/logs"${!kind ? ' aria-current="page"' : ''}>Hammasi</a>${kinds.map((k) => `<a href="${P}/logs?kind=${k}"${kind === k ? ' aria-current="page"' : ''}>${k}</a>`).join('')}</nav>
      <div class="tblwrap"><table class="tbl"><tbody>${rows.map((l) => `<tr><td class="mono">${esc(fmtDate(l.created_at, 'uz'))}</td><td>${esc(l.kind)}</td><td><span class="st ${l.level === 'error' ? 'error' : ''}">${esc(l.level)}</span></td><td>${esc(l.message)}</td></tr>`).join('') || '<tr><td>Jurnal boʻsh.</td></tr>'}</tbody></table></div>`);
  });

  return list;
}
