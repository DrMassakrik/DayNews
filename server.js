import http from 'node:http';
import { migrate, log } from './lib/db.js';
import { makeCtx, serveStatic } from './lib/http.js';
import { routes, notFound } from './lib/routes.js';
import { adminRoutes } from './lib/admin.js';
import { errorPage } from './lib/views.js';
import { startIngestLoop } from './lib/ingest.js';
import { bootstrapAdmin } from './lib/auth.js';
import { runScheduler } from './lib/articles.js';

migrate();
bootstrapAdmin();
const all = [...adminRoutes(), ...routes];

export async function handle(req, res) {
  let ctx;
  try {
    ctx = await makeCtx(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'POST') return ctx.send(405, 'Method not allowed', { Allow: 'GET, HEAD, POST' });
    if ((req.method === 'GET' || req.method === 'HEAD') && serveStatic(ctx)) return;
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    for (const r of all) {
      if (r.method !== method) continue;
      const m = r.re.exec(ctx.path);
      if (!m) continue;
      ctx.params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      return await r.handler(ctx);
    }
    return notFound(ctx);
  } catch (e) {
    const status = e.status && e.status < 500 ? e.status : 500;
    if (status === 500) log('system', 'error', `${req.method} ${req.url}: ${e.stack || e.message}`);
    if (res.headersSent) return res.end();
    try {
      if (ctx) return ctx.html(errorPage(ctx, status === 404 ? 404 : 500), status);
    } catch { /* fall through */ }
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(status === 500 ? 'Server error' : e.message);
  }
}

export function createServer() {
  return http.createServer(handle);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 3000);
  const server = createServer();
  server.listen(port, () => console.log(`DayNews listening on :${port}`));
  startIngestLoop();
  setInterval(() => { try { runScheduler(); } catch (e) { log('system', 'error', e.message); } }, 60_000).unref();
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));
}
