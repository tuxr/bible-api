/**
 * Test database helpers — apply schema and seed minimal data for integration tests.
 */

import type { D1Database } from "@cloudflare/workers-types";
import { toSearchPlainText } from "../../lib/hebrew.js";
import { SEARCH_IDS, SEARCH_INDEX_DDL } from "../../lib/search-index.js";
import { lexiconFixtures, tcgntJohn316Words, wlcGenesis11Words } from "./word-fixtures.js";

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS cross_references (
    from_book_id TEXT NOT NULL,
    from_chapter INTEGER NOT NULL,
    from_verse INTEGER NOT NULL,
    to_book_id TEXT NOT NULL,
    to_chapter INTEGER NOT NULL,
    to_verse_start INTEGER NOT NULL,
    to_verse_end INTEGER NOT NULL,
    votes INTEGER NOT NULL,
    PRIMARY KEY (from_book_id, from_chapter, from_verse, to_book_id, to_chapter, to_verse_start, to_verse_end)
)`,
  `CREATE INDEX IF NOT EXISTS idx_cross_refs_from
    ON cross_references (from_book_id, from_chapter, from_verse, votes DESC)`,

  `CREATE TABLE IF NOT EXISTS translations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    language TEXT NOT NULL,
    license TEXT,
    description TEXT,
    source_revision TEXT,
    source_sha256 TEXT,
    imported_at TEXT,
    search_id INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS books (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    testament TEXT NOT NULL CHECK (testament IN ('OT', 'NT', 'AP')),
    book_order INTEGER NOT NULL,
    chapters INTEGER NOT NULL,
    aliases TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS verses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    translation_id TEXT NOT NULL,
    book_id TEXT NOT NULL,
    chapter INTEGER NOT NULL,
    verse INTEGER NOT NULL,
    text TEXT NOT NULL,
    text_plain TEXT NOT NULL DEFAULT '',
    segments TEXT,
    words TEXT,
    layout TEXT,
    FOREIGN KEY (translation_id) REFERENCES translations(id),
    FOREIGN KEY (book_id) REFERENCES books(id),
    UNIQUE (translation_id, book_id, chapter, verse)
  )`,
  `CREATE TABLE IF NOT EXISTS lexicon (
    id TEXT PRIMARY KEY,
    language TEXT NOT NULL,
    entry TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_verses_book ON verses(book_id)`,
  `CREATE INDEX IF NOT EXISTS idx_books_order ON books(book_order)`,
  ...SEARCH_INDEX_DDL,
];

export async function applyTestSchema(db: D1Database): Promise<void> {
  for (const statement of SCHEMA_STATEMENTS) {
    await db.prepare(statement).run();
  }
}

export async function seedTestData(db: D1Database): Promise<void> {
  await db
    .prepare(
      `INSERT INTO translations (id, name, language, license, description)
       VALUES (?, ?, ?, ?, ?)`
    )
    .bind(
      "web",
      "World English Bible",
      "en",
      "Public Domain",
      "Test translation for integration tests"
    )
    .run();

  await db
    .prepare(
      `INSERT INTO translations (id, name, language, license, description)
       VALUES (?, ?, ?, ?, ?)`
    )
    .bind(
      "wlc",
      "Westminster Leningrad Codex",
      "he",
      "Public Domain",
      "Hebrew OT test translation"
    )
    .run();

  await db
    .prepare(
      `INSERT INTO translations (id, name, language, license, description)
       VALUES (?, ?, ?, ?, ?)`
    )
    .bind(
      "tcgnt",
      "Text-Critical Greek New Testament",
      "grc",
      "Public Domain",
      "Greek NT test translation"
    )
    .run();

  await db
    .prepare(
      `INSERT INTO translations (id, name, language, license, description)
       VALUES (?, ?, ?, ?, ?)`
    )
    .bind(
      "sblgnt",
      "SBL Greek New Testament",
      "grc",
      "CC BY 4.0",
      "Critical Text Greek NT test translation"
    )
    .run();

  for (const [id, searchId] of Object.entries(SEARCH_IDS)) {
    await db.prepare(`UPDATE translations SET search_id = ? WHERE id = ?`).bind(searchId, id).run();
  }

  // A recorded source revision (db:backfill:words stamps it); web and wlc stay unrecorded.
  await db
    .prepare(`UPDATE translations SET source_revision = ?, source_sha256 = ?, imported_at = ? WHERE id = ?`)
    .bind("2026-09-24", "d0864502e2835d287caacc77f1c751fa834a4f90f91845596895d989040d835c", "2026-09-25T00:00:00.000Z", "tcgnt")
    .run();

  const books = [
    ["GEN", "Genesis", "OT", 1, 50, '["Gen","Ge","Gn"]'],
    ["EXO", "Exodus", "OT", 2, 40, '["Exod","Exo","Ex"]'],
    ["JHN", "John", "NT", 43, 21, '["Jhn","Jn"]'],
  ] as const;

  for (const [id, name, testament, bookOrder, chapters, aliases] of books) {
    await db
      .prepare(
        `INSERT INTO books (id, name, testament, book_order, chapters, aliases)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .bind(id, name, testament, bookOrder, chapters, aliases)
      .run();
  }

  const verses = [
    ["web", "GEN", 1, 1, "In the beginning God created the heaven and the earth."],
    ["web", "GEN", 1, 2, "The earth was formless and empty."],
    ["web", "GEN", 1, 3, "God said, \"Let there be light,\" and there was light."],
    ["web", "JHN", 3, 16, "For God so loved the world, that he gave his only born Son."],
    ["web", "EXO", 1, 1, "Now these are the names of the sons of Israel."],
    [
      "wlc",
      "GEN",
      1,
      1,
      "בְּרֵאשִׁ֖ית בָּרָ֣א אֱלֹהִ֑ים אֵ֥ת הַשָּׁמַ֖יִם וְאֵ֥ת הָאָֽרֶץ׃",
    ],
    ["wlc", "GEN", 1, 2, "וְהָאָ֗רֶץ הָיְתָ֥ה תֹ֙הוּ֙ וָבֹ֔הוּ"],
    [
      "tcgnt",
      "JHN",
      3,
      16,
      "Οὕτω γὰρ ἠγάπησεν ὁ Θεὸς τὸν κόσμον, ὥστε τὸν υἱὸν αὐτοῦ τὸν μονογενῆ ἔδωκεν",
    ],
    [
      "sblgnt",
      "JHN",
      3,
      16,
      "Οὕτως γὰρ ἠγάπησεν ὁ θεὸς τὸν κόσμον ὥστε τὸν ⸀υἱὸν τὸν μονογενῆ ἔδωκεν",
    ],
  ] as const;

  for (const [translationId, bookId, chapter, verse, text] of verses) {
    const textPlain = toSearchPlainText(translationId, text);
    await db
      .prepare(
        `INSERT INTO verses (translation_id, book_id, chapter, verse, text, text_plain)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .bind(translationId, bookId, chapter, verse, text, textPlain)
      .run();
  }
}

async function seedWordData(db: D1Database): Promise<void> {
  const tagged = [
    ["tcgnt", "JHN", 3, 16, tcgntJohn316Words],
    ["sblgnt", "JHN", 3, 16, tcgntJohn316Words],
    ["wlc", "GEN", 1, 1, wlcGenesis11Words],
  ] as const;
  for (const [translationId, bookId, chapter, verse, words] of tagged) {
    await db
      .prepare("UPDATE verses SET words = ? WHERE translation_id = ? AND book_id = ? AND chapter = ? AND verse = ?")
      .bind(JSON.stringify(words), translationId, bookId, chapter, verse)
      .run();
  }
  for (const entry of lexiconFixtures) {
    await db
      .prepare("INSERT INTO lexicon (id, language, entry) VALUES (?, ?, ?)")
      .bind(entry.strong, entry.language, JSON.stringify(entry))
      .run();
  }
}

/** A paragraph opening under a section heading: what db:backfill:layout writes. */
export const webGenesis11Layout = [
  { type: "heading", text: "The Creation", level: 2 },
  { type: "text", text: "In the beginning God created the heaven and the earth.", block: "p" },
] as const;

async function seedLayoutData(db: D1Database): Promise<void> {
  await db
    .prepare("UPDATE verses SET layout = ? WHERE translation_id = 'web' AND book_id = 'GEN' AND chapter = 1 AND verse = 1")
    .bind(JSON.stringify(webGenesis11Layout))
    .run();
}

export async function setupTestDatabase(db: D1Database): Promise<void> {
  await applyTestSchema(db);
  await seedTestData(db);
  await seedWordData(db);
  await seedLayoutData(db);
}