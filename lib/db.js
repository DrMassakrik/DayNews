import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
export const DB_FILE = process.env.DB_FILE || path.join(DATA_DIR, 'daynews.db');

export const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

const cache = new Map();
const st = (sql) => {
  let s = cache.get(sql);
  if (!s) {
    if (cache.size > 300) cache.clear();
    s = db.prepare(sql);
    cache.set(sql, s);
  }
  return s;
};
const norm = (p) => p.map((v) => (v === undefined ? null : typeof v === 'boolean' ? +v : v));
export const all = (sql, ...p) => st(sql).all(...norm(p));
export const get = (sql, ...p) => st(sql).get(...norm(p));
export const run = (sql, ...p) => st(sql).run(...norm(p));
export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

const TS = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

const MIGRATIONS = [
  // v1 — core schema
  `
  CREATE TABLE users(
    id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, pass_hash TEXT NOT NULL,
    lang TEXT NOT NULL DEFAULT 'uz', notify_breaking INTEGER NOT NULL DEFAULT 0,
    notify_cats TEXT NOT NULL DEFAULT '', notify_regions TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (${TS}));
  CREATE TABLE sessions(
    token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (${TS}));
  CREATE TABLE categories(
    id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name_uz TEXT NOT NULL, name_ru TEXT NOT NULL, name_en TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE regions(
    id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, kind TEXT NOT NULL DEFAULT 'uz',
    name_uz TEXT NOT NULL, name_ru TEXT NOT NULL, name_en TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE sources(
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, feed_url TEXT NOT NULL UNIQUE, site_url TEXT,
    lang TEXT NOT NULL DEFAULT 'en', default_category TEXT, default_region TEXT,
    enabled INTEGER NOT NULL DEFAULT 1, auto_publish INTEGER NOT NULL DEFAULT 0, show_images INTEGER NOT NULL DEFAULT 0,
    last_status TEXT NOT NULL DEFAULT 'never', last_error TEXT, last_fetched_at TEXT, last_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (${TS}));
  CREATE TABLE articles(
    id INTEGER PRIMARY KEY, slug TEXT UNIQUE, source_id INTEGER REFERENCES sources(id) ON DELETE SET NULL,
    source_name TEXT NOT NULL, original_url TEXT NOT NULL UNIQUE, image_url TEXT, image_ok INTEGER NOT NULL DEFAULT 0,
    lang TEXT NOT NULL, category_id INTEGER REFERENCES categories(id), region_id INTEGER REFERENCES regions(id),
    status TEXT NOT NULL DEFAULT 'pending', duplicate_of INTEGER,
    featured INTEGER NOT NULL DEFAULT 0, breaking INTEGER NOT NULL DEFAULT 0, scheduled_at TEXT,
    published_at TEXT NOT NULL, fetched_at TEXT, views INTEGER NOT NULL DEFAULT 0, reading_min INTEGER NOT NULL DEFAULT 1,
    ai_status TEXT NOT NULL DEFAULT 'none', ai_error TEXT, ai_at TEXT, ai_json TEXT,
    created_at TEXT NOT NULL DEFAULT (${TS}), updated_at TEXT NOT NULL DEFAULT (${TS}));
  CREATE INDEX idx_articles_status_pub ON articles(status, published_at DESC);
  CREATE INDEX idx_articles_cat ON articles(category_id, status, published_at DESC);
  CREATE INDEX idx_articles_region ON articles(region_id, status, published_at DESC);
  CREATE INDEX idx_articles_sched ON articles(status, scheduled_at);
  CREATE TABLE translations(
    article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE, lang TEXT NOT NULL,
    title TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
    title_lc TEXT NOT NULL DEFAULT '', sum_lc TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'original', updated_at TEXT NOT NULL DEFAULT (${TS}),
    PRIMARY KEY(article_id, lang));
  CREATE TABLE saved(
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (${TS}), PRIMARY KEY(user_id, article_id));
  CREATE TABLE history(
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
    viewed_at TEXT NOT NULL, PRIMARY KEY(user_id, article_id));
  CREATE TABLE notifications(
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE, kind TEXT NOT NULL,
    is_read INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (${TS}), UNIQUE(user_id, article_id));
  CREATE TABLE views_daily(
    day TEXT NOT NULL, article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
    n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day, article_id));
  CREATE TABLE logs(
    id INTEGER PRIMARY KEY, kind TEXT NOT NULL, level TEXT NOT NULL DEFAULT 'info', message TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (${TS}));
  CREATE INDEX idx_logs_kind ON logs(kind, id DESC);
  `,
];

export const CATEGORIES = [
  ['world', 'Dunyo', 'Мир', 'World'],
  ['uzbekistan', 'Oʻzbekiston', 'Узбекистан', 'Uzbekistan'],
  ['politics', 'Siyosat', 'Политика', 'Politics'],
  ['economy', 'Iqtisodiyot', 'Экономика', 'Economy'],
  ['technology', 'Texnologiya', 'Технологии', 'Technology'],
  ['science', 'Fan', 'Наука', 'Science'],
  ['sport', 'Sport', 'Спорт', 'Sport'],
  ['transport', 'Transport', 'Транспорт', 'Transport'],
  ['culture', 'Madaniyat', 'Культура', 'Culture'],
  ['society', 'Jamiyat', 'Общество', 'Society'],
  ['education', 'Taʼlim', 'Образование', 'Education'],
  ['health', 'Salomatlik', 'Здоровье', 'Health'],
];

export const REGIONS = [
  ['uzbekistan', 'uz', 'Oʻzbekiston', 'Узбекистан', 'Uzbekistan'],
  ['tashkent', 'uz', 'Toshkent', 'Ташкент', 'Tashkent'],
  ['andijan', 'uz', 'Andijon', 'Андижан', 'Andijan'],
  ['fergana', 'uz', 'Fargʻona', 'Фергана', 'Fergana'],
  ['namangan', 'uz', 'Namangan', 'Наманган', 'Namangan'],
  ['samarkand', 'uz', 'Samarqand', 'Самарканд', 'Samarkand'],
  ['bukhara', 'uz', 'Buxoro', 'Бухара', 'Bukhara'],
  ['khorezm', 'uz', 'Xorazm', 'Хорезм', 'Khorezm'],
  ['kashkadarya', 'uz', 'Qashqadaryo', 'Кашкадарья', 'Kashkadarya'],
  ['surkhandarya', 'uz', 'Surxondaryo', 'Сурхандарья', 'Surkhandarya'],
  ['jizzakh', 'uz', 'Jizzax', 'Джизак', 'Jizzakh'],
  ['syrdarya', 'uz', 'Sirdaryo', 'Сырдарья', 'Syrdarya'],
  ['navoi', 'uz', 'Navoiy', 'Навои', 'Navoi'],
  ['europe', 'world', 'Yevropa', 'Европа', 'Europe'],
  ['asia', 'world', 'Osiyo', 'Азия', 'Asia'],
  ['middle-east', 'world', 'Yaqin Sharq', 'Ближний Восток', 'Middle East'],
  ['americas', 'world', 'Amerika', 'Америка', 'Americas'],
  ['africa', 'world', 'Afrika', 'Африка', 'Africa'],
  ['oceania', 'world', 'Okeaniya', 'Океания', 'Oceania'],
];

// Real, publicly documented feed addresses. None is assumed to work until a fetch succeeds:
// the admin panel shows each source's real status ("never fetched" / "ok" / "error").
// Reuters and AP have no free public RSS, so they are intentionally not listed.
export const DEFAULT_SOURCES = [
  ['BBC News — World', 'https://feeds.bbci.co.uk/news/world/rss.xml', 'https://www.bbc.com/news', 'en', 'world', null],
  ['BBC News — Technology', 'https://feeds.bbci.co.uk/news/technology/rss.xml', 'https://www.bbc.com/news/technology', 'en', 'technology', null],
  ['BBC News — Science & Environment', 'https://feeds.bbci.co.uk/news/science_and_environment/rss.xml', 'https://www.bbc.com/news/science_and_environment', 'en', 'science', null],
  ['BBC News — Business', 'https://feeds.bbci.co.uk/news/business/rss.xml', 'https://www.bbc.com/news/business', 'en', 'economy', null],
  ['BBC News — Health', 'https://feeds.bbci.co.uk/news/health/rss.xml', 'https://www.bbc.com/news/health', 'en', 'health', null],
  ['BBC Sport', 'https://feeds.bbci.co.uk/sport/rss.xml', 'https://www.bbc.com/sport', 'en', 'sport', null],
  ['Kun.uz', 'https://kun.uz/news/rss', 'https://kun.uz', 'uz', 'uzbekistan', 'uzbekistan'],
  ['Gazeta.uz', 'https://www.gazeta.uz/uz/rss/', 'https://www.gazeta.uz', 'uz', 'uzbekistan', 'uzbekistan'],
  ['Daryo.uz', 'https://daryo.uz/feed/', 'https://daryo.uz', 'uz', 'uzbekistan', 'uzbekistan'],
];

export function migrate() {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  const done = new Set(all('SELECT version FROM schema_migrations').map((r) => r.version));
  MIGRATIONS.forEach((sql, i) => {
    const v = i + 1;
    if (done.has(v)) return;
    tx(() => {
      db.exec(sql);
      run('INSERT INTO schema_migrations(version, applied_at) VALUES(?, ?)', v, new Date().toISOString());
    });
  });
  CATEGORIES.forEach(([slug, uz, ru, en], i) =>
    run('INSERT OR IGNORE INTO categories(slug,name_uz,name_ru,name_en,sort) VALUES(?,?,?,?,?)', slug, uz, ru, en, i));
  REGIONS.forEach(([slug, kind, uz, ru, en], i) =>
    run('INSERT OR IGNORE INTO regions(slug,kind,name_uz,name_ru,name_en,sort) VALUES(?,?,?,?,?,?)', slug, kind, uz, ru, en, i));
  // Seed sources only on a brand-new database, so deleting one in the admin panel sticks.
  if (!get("SELECT 1 AS x FROM logs WHERE kind='system' AND message='sources seeded'")) {
    for (const [name, url, site, lang, cat, reg] of DEFAULT_SOURCES)
      run('INSERT OR IGNORE INTO sources(name,feed_url,site_url,lang,default_category,default_region) VALUES(?,?,?,?,?,?)', name, url, site, lang, cat, reg);
    run("INSERT INTO logs(kind,level,message) VALUES('system','info','sources seeded')");
  }
}

export function log(kind, level, message) {
  try {
    run('INSERT INTO logs(kind,level,message,created_at) VALUES(?,?,?,?)', kind, level, String(message).slice(0, 2000), new Date().toISOString());
  } catch {
    /* logging must never crash the app */
  }
}
