import { all, get, run, log } from './db.js';
import { LANGS } from './i18n.js';
import { stripHtml, truncate, nowIso } from './util.js';
import { upsertTranslation, categoryIdBySlug } from './articles.js';

export const geminiConfigured = () => !!process.env.GEMINI_API_KEY;

export class GeminiError extends Error {
  constructor(message, kind) {
    super(message);
    this.kind = kind; // 'config' | 'limit' | 'auth' | 'network' | 'bad_output' | 'api'
  }
}

/** Server-side call. The API key lives only in the environment and is sent in a header, never to browsers. */
export async function callGemini(prompt) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new GeminiError('GEMINI_API_KEY is not set on the server', 'config');
  const base = (process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  let r;
  try {
    r = await fetch(`${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
      }),
      signal: AbortSignal.timeout(90_000),
    });
  } catch (e) {
    throw new GeminiError(`Network error: ${e.name === 'TimeoutError' ? 'timed out' : e.message}`, 'network');
  }
  if (!r.ok) {
    const txt = (await r.text().catch(() => '')).slice(0, 300).replace(key, '***');
    if (r.status === 429) throw new GeminiError('Gemini rate/quota limit reached — retry later', 'limit');
    if (r.status === 400 || r.status === 401 || r.status === 403) throw new GeminiError(`Gemini rejected the request (HTTP ${r.status}): check the API key and model name. ${txt}`, 'auth');
    throw new GeminiError(`Gemini HTTP ${r.status}: ${txt}`, 'api');
  }
  const data = await r.json().catch(() => null);
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  if (!text) throw new GeminiError('Gemini returned an empty answer (possibly blocked by safety filters)', 'bad_output');
  try {
    return JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ''));
  } catch {
    throw new GeminiError('Gemini answer was not valid JSON', 'bad_output');
  }
}

const LANG_FULL = { uz: 'Uzbek (Latin script, using oʻ and gʻ)', ru: 'Russian', en: 'English' };

export function buildPrompt(article, original, catSlugs) {
  return `You are a careful news editor. Work ONLY from the source text below.

STRICT RULES
- Never invent facts, quotes, numbers, dates, names or events. Use only what the source text says.
- Keep the meaning of the source. If the source is thin or unclear, say less rather than guess.
- If something is uncertain or ambiguous in the source, mark it with "(unconfirmed)" in the target language instead of asserting it.
- Do not add opinions. Neutral, professional journalistic tone. Correct grammar and spelling.
- Do not copy long passages; write concise original wording.

SOURCE
Publisher: ${article.source_name}
Original language: ${LANG_FULL[article.lang] || article.lang}
Original headline: ${original.title}
Source text: ${original.summary || '(none provided)'}

TASK
Return ONE JSON object with exactly these keys:
{
  "translations": {
    "uz": {"title": "...", "summary": "1-2 sentences", "body": "2-4 short sentences, only facts from the source"},
    "ru": {"title": "...", "summary": "...", "body": "..."},
    "en": {"title": "...", "summary": "...", "body": "..."}
  },
  "category": one of ${JSON.stringify(catSlugs)} or null if unsure,
  "alt_titles": ["2-3 alternative headlines in English"],
  "facts": ["3-5 key facts that appear in the source text"],
  "uncertain": true or false
}
Write each language natively (Uzbek must be Latin script). Titles under 120 characters.`;
}

const clean = (s, n) => truncate(stripHtml(String(s ?? '')).replace(/\s+/g, ' ').trim(), n);

export function validateOutput(out, catSlugs) {
  if (!out || typeof out !== 'object' || !out.translations) throw new GeminiError('Gemini answer has an unexpected shape', 'bad_output');
  const tr = {};
  for (const l of LANGS) {
    const t = out.translations[l];
    if (t && typeof t.title === 'string' && t.title.trim()) {
      tr[l] = { title: clean(t.title, 200), summary: clean(t.summary, 500), body: clean(t.body, 1500) };
    }
  }
  if (!Object.keys(tr).length) throw new GeminiError('Gemini answer contained no usable translations', 'bad_output');
  return {
    translations: tr,
    category: catSlugs.includes(out.category) ? out.category : null,
    alt_titles: Array.isArray(out.alt_titles) ? out.alt_titles.slice(0, 3).map((s) => clean(s, 160)) : [],
    facts: Array.isArray(out.facts) ? out.facts.slice(0, 6).map((s) => clean(s, 240)) : [],
    uncertain: !!out.uncertain,
  };
}

/**
 * Summarise + translate + categorise one article. The original row is never overwritten:
 * AI text goes to translations with kind='ai' and stays unpublished until an editor approves.
 */
export async function processArticle(articleId, caller = callGemini) {
  const article = get('SELECT * FROM articles WHERE id=?', articleId);
  if (!article) throw new Error('Article not found');
  const original = get('SELECT * FROM translations WHERE article_id=? AND lang=?', articleId, article.lang);
  if (!original) throw new Error('Original text is missing');
  const catSlugs = all('SELECT slug FROM categories WHERE enabled=1').map((r) => r.slug);
  try {
    const out = validateOutput(await caller(buildPrompt(article, original, catSlugs)), catSlugs);
    for (const [lang, t] of Object.entries(out.translations)) {
      if (lang === article.lang) continue; // keep the publisher's own wording in its own language
      const existing = get('SELECT kind FROM translations WHERE article_id=? AND lang=?', articleId, lang);
      if (existing?.kind === 'edited') continue; // never clobber an editor's manual work
      upsertTranslation(articleId, lang, t, 'ai');
    }
    run(
      "UPDATE articles SET ai_status='done', ai_error=NULL, ai_at=?, ai_json=?, category_id=COALESCE(category_id, ?) WHERE id=?",
      nowIso(),
      JSON.stringify({ alt_titles: out.alt_titles, facts: out.facts, uncertain: out.uncertain, suggested_category: out.category }),
      categoryIdBySlug(out.category),
      articleId,
    );
    log('ai', 'info', `Article ${articleId} processed`);
    return { ok: true, out };
  } catch (e) {
    const msg = e instanceof GeminiError ? e.message : `Unexpected: ${e.message}`;
    run("UPDATE articles SET ai_status='error', ai_error=?, ai_at=? WHERE id=?", msg.slice(0, 500), nowIso(), articleId);
    log('ai', 'error', `Article ${articleId}: ${msg}`);
    return { ok: false, error: msg, kind: e.kind };
  }
}

/** Grammar/spelling fix for one text field. Returns the corrected text without changing meaning. */
export async function fixGrammar(text, lang, caller = callGemini) {
  const out = await caller(
    `Correct only spelling, grammar and punctuation of this ${LANG_FULL[lang] || lang} text. Do not add, remove or change any facts, names, numbers or quotes. Return JSON: {"text": "..."}\n\nTEXT:\n${text}`,
  );
  if (!out || typeof out.text !== 'string' || !out.text.trim()) throw new GeminiError('Gemini returned no corrected text', 'bad_output');
  return clean(out.text, 3000);
}
