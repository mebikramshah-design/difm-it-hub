// Knowledge base: articles, visibility rules and ranked full-text search.
import { all, get, run } from './db.js';
import { has } from './perms.js';

export const MARK_START = '\u0002';
export const MARK_END = '\u0003';

/** What this user may read: drafts need kb.manage; internal articles need IT (view all tickets) or kb.manage. */
export function visibility(user) {
  const writer = has(user, 'kb.manage');
  const it = writer || has(user, 'tickets.view_all');
  return { writer, audiences: it ? ['public', 'internal'] : ['public'], drafts: writer };
}
export function canRead(user, a) {
  const v = visibility(user);
  return !!a && v.audiences.includes(a.audience) && (a.status === 'published' || v.drafts);
}

/** Turn free text into a forgiving FTS query: each word as a prefix, any word may match (ranked by relevance). */
export function ftsQuery(q) {
  const words = String(q || '').toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [];
  const stop = new Set(['the', 'and', 'for', 'not', 'with', 'my', 'is', 'it', 'to', 'on', 'in', 'of', 'a', 'an', 'cant', 'can', 'how', 'do', 'i', 'me', 'does', 'doesnt', 'wont', 'working', 'work', 'problem', 'issue', 'help']);
  const useful = [...new Set(words.filter((w) => !stop.has(w)))].slice(0, 8);
  return useful.length ? useful.map((w) => `"${w.replace(/"/g, '')}"*`).join(' OR ') : null;
}

export function listArticles(user, { q, category, status, limit = 50, publicOnly = false } = {}) {
  const v = visibility(user);
  const audiences = publicOnly ? ['public'] : v.audiences;
  const w = [`a.audience IN (${audiences.map(() => '?').join(',')})`];
  const p = [...audiences];
  if (!v.drafts || publicOnly) w.push("a.status = 'published'");
  else if (status) { w.push('a.status = ?'); p.push(status); }
  if (category) { w.push('a.category_id = ?'); p.push(Number(category)); }
  const fts = q ? ftsQuery(q) : null;
  if (q && !fts) return [];
  const base = `SELECT a.id, a.title, a.audience, a.status, a.views, a.helpful_yes, a.helpful_no, a.updated_at, a.category_id, c.name AS category_name`;
  if (fts) {
    return all(`${base}, snippet(kb_fts, 1, '${MARK_START}', '${MARK_END}', '…', 14) AS snippet, bm25(kb_fts, 8.0, 1.0, 4.0) AS score
      FROM kb_fts JOIN kb_articles a ON a.id = kb_fts.rowid LEFT JOIN categories c ON c.id = a.category_id
      WHERE kb_fts MATCH ? AND ${w.join(' AND ')} ORDER BY score LIMIT ?`, fts, ...p, limit);
  }
  return all(`${base}, substr(a.body, 1, 180) AS snippet FROM kb_articles a LEFT JOIN categories c ON c.id = a.category_id
    WHERE ${w.join(' AND ')} ORDER BY a.status = 'draft' DESC, a.views DESC, a.title LIMIT ?`, ...p, limit);
}

export const getArticle = (id) => get(`SELECT a.*, c.name AS category_name, u.name AS author_name, e.name AS updated_by_name
  FROM kb_articles a LEFT JOIN categories c ON c.id = a.category_id LEFT JOIN users u ON u.id = a.author_id LEFT JOIN users e ON e.id = a.updated_by WHERE a.id = ?`, id);

export function articleInput(b) {
  const title = String(b.title || '').trim().slice(0, 160);
  if (!title) throw Object.assign(new Error('Give the article a title'), { status: 400 });
  return {
    title, body: String(b.body || '').slice(0, 50000),
    category_id: Number(b.category_id) || null,
    audience: b.audience === 'internal' ? 'internal' : 'public',
    status: b.status === 'published' ? 'published' : 'draft',
    tags: String(b.tags || '').trim().slice(0, 300) || null,
  };
}
export function topArticles(limit = 8) {
  return all(`SELECT id, title, views, helpful_yes, helpful_no, audience FROM kb_articles WHERE status = 'published' ORDER BY views DESC LIMIT ?`, limit);
}
export const addView = (id) => run('UPDATE kb_articles SET views = views + 1 WHERE id = ?', id);
