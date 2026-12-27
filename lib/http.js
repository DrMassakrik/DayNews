import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { userFromToken, csrfFor } from './auth.js';
import { DEFAULT_LANG, isLang, makeT } from './i18n.js';
import { parseForm } from './util.js';

const PUBLIC_DIR = path.resolve('public');
const MIME = {
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
};

export function parseCookies(h) {
  const out = {};
  for (const part of String(h || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) {
      try {
        out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        /* ignore malformed cookie */
      }
    }
  }
  return out;
}

export const baseUrl = () => (process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, '');

const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' https: data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
};

export async function readBody(req, limit = 1_000_000) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('Payload too large'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function makeCtx(req, res) {
  const url = new URL(req.url, 'http://x');
  const cookies = parseCookies(req.headers.cookie);
  const trust = process.env.TRUST_PROXY === '1';
  const ip = (trust && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '?';
  const qLang = url.searchParams.get('lang');
  let lang = isLang(qLang) ? qLang : isLang(cookies.lang) ? cookies.lang : DEFAULT_LANG;
  const sid = cookies.sid || null;
  const user = userFromToken(sid);
  const ctx = {
    req, res, url, method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), cookies, ip,
    lang, setLangCookie: isLang(qLang) && qLang !== cookies.lang, sid, user,
    csrf: csrfFor(sid), t: makeT(lang), params: {}, body: {}, outCookies: [],
  };
  ctx.cookie = (name, value, { maxAge, httpOnly = true } = {}) => {
    const secure = process.env.COOKIE_SECURE === '1' ? '; Secure' : '';
    ctx.outCookies.push(`${name}=${encodeURIComponent(value)}; Path=/; SameSite=Lax${httpOnly ? '; HttpOnly' : ''}${secure}${maxAge != null ? `; Max-Age=${maxAge}` : ''}`);
  };
  if (ctx.setLangCookie) ctx.cookie('lang', lang, { maxAge: 31536000, httpOnly: false });
  ctx.send = (status, body, headers = {}) => send(ctx, status, body, headers);
  ctx.html = (body, status = 200) => ctx.send(status, body, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  ctx.json = (obj, status = 200) => ctx.send(status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  ctx.redirect = (loc, status = 303) => ctx.send(status, '', { Location: loc });

  if (req.method === 'POST') {
    // Origin check on every state-changing request (defence in depth next to SameSite cookies).
    const origin = req.headers.origin;
    if (origin) {
      let ok = false;
      try {
        ok = new URL(origin).host === req.headers.host;
      } catch {
        ok = false;
      }
      if (!ok) throw Object.assign(new Error('Bad origin'), { status: 403 });
    }
    const raw = await readBody(req);
    const ct = String(req.headers['content-type'] || '');
    if (ct.includes('application/json')) {
      try {
        ctx.body = JSON.parse(raw || '{}');
      } catch {
        throw Object.assign(new Error('Bad JSON'), { status: 400 });
      }
    } else ctx.body = parseForm(raw);
  }
  return ctx;
}

function send(ctx, status, body, headers) {
  const { req, res } = ctx;
  const h = { ...SEC_HEADERS, ...headers };
  if (ctx.outCookies.length) h['Set-Cookie'] = ctx.outCookies;
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  const type = String(h['Content-Type'] || '');
  if (buf.length > 1024 && /text|json|xml|svg|javascript/.test(type) && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    buf = zlib.gzipSync(buf);
    h['Content-Encoding'] = 'gzip';
    h.Vary = 'Accept-Encoding';
  }
  h['Content-Length'] = buf.length;
  res.writeHead(status, h);
  res.end(req.method === 'HEAD' ? undefined : buf);
}

export function requireCsrf(ctx) {
  const tok = ctx.body?._csrf || ctx.req.headers['x-csrf-token'];
  if (!ctx.user || !tok || tok !== ctx.csrf) throw Object.assign(new Error('Bad CSRF token'), { status: 403 });
}

export function serveStatic(ctx) {
  const rel = decodeURIComponent(ctx.path).replace(/^\/+/, '');
  const file = path.resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return false;
  const ext = path.extname(file).toLowerCase();
  if (!MIME[ext]) return false;
  const stat = fs.statSync(file);
  const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
  if (ctx.req.headers['if-none-match'] === etag) {
    ctx.send(304, '', { ETag: etag });
    return true;
  }
  ctx.send(200, fs.readFileSync(file), { 'Content-Type': MIME[ext], 'Cache-Control': 'public, max-age=86400', ETag: etag });
  return true;
}
