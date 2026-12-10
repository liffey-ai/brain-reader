<p>
  <a href="https://liffey.ai">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/logo-white.svg">
      <img src="assets/logo-black.svg" alt="Liffey" width="180">
    </picture>
  </a>
</p>

# Liffey brain reader

Your own AI reads your commercial brain straight from your brain's own database, with this small read-only MCP server.

Liffey builds commercial brains: one place for what a company has decided about how it wins, kept current and
used to make every buyer document. Your brain belongs to you, and this reader puts all of it in front of your own AI.

Your brain has five parts, and the reader opens all of them:

- Locked positioning
- Knowledge base
- Library
- Insights
- Audit log

## Connect it

You need Node.js 20 or later. Clone this repository and run `npm install` in it, then choose one of two connections:

- **Your brain's own database:** the reader login Liffey issued you. Set `BRAIN_SCHEMA=brain_v1`.
- **A full copy you loaded into PostgreSQL** (`psql -f schema.sql`): your own connection string. Set `BRAIN_SCHEMA=public`.

Add it to any MCP client as a stdio server. In Claude Code:

```bash
claude mcp add liffey-brain -e BRAIN_DATABASE_URL="postgresql://..." -e BRAIN_SCHEMA=brain_v1 -- node /path/to/brain-reader/index.mjs
```

In a desktop client's configuration file:

```json
{ "mcpServers": { "liffey-brain": { "command": "node", "args": ["/path/to/brain-reader/index.mjs"],
  "env": { "BRAIN_DATABASE_URL": "postgresql://...", "BRAIN_SCHEMA": "brain_v1" } } } }
```

## What your AI can ask

| Tool | What it returns |
| --- | --- |
| `about_brain` | The five parts with how much is in each, and how search is set up |
| `list_sections`, `read_section` | Locked positioning: every section, as written |
| `search` | Every part searched by words, each result naming its part |
| `similar_passages` | Knowledge base passages closest in meaning to one passage, from the embeddings stored with them |
| `list_documents`, `read_document` | The Library: each document's words, who it was made for and its summary |
| `list_insights` | Insights, newest first, with their status |
| `recent_changes` | The audit log: who changed what, newest first |

## What Liffey reads and keeps

- The reader runs on your own machine and connects to your database alone. It sends nothing to Liffey.
- Liffey keeps a record of each reader login it issues or revokes: when, who at Liffey did it, and who the login is for.
- What your AI does with what it reads is between you and your AI's provider.

How Liffey stores and protects your brain is on the [trust page](https://liffey.app/trust), and your rights to it
are in the [terms](https://liffey.app/terms).

## How it keeps your brain safe

- Every call runs in a read-only transaction with a 20-second limit.
- The reader login Liffey issues reads the `brain_v1` description and nothing else: writes and every other table are refused by the database itself.
- A reader login reads your brain alone.
- Liffey revokes a login on your request: the database ends its open connections and refuses it from that moment.

To search by meaning with a question of your own, embed it with the model `about_brain` names (Amazon Titan Text Embeddings V2, 1,024 dimensions, normalised) and compare it with `source_chunks.embedding` using pgvector.

## Licence

Apache License 2.0. Read it, run it, change it and build on it; the [LICENSE](LICENSE) file has the terms.
