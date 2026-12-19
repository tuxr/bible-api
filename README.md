# Bible API

A self-hosted Bible API built on Cloudflare Workers with D1 (SQLite + FTS5). Supports six translations (English, Hebrew, and Greek), word-level lexicon study, verse layout metadata, full-text search, and 86 books including Apocrypha (~144,500 verses).

## Hosting & Documentation

- **Documentation:** https://tuxr.github.io/bible-api
- **Wiki:** https://github.com/tuxr/bible-api/wiki (architecture, data pipeline, adding translations)
- **Public apps powered by this API:** [Lucet Bible](https://lucetbible.com) and [Lucet Bible MCP](https://tuxr.github.io/bible-mcp)

> **Self-hosted / Private by default:** The author's production Worker runs privately behind Cloudflare Service Bindings (`workers_dev = false`, `preview_urls = false`, no public hostname) to serve Lucet Bible and Lucet Bible MCP. To call the REST API directly, [deploy your own instance](#deploy-your-own) on Cloudflare Workers + D1.

```bash
# Example against your own deployment
curl "https://<your-worker-url>/v1/verses/John%203:16"
```

## Features

- **Six Translations**:
  - `web` — World English Bible (default, modern English, public domain)
  - `kjv` — King James Version (1769, public domain)
  - `bsb` — Berean Standard Bible (66 books, modern English, public domain)
  - `wlc` — Westminster Leningrad Codex (Hebrew OT, 39 books, word-tagged)
  - `tcgnt` — Text-Critical Greek New Testament (Byzantine Textform / RP2018, 27 books, word-tagged)
  - `sblgnt` — SBL Greek New Testament (Critical Text, CC BY 4.0, 27 books, word-tagged)
- **Word Study & Lexicon**: Opt-in `words=1` on chapters (Greek & Hebrew lemmas, Strong's numbers, morphology, contextual glosses) plus `/v1/lexicon` Strong's lookup
- **Verse Layout**: Opt-in `layout=1` on chapters for paragraph/poetry blocks, section headings, Psalm titles, and stanza breaks
- **Full-Text Search**: Keyed contentless SQLite FTS5 (`verses_search`) with single-round-trip batched count + page queries and diacritic-insensitive Hebrew & Greek matching
- **Comprehensive**: 66 canonical books plus Apocrypha/Deuterocanonical books (86 books total)
- **Flexible References**: Supports abbreviations, numbered books, URL-encoded input, and comma-separated references with context inheritance
- **Edge-First Performance**: D1 Global Read Replication sessions (`withSession("first-unconstrained")`), Workers Caching (`[cache] enabled = true`), and per-isolate translation/count caching

## Architecture

```mermaid
graph LR
    Client([Service Binding / Client]) --> Worker[Cloudflare Worker]
    Worker -->|D1 Read Replication| D1[(D1 SQLite + FTS5)]
```

## API Endpoints

### Get Verses
```
GET /v1/verses/:reference?translation=web
```

**Examples:**
- Single verse: `/v1/verses/John%203:16`
- Verse range: `/v1/verses/Romans%208:28-39`
- Full chapter: `/v1/verses/Psalm%2023`
- Multi-chapter: `/v1/verses/Genesis%201:1-2:3`
- Comma-separated: `/v1/verses/Romans%2014:14,%2022-23`
- With translation: `/v1/verses/John%203:16?translation=kjv`
- Hebrew OT: `/v1/verses/Genesis%201:1?translation=wlc`

**Comma-separated references** support context inheritance — subsequent segments inherit the book and/or chapter from the previous reference:
- `Romans 14:14, 22-23` → Romans 14:14 + Romans 14:22-23 (inherits book and chapter)
- `Psalm 23, 24` → Psalms 23 + Psalms 24 (inherits book)
- `Genesis 1:1, 2:3` → Genesis 1:1 + Genesis 2:3 (inherits book, new chapter)
- `John 3:16, Romans 8:28` → two independent references

### Get Chapter (with Navigation)
```
GET /v1/chapters/:book/:chapter?translation=web
```

Designed for sequential reading apps. Returns a full chapter with `navigation.previous` and `navigation.next` hints for page turning.

**Examples:**
- `/v1/chapters/Genesis/1`
- `/v1/chapters/John/3?translation=kjv`
- `/v1/chapters/GEN/1` (book IDs also work)

**Response includes:**
```json
{
  "navigation": {
    "previous": null,
    "next": { "book": "GEN", "chapter": 2, "testament": "OT" }
  }
}
```

Navigation includes `testament` (OT/NT/AP) so clients can handle boundaries (e.g., stop at Revelation or continue into Apocrypha).

**Word study (opt-in):** `words=1` tags every word of a tagged translation (`sblgnt` Critical Text Greek NT, `tcgnt` Byzantine Greek NT, `wlc` Hebrew OT) with its lemma, Strong's number, morphology and an English gloss, and adds the lexicon entries those words point at plus source attribution. Without `words=1` the payload is unchanged; untagged translations (`web`, `kjv`, `bsb`) return the normal payload.

```
GET /v1/chapters/Luke/9?translation=tcgnt&words=1
```

```json
{
  "verses": [
    {
      "verse": 31,
      "text": "οἳ ὀφθέντες ἐν δόξῃ ἔλεγον τὴν ἔξοδον αὐτοῦ ἣν ἔμελλε πληροῦν ἐν Ἱερουσαλήμ.",
      "words": [
        { "surface": "ὀφθέντες", "lemma": "ὁράω", "strong": "G3708", "morph": "V-APP-NPM", "gloss": "having appeared" },
        { "surface": "ἔξοδον", "lemma": "ἔξοδος", "strong": "G1841", "morph": "N-ASF", "gloss": "going out" }
      ]
    }
  ],
  "lexicon": {
    "G1841": {
      "strong": "G1841", "lemma": "ἔξοδος", "language": "grc", "transliteration": "exodos",
      "pronunciation": "EX-od-os", "partOfSpeech": "noun, feminine", "gloss": "departure",
      "definition": "an exit, i.e. (figuratively) death", "occurrences": 3
    }
  },
  "attribution": [
    { "id": "stepbible-tagnt", "name": "STEPBible TAGNT (Tyndale House, Cambridge)", "license": "CC BY 4.0", "url": "https://github.com/STEPBible/STEPBible-Data" }
  ]
}
```

- `words` has one entry per whitespace-separated word of `text` (punctuation-only tokens excluded), in reading order. `surface` is the word as it appears in `text` without surrounding punctuation.
- Strong's numbers are lemma-level (every form of εἰμί is `G1510`). Greek morphology uses Robinson codes (`N-ASF`, `V-2AMS-3S`); Hebrew uses OSHB codes as-is (`HC/Td/Ncfsa`).
- A token that holds several tagged words carries `parts`, with the main word's tags at the top level: Hebrew prefixes and suffixes (`וְהָאָ֗רֶץ` → `וְ` H9002, `הָ` H9009, `אָ֗רֶץ` H776), Hebrew maqaf joins, and Greek words joined by an em dash.
- Fields that aren't known are omitted. A few words where the text departs from the tagged source have only `surface`.
- `lexicon` holds only the entries this chapter's words point at.

**Layout (opt-in):** `layout=1` adds each verse's place on the page: where paragraphs and poetry lines begin, the section headings and Psalm titles above them, and stanza breaks. Without `layout=1` the payload is unchanged; `text` is always the whole verse.

```
GET /v1/chapters/Psalms/23?translation=bsb&layout=1
```

```json
{
  "verses": [
    {
      "verse": 1,
      "text": "The LORD is my shepherd; I shall not want.",
      "layout": [
        { "type": "heading", "text": "The LORD Is My Shepherd", "level": 2 },
        { "type": "title", "text": "A Psalm of David." },
        { "type": "text", "text": "The LORD is my shepherd;", "block": "q1" },
        { "type": "text", "text": " I shall not want.", "block": "q2" }
      ]
    }
  ]
}
```

- `layout` is in reading order. Its `text` items join to exactly `text`, as `segments` do; one with a `block` starts a new paragraph or line of that kind: `p` (paragraph), `m` (flush, no indent), `pi` (indented), `q1`–`q3` (poetry line, by indent), `qr` (right-aligned), `pc` (centred), `li1`–`li2` (list item). A verse whose first `text` item has no `block` continues the block the previous verse is in.
- `heading` (`level` 1 for a major division such as "BOOK 2", 2 for a section, 3 for a subsection), `title` (a Psalm's superscription, and Psalm 119's letters in `web` and `bsb`) and `speaker` (Song of Songs speaker labels in `web`) are not verse text: they stand before the text that follows them. `break` is a stanza break.
- A verse inside a paragraph has no `layout` key. A paragraph or heading can start mid-verse; the items place it exactly.

### Lexicon
```
GET /v1/lexicon/G1841
GET /v1/lexicon?ids=G1841,G3708,H7225
```

One entry (same shape as the chapter `lexicon` map, plus `attribution`), or 404. The list form returns `{ "entries": { … }, "attribution": [ … ] }` for up to 200 ids; unknown ids are skipped. Ids are `G` or `H` plus the number (`g01841` is accepted); a few Hebrew entries that Strong's merged carry a letter (`H1254A` "to create", `H1254B` "to fatten").

Word data sources: Robinson–Pierpont 2018 Strong's and parsing (public domain), STEPBible TAGNT/TAHOT and TBESG/TBESH lexicons (CC BY 4.0, Tyndale House), Open Scriptures Hebrew Bible morphology (CC BY 4.0), and Strong's dictionaries (public domain). Responses carry the attribution these licenses require.

### Search
```
GET /v1/search?q=love&translation=web&book=ROM&testament=NT&limit=20
```

Every word must match. `testament` takes one testament (`OT`, `NT`, `AP`) or a comma-separated run of adjacent ones: `testament=OT,NT` searches the 66-book canon without the Apocrypha (`OT,AP` is a `400`, because it skips the New Testament). `total` counts matching verses exactly up to 1,000; past that it is `1000` and `total_capped` is `true`. Pages go up to the first 1,000 results: `offset + limit` above 1,000 returns `400`.

```json
{ "query": "love", "translation": "web", "total": 369, "total_capped": false, "results": [ … ] }
```

Hebrew search (WLC) uses unpointed (consonantal) text — queries with or without niqqud/cantillation both work:
```
GET /v1/search?q=בראשית&translation=wlc
```

**WLC scope:** Old Testament only (~23,000 verses). New Testament books return 404 for verse/chapter lookups.

### List Books
```
GET /v1/books?testament=NT
```

### List Translations
```
GET /v1/translations
```

Each translation includes `revision`: the eBible revision date (`YYYY-MM-DD`) its text matches, or `null` if not recorded.

### Random Verse
```
GET /v1/random?translation=web&book=PSA&testament=OT
```

Optional filters:
- `book` - Limit to specific book (e.g., `PSA`, `John`, `ROM`)
- `testament` - Limit to testament (`OT`, `NT`, or `AP`)

### Health Check
```
GET /v1/health
```

Returns API status and database stats. Returns `status: "ok"` normally, or `status: "degraded"` with HTTP 503 if the database is unavailable.

## Caching

All endpoints include appropriate `Cache-Control` headers for optimal performance:

| Endpoint | Cache Strategy | Edge TTL |
|----------|---------------|----------|
| `/v1/verses/*` | Immutable content | 30 days |
| `/v1/chapters/*` | Immutable content | 30 days |
| `/v1/lexicon*` | Immutable content | 30 days |
| `/v1/books` | Immutable content | 30 days |
| `/v1/translations` | Immutable content | 30 days |
| `/v1/search` | Short cache | 1 hour |
| `/v1/random` | No cache | - |
| `/v1/health` | No cache | - |

Bible content is immutable, so aggressive caching is safe. [Workers Caching](https://developers.cloudflare.com/workers/cache/) (`[cache]` in `wrangler.toml`) serves repeat requests from Cloudflare's cache for the edge TTL above, without running the Worker or reading D1. Errors are never cached. Each deploy starts with an empty cache, so redeploy after changing data in the database.

## Error Handling

The API returns appropriate HTTP status codes with JSON error messages. The status code is conveyed via the HTTP response status line only — it is not duplicated in the JSON body.

| Status | Meaning |
|--------|---------|
| `400` | Bad request (invalid reference, unknown book, verse 0, etc.) |
| `404` | Not found (no verses match, unknown translation) |
| `429` | Too many requests (rate limit exceeded on `/v1/search` or `/v1/random`) |
| `503` | Service unavailable (database error) |

Example error response (HTTP 400):
```json
{
  "error": "Verse number must be at least 1"
}
```

Unknown routes return HTTP 404 with an optional `hint` field:
```json
{
  "error": "Not found",
  "hint": "See https://tuxr.github.io/bible-api for documentation"
}
```

## Rate Limiting

Per-IP rate limits protect the database-heavy endpoints:

| Endpoint | Limit |
|----------|-------|
| `/v1/search` | 30 requests per 60 seconds |
| `/v1/random` | 60 requests per 60 seconds |

When a limit is exceeded, the API returns HTTP `429` with a JSON body:

```json
{
  "error": "Rate limit exceeded"
}
```

Response headers on rate-limited endpoints:

| Header | When present | Meaning |
|--------|--------------|---------|
| `X-RateLimit-Limit` | All responses | Maximum requests allowed in the window |
| `X-RateLimit-Remaining` | `429` responses | Requests remaining (`0` when limited) |
| `Retry-After` | `429` responses | Seconds until the window resets |

## Response Example

```json
{
  "reference": "John 3:16",
  "translation": {
    "id": "web",
    "name": "World English Bible"
  },
  "verses": [{
    "book": "JHN",
    "book_name": "John",
    "chapter": 3,
    "verse": 16,
    "text": "For God so loved the world..."
  }],
  "text": "For God so loved the world..."
}
```

## Deploy Your Own

Want to run your own instance? The API runs on Cloudflare's free tier.

### Prerequisites

- [Cloudflare account](https://dash.cloudflare.com/sign-up) (free)
- Node.js 22+
- Wrangler CLI: `npm install -g wrangler`

### Quick Deploy

```bash
# Clone the repository
git clone https://github.com/tuxr/bible-api.git
cd bible-api

# Install dependencies
npm install

# Login to Cloudflare
wrangler login

# Create your D1 database
wrangler d1 create bible-db

# Update wrangler.toml with your new database_id from the output above

# Download and parse Bible data, then tag Greek/Hebrew words
npm run data:download
npm run data:parse
npm run data:tag

# Apply schema and seed your database
npm run db:schema
npm run db:seed -- --production

# Deploy
npm run deploy
```

By default, `wrangler.toml` keeps the Worker private (`workers_dev = false`, `preview_urls = false`) for Cloudflare Service Binding access from sibling Workers such as `bible-web` and `bible-mcp`.

To expose a public REST endpoint for your own deployment, either add a `routes` entry with a custom domain in `wrangler.toml` or set `workers_dev = true` (which publishes at `https://bible-api.<your-subdomain>.workers.dev`).

### Cost

Cloudflare Workers free tier includes:
- 100,000 requests/day
- 10ms CPU time per request
- D1 database with 5GB storage

This is more than sufficient for personal projects and moderate traffic.

## Development

### Prerequisites
- Node.js 22+
- Wrangler CLI (`npm install -g wrangler`)

### Setup

```bash
# Install dependencies
npm install

# Download Bible source files
npm run data:download

# Parse USFX XML to JSON
npm run data:parse

# Apply database schema (local)
npm run db:schema:local

# Seed database with parsed data
npm run db:seed

# Start development server
npm run dev
```

### Security

Run `npm audit` to check for dependency vulnerabilities. As of the latest dependency updates, the project reports **0 vulnerabilities**. Dev tooling was upgraded to Vitest 4 and `@cloudflare/vitest-pool-workers` 0.16.x to resolve transitive issues in miniflare/wrangler (undici, ws, esbuild).

### Testing

```bash
# Run all tests
npm test

# Run tests once
npm run test:run

# Type check
npm run typecheck
```

## Deployment

The private production Worker deploys automatically: merging to `main` triggers a Cloudflare Workers Build. Database changes (schema, seeding, backfills) are always run by hand. The commands below set up a new instance, or deploy manually as a fallback.

```bash
# Create production D1 database
wrangler d1 create bible-db

# Update wrangler.toml with the database ID

# Apply schema to production
npm run db:schema

# Seed production database
npm run db:seed -- --production

# Deploy
npm run deploy
```

## Tech Stack

- **Runtime**: Cloudflare Workers
- **Framework**: Hono
- **Database**: D1 (SQLite)
- **Search**: FTS5 (Full-Text Search)
- **Testing**: Vitest with `@cloudflare/vitest-pool-workers`

## Data Sources

Bible texts are sourced from [eBible.org](https://ebible.org/) in USFX (Unified Scripture Format XML) format, except the BSB, which comes from its publisher ([bereanbible.com](https://bereanbible.com/)) in USFM so that the words of Jesus are marked. WEB, KJV and BSB are in the public domain.

## License

MIT

### Related passages

`GET /v1/cross-references/John%203:16?translation=web&fallback=bsb&limit=10&offset=0`
returns vote-ranked targets with up to three verses of preview text. The pinned
[OpenBible.info Cross-References](https://www.openbible.info/labs/cross-references/)
archive (14 December 2026, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/))
is included because the upstream URL changes. The parser maps OSIS codes and
excludes nonpositive votes, self links and cross-chapter ranges.

Run `npm run data:download`, then `npm run data:cross-refs`. Review
`npm run db:migrate:cross-refs -- --dry-run` and `npm run db:seed:cross-refs -- --dry-run`.
Without flags these write local D1. Only after production approval, run migration
then seed with `-- --remote` before deploying. Replaying a batch replaces matching rows.
The bundled iOS database stays empty for this table.
