#!/usr/bin/env node
/**
 * Liffey brain reader: an MCP server that lets your own AI read your commercial brain from your
 * brain's own database. Read only. It connects with a reader login to your brain's own database (schema
 * brain_v1) or to a full copy you loaded into PostgreSQL (schema public).
 *
 *   BRAIN_DATABASE_URL=postgresql://...   the connection string you were given, or your own
 *   BRAIN_SCHEMA=brain_v1                 brain_v1 (your brain's own database) or public (a copy)
 *
 * Add it to any MCP client as a stdio server: `node index.mjs`, after `npm install` in this folder,
 * with the two variables above in its environment.
 */
import pg from "pg";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const URL_ = process.env.BRAIN_DATABASE_URL;
const SCHEMA = process.env.BRAIN_SCHEMA || "brain_v1";
if (!URL_) { console.error("Set BRAIN_DATABASE_URL to your brain's connection string."); process.exit(1); }
if (!/^[a-z_][a-z0-9_]*$/.test(SCHEMA)) { console.error("BRAIN_SCHEMA must be a plain schema name."); process.exit(1); }

// TLS is on whenever the connection string asks for it, with the server's certificate checked.
const conn = new URL(URL_);
const wantsTls = /^(require|verify-ca|verify-full|prefer)$/.test(conn.searchParams.get("sslmode") ?? "");
conn.searchParams.delete("sslmode");
const pool = new pg.Pool({ connectionString: conn.toString(), max: 3, ssl: wantsTls ? { rejectUnauthorized: true } : undefined });
pool.on("error", () => {}); // an idle connection dropped by the server is replaced on the next call
const t = (name) => `"${SCHEMA}"."${name}"`;
// Every call runs in a read-only transaction with a time limit, whatever the login may do.
const q = async (sql, params = []) => {
  const c = await pool.connect();
  try {
    await c.query("BEGIN READ ONLY");
    await c.query("SET LOCAL statement_timeout = '20s'");
    const r = await c.query(sql, params);
    await c.query("COMMIT");
    return r.rows;
  } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
};

/** The five parts of a brain, by the names a customer reads. */
export const PARTS = [
  { name: "Locked positioning", tables: ["tenant_files"] },
  { name: "Knowledge base", tables: ["source_items", "source_chunks"] },
  { name: "Library", tables: ["documents", "media_items"] },
  { name: "Insights", tables: ["insights", "signals"] },
  { name: "Audit log", tables: ["tenant_members", "audit_log"] },
];

const text = (s) => ({ content: [{ type: "text", text: s }] });
const plain = (html) => String(html ?? "")
  .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
  .replace(/<br\s*\/?>|<\/(p|div|h[1-6]|li|tr|section)>/gi, "\n")
  .replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"')
  .replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n\n").trim();
const clip = (s, n) => (s.length > n ? s.slice(0, n) + `\n\n[cut at ${n} characters of ${s.length}]` : s);
const isSection = (p) => /\.(md|markdown|txt)$/i.test(p) && !/\/assets\//.test(p);

const server = new McpServer({ name: "liffey-brain-reader", version: "1.0.0" }, {
  instructions: "This is the company's own commercial brain, read from its own database. Start with about_brain. " +
    "Locked positioning (the sections) is what the company has decided: treat it as the authority. The Knowledge base is " +
    "material the company connected; the Library is what it made; Insights are what it learned. Quote, never invent.",
});

server.registerTool("about_brain", {
  description: "What this brain holds: its five parts with how much is in each, and how its search is set up. Call this first.",
  annotations: { readOnlyHint: true },
}, async () => {
  const lines = [];
  const meta = await q(`SELECT * FROM ${t("meta")}`).catch(() => []);
  for (const p of PARTS) {
    const counts = [];
    for (const tb of p.tables) {
      const [r] = await q(`SELECT count(*)::int AS n FROM ${t(tb)}`).catch(() => [{ n: null }]);
      counts.push(`${tb.replace(/_/g, " ")}: ${r.n ?? "not in this copy"}`);
    }
    lines.push(`- ${p.name}: ${counts.join(", ")}`);
  }
  const m = meta[0];
  return text([
    "Your commercial brain has five parts:", ...lines, "",
    m ? `Search by meaning uses ${m.embedding_model} at ${m.embedding_dimensions} dimensions over passages of about ${m.chunk_words} words; word search uses Postgres ${m.text_search_language} text search.`
      : "Word search uses Postgres english text search; passages carry their embeddings for search by meaning.",
  ].join("\n"));
});

server.registerTool("list_sections", {
  description: "List the sections of Locked positioning (what the company has decided): positioning, sales process, pricing logic and the rest, with when each last changed.",
  annotations: { readOnlyHint: true },
}, async () => {
  const rows = await q(`SELECT path, updated_at FROM ${t("tenant_files")} WHERE encoding IS DISTINCT FROM 'base64' ORDER BY path`);
  const s = rows.filter((r) => isSection(r.path));
  return text(s.length ? s.map((r) => `${r.path}  (changed ${new Date(r.updated_at).toISOString().slice(0, 10)})`).join("\n") : "No sections found.");
});

server.registerTool("read_section", {
  description: "Read one section of Locked positioning, or any text file of the brain, by its path from list_sections.",
  inputSchema: { path: z.string().min(1) },
  annotations: { readOnlyHint: true },
}, async ({ path }) => {
  const [r] = await q(`SELECT content, encoding, updated_at FROM ${t("tenant_files")} WHERE path = $1`, [path]);
  if (!r) return text(`No file at ${path}. Use list_sections for the paths.`);
  if (r.encoding === "base64") return text(`${path} is a binary file (a picture or a download); open it from the full copy's files/ folder.`);
  return text(clip(r.content ?? "", 60000));
});

server.registerTool("search", {
  description: "Search the whole brain by words: sections, the Knowledge base, the Library and Insights. Each result names its part.",
  inputSchema: { query: z.string().min(2), limit: z.number().int().min(1).max(40).optional() },
  annotations: { readOnlyHint: true },
}, async ({ query, limit = 12 }) => {
  const tsq = `websearch_to_tsquery('english', $1)`;
  const rank = (col) => `ts_rank(to_tsvector('english', coalesce(${col}, '')), ${tsq})`;
  const match = (col) => `to_tsvector('english', coalesce(${col}, '')) @@ ${tsq}`;
  const parts = await Promise.all([
    q(`SELECT 'Locked positioning' AS part, path AS ref, left(content, 600) AS body, ${rank("content")} AS r FROM ${t("tenant_files")}
       WHERE encoding IS DISTINCT FROM 'base64' AND ${match("content")} ORDER BY r DESC LIMIT $2`, [query, limit]),
    q(`SELECT 'Knowledge base' AS part, coalesce(i.title, c.item_id) || ' (passage ' || c.id || ')' AS ref, left(c.content, 600) AS body, ${rank("c.content")} AS r
       FROM ${t("source_chunks")} c LEFT JOIN ${t("source_items")} i ON i.id = c.item_id
       WHERE ${match("c.content")} ORDER BY r DESC LIMIT $2`, [query, limit]),
    q(`SELECT 'Library' AS part, title || ' (document ' || id || ')' AS ref, coalesce(summary, '') AS body, ${rank("title || ' ' || coalesce(summary,'') || ' ' || coalesce(html,'')")} AS r
       FROM ${t("documents")} WHERE archived_at IS NULL AND ${match("title || ' ' || coalesce(summary,'') || ' ' || coalesce(html,'')")} ORDER BY r DESC LIMIT $2`, [query, limit]),
    q(`SELECT 'Insights' AS part, title || ' (insight ' || id || ')' AS ref, left(coalesce(detail, ''), 600) AS body, ${rank("title || ' ' || coalesce(detail,'')")} AS r
       FROM ${t("insights")} WHERE ${match("title || ' ' || coalesce(detail,'')")} ORDER BY r DESC LIMIT $2`, [query, limit]),
  ].map((p) => p.catch(() => [])));
  const all = parts.flat().sort((a, b) => b.r - a.r).slice(0, limit);
  if (!all.length) return text(`Nothing in the brain matches "${query}".`);
  return text(all.map((x) => `[${x.part}] ${x.ref}\n${plain(x.body).slice(0, 600)}`).join("\n\n"));
});

server.registerTool("similar_passages", {
  description: "Find Knowledge base passages closest in meaning to one passage (by its id from search), using the embeddings stored with them.",
  inputSchema: { passage_id: z.string().uuid(), limit: z.number().int().min(1).max(20).optional() },
  annotations: { readOnlyHint: true },
}, async ({ passage_id, limit = 8 }) => {
  const rows = await q(`SELECT c.id, coalesce(i.title, c.item_id) AS title, left(c.content, 500) AS body
      FROM ${t("source_chunks")} c LEFT JOIN ${t("source_items")} i ON i.id = c.item_id,
           (SELECT embedding FROM ${t("source_chunks")} WHERE id = $1) s
     WHERE c.id <> $1 AND c.embedding IS NOT NULL AND s.embedding IS NOT NULL
     ORDER BY c.embedding <=> s.embedding LIMIT $2`, [passage_id, limit]).catch((e) => { throw new Error(`search by meaning needs the pgvector extension: ${e.message}`); });
  return text(rows.length ? rows.map((r) => `${r.title} (passage ${r.id})\n${plain(r.body)}`).join("\n\n") : "No passage with that id, or no embeddings in this brain.");
});

server.registerTool("list_documents", {
  description: "List the Library: documents the team built, newest first, with who each was made for.",
  inputSchema: { limit: z.number().int().min(1).max(200).optional() },
  annotations: { readOnlyHint: true },
}, async ({ limit = 50 }) => {
  const rows = await q(`SELECT id, title, artifact_kind, made_for, status, updated_at FROM ${t("documents")}
     WHERE archived_at IS NULL ORDER BY updated_at DESC LIMIT $1`, [limit]);
  return text(rows.length ? rows.map((r) => `${r.title} [${r.artifact_kind ?? "document"}, ${r.status ?? "saved"}] ${r.made_for ? `for ${r.made_for}, ` : ""}${new Date(r.updated_at).toISOString().slice(0, 10)} (id ${r.id})`).join("\n") : "The Library is empty.");
});

server.registerTool("read_document", {
  description: "Read one Library document's words by its id from list_documents.",
  inputSchema: { id: z.string().min(1) },
  annotations: { readOnlyHint: true },
}, async ({ id }) => {
  const [r] = await q(`SELECT title, summary, made_for, html FROM ${t("documents")} WHERE id = $1`, [id]);
  if (!r) return text(`No document with id ${id}.`);
  return text(clip([`# ${r.title}`, r.made_for ? `Made for: ${r.made_for}` : "", r.summary ? `Summary: ${r.summary}` : "", "", plain(r.html)].filter(Boolean).join("\n"), 60000));
});

server.registerTool("list_insights", {
  description: "List Insights: what the brain has learned, newest first, with each one's status.",
  inputSchema: { limit: z.number().int().min(1).max(200).optional() },
  annotations: { readOnlyHint: true },
}, async ({ limit = 30 }) => {
  const rows = await q(`SELECT id, title, kind, status, left(coalesce(detail,''), 400) AS detail, created_at FROM ${t("insights")} ORDER BY created_at DESC LIMIT $1`, [limit]);
  return text(rows.length ? rows.map((r) => `${r.title} [${r.kind ?? "insight"}, ${r.status}] ${new Date(r.created_at).toISOString().slice(0, 10)}\n${plain(r.detail)}`).join("\n\n") : "No insights yet.");
});

server.registerTool("recent_changes", {
  description: "The Audit log: who changed what in the brain, newest first.",
  inputSchema: { limit: z.number().int().min(1).max(200).optional() },
  annotations: { readOnlyHint: true },
}, async ({ limit = 30 }) => {
  const rows = await q(`SELECT actor_email, action, target_kind, target_id, created_at FROM ${t("audit_log")} ORDER BY created_at DESC LIMIT $1`, [limit]);
  return text(rows.length ? rows.map((r) => `${new Date(r.created_at).toISOString().slice(0, 16).replace("T", " ")}  ${r.actor_email ?? "system"}  ${r.action}  ${r.target_kind ?? ""} ${r.target_id ?? ""}`.trim()).join("\n") : "No changes recorded.");
});

await server.connect(new StdioServerTransport());
