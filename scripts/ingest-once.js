import { migrate, all } from '../lib/db.js';
import { fetchAllSources } from '../lib/ingest.js';
migrate();
const res = await fetchAllSources();
for (const r of res.results || []) console.log(r.ok ? 'OK   ' : 'FAIL ', r.name, r.ok ? `+${r.added} (${r.duplicates} dup)` : r.error);
console.log(all("SELECT status, COUNT(*) n FROM articles GROUP BY status"));
