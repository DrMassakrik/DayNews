import { all, get, run, tx, log } from './db.js';
import { fold, nowIso, readingMinutes, slugify } from './util.js';

const COLS = (lang) => ({
  sql: `SELECT a.id, a.slug, a.source_name, a.image_url, a.image_ok, a.published_at, a.breaking, a.featured, a.views, a.reading_min,
        a.lang AS orig_lang, a.status, c.slug AS cat, r.slug AS region,
        COALESCE(t.title, o.title) AS title, COALESCE(t.summary, o.summary) AS summary,
        CASE WHEN t.title IS NULL THEN 1 ELSE 0 END AS fallback, COALESCE(t.kind, o.kind) AS kind
      FROM articles a
      LEFT JOIN translations t ON t.article_id=a.id AND t.lang=?
      LEFT JOIN translations o ON o.article_id=a.id AND o.lang=a.lang
      LEFT JOIN categories c ON c.id=a.category_id
      LEFT JOIN regions r ON r.id=a.region_id`,
  params: [lang],
});

/** List published articles. `where` is a trusted SQL fragment; user values go in `params`. */
export function listPublished(lang, { where = '', params = [], order = 'a.published_at DESC', orderParams = [], limit = 20, offset = 0 } = {}) {
  const base = COLS(lang);
  const sql = `${base.sql} WHERE a.status='published' ${where ? `AND ${where}` : ''} ORDER BY ${order} LIMIT ? OFFSET ?`;
  return all(sql, ...base.params, ...params, ...orderParams, limit, offset);
}
export function countPublished(where = '', params = []) {
  return get(`SELECT COUNT(*) AS n FROM articles a WHERE a.status='published' ${where ? `AND ${where}` : ''}`, ...params).n;
}

export function getPublishedBySlug(lang, slug) {
  const base = COLS(lang);
  const row = get(`${base.sql} WHERE a.slug=? AND a.status='published'`, ...base.params, slug);
  if (!row) return null;
  const tr = get(
    'SELECT body FROM translations WHERE article_id=? AND lang=?',
    row.id,
    row.fallback ? row.orig_lang : lang,
  );
  return { ...row, body: tr?.body || '' };
}

export function getAdminArticle(id) {
  const a = get(
    `SELECT a.*, c.slug AS cat, r.slug AS region FROM articles a
     LEFT JOIN categories c ON c.id=a.category_id LEFT JOIN regions r ON r.id=a.region_id WHERE a.id=?`,
    id,
  );
  if (!a) return null;
  const tr = {};
  for (const t of all('SELECT * FROM translations WHERE article_id=?', id)) tr[t.lang] = t;
  return { ...a, tr };
}

export const categoryIdBySlug = (slug) => (slug ? get('SELECT id FROM categories WHERE slug=?', slug)?.id ?? null : null);
export const regionIdBySlug = (slug) => (slug ? get('SELECT id FROM regions WHERE slug=?', slug)?.id ?? null : null);

export function setStatus(id, status) {
  run('UPDATE articles SET status=?, updated_at=? WHERE id=?', status, nowIso(), id);
}

export function publishArticle(id) {
  const a = get('SELECT id, status FROM articles WHERE id=?', id);
  if (!a) return false;
  const wasPublished = a.status === 'published';
  tx(() => {
    run("UPDATE articles SET status='published', scheduled_at=NULL, updated_at=? WHERE id=?", nowIso(), id);
  });
  if (!wasPublished) notifyForArticle(id);
  return true;
}

export function unpublishArticle(id) {
  setStatus(id, 'unpublished');
}

export function deleteArticle(id) {
  run('DELETE FROM articles WHERE id=?', id);
}

export function upsertTranslation(articleId, lang, { title, summary = '', body = '' }, kind) {
  run(
    `INSERT INTO translations(article_id,lang,title,summary,body,title_lc,sum_lc,kind,updated_at) VALUES(?,?,?,?,?,?,?,?,?)
     ON CONFLICT(article_id,lang) DO UPDATE SET title=excluded.title, summary=excluded.summary, body=excluded.body,
       title_lc=excluded.title_lc, sum_lc=excluded.sum_lc, kind=excluded.kind, updated_at=excluded.updated_at`,
    articleId, lang, title, summary, body, fold(title), fold(`${summary} ${body}`), kind, nowIso(),
  );
  const a = get('SELECT lang FROM articles WHERE id=?', articleId);
  const text = `${summary} ${body}`;
  if (a) run('UPDATE articles SET reading_min=?, updated_at=? WHERE id=?', readingMinutes(text), nowIso(), articleId);
}

export function finalizeSlug(id, title) {
  run('UPDATE articles SET slug=? WHERE id=?', `${slugify(title, 60)}-${id}`, id);
}

/** In-site notifications for users who opted in. Nothing is pushed anywhere unless the user chose it. */
export function notifyForArticle(articleId) {
  const a = get(
    `SELECT a.id, a.breaking, c.slug AS cat, r.slug AS region FROM articles a
     LEFT JOIN categories c ON c.id=a.category_id LEFT JOIN regions r ON r.id=a.region_id WHERE a.id=?`,
    articleId,
  );
  if (!a) return 0;
  let n = 0;
  for (const u of all('SELECT id, notify_breaking, notify_cats, notify_regions FROM users WHERE notify_breaking=1 OR notify_cats<>\'\' OR notify_regions<>\'\'')) {
    const cats = u.notify_cats.split(',').filter(Boolean);
    const regs = u.notify_regions.split(',').filter(Boolean);
    let kind = null;
    if (a.breaking && u.notify_breaking) kind = 'breaking';
    else if (a.cat && cats.includes(a.cat)) kind = 'category';
    else if (a.region && regs.includes(a.region)) kind = 'region';
    if (kind) {
      run('INSERT OR IGNORE INTO notifications(user_id,article_id,kind,created_at) VALUES(?,?,?,?)', u.id, articleId, kind, nowIso());
      n++;
    }
  }
  return n;
}

export function runScheduler() {
  const due = all("SELECT id FROM articles WHERE status='approved' AND scheduled_at IS NOT NULL AND scheduled_at<=?", nowIso());
  for (const { id } of due) {
    publishArticle(id);
    log('system', 'info', `Scheduled article ${id} published`);
  }
  return due.length;
}

export function recordView(articleId, userId) {
  const day = nowIso().slice(0, 10);
  run('UPDATE articles SET views=views+1 WHERE id=?', articleId);
  run('INSERT INTO views_daily(day,article_id,n) VALUES(?,?,1) ON CONFLICT(day,article_id) DO UPDATE SET n=n+1', day, articleId);
  if (userId) run('INSERT INTO history(user_id,article_id,viewed_at) VALUES(?,?,?) ON CONFLICT(user_id,article_id) DO UPDATE SET viewed_at=excluded.viewed_at', userId, articleId, nowIso());
}

export function popular(lang, limit = 5) {
  const since = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  const ids = all(
    `SELECT v.article_id AS id, SUM(v.n) AS n FROM views_daily v JOIN articles a ON a.id=v.article_id
     WHERE v.day>=? AND a.status='published' GROUP BY v.article_id ORDER BY n DESC LIMIT ?`,
    since, limit,
  ).map((r) => r.id);
  if (!ids.length) return [];
  const rows = listPublished(lang, { where: `a.id IN (${ids.map(() => '?').join(',')})`, params: ids, limit });
  return ids.map((id) => rows.find((r) => r.id === id)).filter(Boolean);
}

export function recommended(lang, user, limit = 4, excludeIds = []) {
  let catIds = [];
  if (user) {
    catIds = all(
      `SELECT a.category_id AS id, COUNT(*) n FROM (
         SELECT article_id FROM history WHERE user_id=? UNION SELECT article_id FROM saved WHERE user_id=?) x
       JOIN articles a ON a.id=x.article_id WHERE a.category_id IS NOT NULL GROUP BY a.category_id ORDER BY n DESC LIMIT 3`,
      user.id, user.id,
    ).map((r) => r.id);
  }
  const ex = excludeIds.length ? ` AND a.id NOT IN (${excludeIds.map(() => '?').join(',')})` : '';
  if (catIds.length) {
    const seen = all('SELECT article_id FROM history WHERE user_id=?', user.id).map((r) => r.article_id);
    const skip = [...excludeIds, ...seen];
    const sk = skip.length ? ` AND a.id NOT IN (${skip.map(() => '?').join(',')})` : '';
    const rows = listPublished(lang, { where: `a.category_id IN (${catIds.map(() => '?').join(',')})${sk}`, params: [...catIds, ...skip], limit });
    if (rows.length) return rows;
  }
  return listPublished(lang, { where: `1=1${ex}`, params: excludeIds, order: 'a.views DESC, a.published_at DESC', limit });
}
