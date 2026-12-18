/**
 * D1 Database query helpers
 */

import type { Env, VerseRow, TranslationRow } from "../types.js";
import type { ParsedReference } from "./parser.js";
import { BOOKS_BY_ID, canonicalOrder, type Testament } from "./books-data.js";
import { normalizeSearchQuery } from "./hebrew.js";
import { KEY_BOOK, KEY_CHAPTER, KEY_TRANSLATION } from "./search-index.js";

/**
 * Discriminated union for database operation results
 */
export type DbResult<T> =
  | { success: true; data: T }
  | { success: false; error: string };

/**
 * Columns every verse query needs. `words` is deliberately left out: it holds ~1KB of JSON
 * per verse and only the opt-in chapter response reads it.
 */
const VERSE_COLUMNS = "id, translation_id, book_id, chapter, verse, text, segments";

type D1Queryable = Pick<D1Database, "prepare"> & {
  batch?: D1Database["batch"];
};

type SessionableD1 = D1Database & {
  withSession?: (constraintOrBookmark?: string) => D1Queryable;
};

/**
 * Open a read-only D1 session (`first-unconstrained`) so queries route to the nearest global
 * read replica when D1 Read Replication is enabled. Falls back to `db` directly for test mocks.
 */
export function readDb(db: D1Database): D1Queryable {
  const sessionable = db as SessionableD1;
  return typeof sessionable.withSession === "function"
    ? sessionable.withSession("first-unconstrained")
    : db;
}

const ISOLATE_CACHE_TTL_MS = 60 * 60 * 1000;

interface TranslationsCacheEntry {
  list: TranslationRow[];
  byId: Map<string, TranslationRow>;
  at: number;
}

const translationsCache = new WeakMap<D1Database, TranslationsCacheEntry>();
const randomCountCache = new WeakMap<D1Database, Map<string, { count: number; at: number }>>();

type VerseQueryParts = {
  whereClause: string;
  params: (string | number)[];
  orderBy: string;
};

/**
 * Build WHERE clause and params for a single parsed reference.
 * Shared by getVerses() and getVersesForMultipleReferences().
 */
function buildVerseQueryParts(ref: ParsedReference, translationId: string): VerseQueryParts {
  const { book, startChapter, startVerse, endChapter, endVerse } = ref;

  if (startChapter === endChapter) {
    // Same chapter
    if (startVerse === null || endVerse === null) {
      // Whole chapter
      return {
        whereClause: `
          translation_id = ?
            AND book_id = ?
            AND chapter = ?
        `,
        params: [translationId, book.id, startChapter],
        orderBy: "verse",
      };
    }

    // Verse range in single chapter
    return {
      whereClause: `
        translation_id = ?
          AND book_id = ?
          AND chapter = ?
          AND verse >= ?
          AND verse <= ?
      `,
      params: [translationId, book.id, startChapter, startVerse, endVerse],
      orderBy: "verse",
    };
  }

  // Multi-chapter range
  // Get verses from start chapter (from startVerse to end),
  // all verses from middle chapters,
  // verses from end chapter (from 1 to endVerse, or all if endVerse is null)
  //
  // startVerse: null → verse >= 1 on the start chapter (whole chapter from the start).
  //
  // Intentional correctness fix (refactor from getVerses): branch the end-chapter
  // clause instead of using a 999 sentinel upper bound. null endVerse means "to end
  // of chapter" (per parser.ts), so match the whole end chapter; an explicit
  // endVerse caps at that verse number. End chapter always starts at verse 1;
  // only the upper bound is conditional.
  const endChapterClause =
    endVerse === null ? "(chapter = ?)" : "(chapter = ? AND verse <= ?)";

  return {
    whereClause: `
      translation_id = ?
        AND book_id = ?
        AND (
          (chapter = ? AND verse >= ?)
          OR (chapter > ? AND chapter < ?)
          OR ${endChapterClause}
        )
    `,
    params: [
      translationId,
      book.id,
      startChapter,
      startVerse ?? 1,
      startChapter,
      endChapter,
      endChapter,
      ...(endVerse === null ? [] : [endVerse]),
    ],
    orderBy: "chapter, verse",
  };
}

/**
 * Fetch verses for a parsed reference
 */
export async function getVerses(
  db: D1Database,
  ref: ParsedReference,
  translationId: string
): Promise<DbResult<VerseRow[]>> {
  const { whereClause, params, orderBy } = buildVerseQueryParts(ref, translationId);
  const query = `
    SELECT ${VERSE_COLUMNS} FROM verses
    WHERE ${whereClause.trim()}
    ORDER BY ${orderBy}
  `;

  try {
    const result = await readDb(db).prepare(query).bind(...params).all<VerseRow>();
    return { success: true, data: result.results ?? [] };
  } catch (err) {
    console.error("Database error in getVerses:", err);
    return { success: false, error: "Database query failed" };
  }
}

type VerseRowWithRefIndex = VerseRow & { ref_index: number };

/**
 * Fetch verses for multiple parsed references in a single UNION ALL query.
 * Results are ordered by reference index, then chapter/verse within each reference.
 */
export async function getVersesForMultipleReferences(
  db: D1Database,
  refs: ParsedReference[],
  translationId: string
): Promise<DbResult<VerseRow[]>> {
  if (refs.length === 0) {
    return { success: true, data: [] };
  }

  if (refs.length === 1) {
    return getVerses(db, refs[0]!, translationId);
  }

  const subqueries: string[] = [];
  const params: (string | number)[] = [];

  for (const [refIndex, ref] of refs.entries()) {
    const { whereClause, params: refParams } = buildVerseQueryParts(ref, translationId);
    subqueries.push(`
      SELECT ${VERSE_COLUMNS}, ? AS ref_index
      FROM verses
      WHERE ${whereClause.trim()}
    `);
    // ref_index placeholder appears before WHERE placeholders in the SQL text
    params.push(refIndex, ...refParams);
  }

  const query = `
    SELECT * FROM (
      ${subqueries.join(" UNION ALL ")}
    )
    ORDER BY ref_index, chapter, verse
  `;

  try {
    const result = await readDb(db).prepare(query).bind(...params).all<VerseRowWithRefIndex>();
    const data: VerseRow[] = (result.results ?? []).map(({ ref_index: _refIndex, ...verse }) => verse);
    return { success: true, data };
  } catch (err) {
    console.error("Database error in getVersesForMultipleReferences:", err);
    return { success: false, error: "Database query failed" };
  }
}

/**
 * Search counts matches exactly up to this many and pages through no further, like
 * Elasticsearch's 10,000-hit window. D1 bills a row per FTS match counted, so a very common
 * word ("the" matches ~28,000 WEB verses) would otherwise read every verse containing it.
 */
export const SEARCH_RESULT_WINDOW = 1000;

/**
 * Build a safe FTS5 MATCH expression from a user query.
 *
 * Paired double quotes (`"living water"` or smart quotes `“living water”`) become an FTS5
 * phrase expression (`"living water"`), requiring adjacent words in order. Unquoted tokens
 * remain individually quoted terms combined with implicit AND (`"living" "water"`). Unmatched
 * quotes and empty phrases are stripped safely so malformed input cannot inject FTS5 operators.
 */
export function buildFtsQuery(query: string): string {
  const normalized = normalizeSearchQuery(query).replace(/[“”]/g, '"');
  const clauses: string[] = [];
  // End bare tokens at a quote even when the phrase touches punctuation.
  const pattern = /"([^"]*)"|([^"\s]+)/g;
  for (const match of normalized.matchAll(pattern)) {
    const phrase = match[1];
    if (phrase !== undefined) {
      const words = phrase.trim().split(/\s+/).filter((word) => word.length > 0);
      if (words.length > 0) {
        clauses.push(`"${words.join(" ").replace(/"/g, '""')}"`);
      }
      continue;
    }
    const raw = match[2] ?? "";
    if (/[\p{L}\p{N}\p{Co}]/u.test(raw)) {
      clauses.push(`"${raw}"`);
    }
  }
  return clauses.join(" ");
}

/**
 * Search verses through `verses_search` (src/lib/search-index.ts), whose rowid is each verse's
 * canonical position. The translation, book and testament filters become one rowid range, so
 * FTS5 reads only matches in scope, already in order: the count stops at
 * SEARCH_RESULT_WINDOW + 1 matches and the page after offset + limit. The two run
 * independently so the total remains available when pagination produces an empty page;
 * `totalCapped` reports that more match than `total` says.
 */
export async function searchVerses(
  db: D1Database,
  query: string,
  translationId: string,
  options?: {
    bookId?: string;
    /** One testament, or several that are adjacent in canonical order (`OT` + `NT`). */
    testament?: Testament | readonly Testament[];
    limit?: number;
    offset?: number;
  }
): Promise<DbResult<{ results: VerseRow[]; total: number; totalCapped: boolean }>> {
  const limit = options?.limit ?? 20;
  const offset = options?.offset ?? 0;

  const ftsQuery = buildFtsQuery(query);

  if (ftsQuery.length === 0) {
    return { success: true, data: { results: [], total: 0, totalCapped: false } };
  }

  // Numbered parameters: ?1 translation, ?2 book, ?3 and ?4 the first and last testament,
  // ?5 FTS query, then limits.
  // An unknown book or translation makes the range empty (1 to 0) rather than NULL: FTS5
  // ignores a NULL bound and would read every match in every translation.
  const firstBook = ["1"];
  const lastBook = ["99"];
  if (options?.bookId) {
    firstBook.push("(SELECT book_order FROM books WHERE id = ?2)");
    lastBook.push("(SELECT book_order FROM books WHERE id = ?2)");
  }
  // Several testaments are one range from the first one's first book to the last one's last
  // book, so the route accepts only testaments with no other between them.
  const testaments = canonicalOrder(options?.testament === undefined ? [] : ([] as Testament[]).concat(options.testament));
  if (testaments.length > 0) {
    firstBook.push("(SELECT MIN(book_order) FROM books WHERE testament = ?3)");
    lastBook.push("(SELECT MAX(book_order) FROM books WHERE testament = ?4)");
  }
  const bound = (terms: string[], fn: "MAX" | "MIN") =>
    terms.length === 1 ? terms[0] : `${fn}(${terms.join(", ")})`;
  // Integer arithmetic throughout: FTS5 ignores a rowid bound that isn't an integer, and D1
  // binds JavaScript numbers as REAL.
  const scope = `
    WITH base AS (SELECT (SELECT search_id FROM translations WHERE id = ?1) * ${KEY_TRANSLATION} AS base),
    scope AS (
      SELECT COALESCE(base + ${bound(firstBook, "MAX")} * ${KEY_BOOK}, 1) AS lo,
             COALESCE(base + ${bound(lastBook, "MIN")} * ${KEY_BOOK} + ${KEY_BOOK - 1}, 0) AS hi
      FROM base
    )`;
  const inScope = `verses_search MATCH ?5
    AND verses_search.rowid BETWEEN (SELECT lo FROM scope) AND (SELECT hi FROM scope)`;
  const params = [
    translationId,
    options?.bookId ?? null,
    testaments[0] ?? null,
    testaments.at(-1) ?? null,
    ftsQuery,
  ];

  const countQuery = `${scope}
    SELECT COUNT(*) AS total_count
    FROM (SELECT 1 FROM verses_search WHERE ${inScope} LIMIT ?6)
  `;

  // Decode each key back to its verse: book by order (idx_books_order), then UNIQUE autoindex.
  const searchQuery = `${scope},
    page AS (
      SELECT rowid AS k FROM verses_search WHERE ${inScope}
      ORDER BY rowid LIMIT ?6 OFFSET ?7
    )
    SELECT v.id, v.translation_id, v.book_id, v.chapter, v.verse, v.text
    FROM page
    CROSS JOIN books b ON b.book_order = page.k / ${KEY_BOOK} % 100
    CROSS JOIN verses v ON v.translation_id = ?1 AND v.book_id = b.id
      AND v.chapter = page.k / ${KEY_CHAPTER} % 1000 AND v.verse = page.k % ${KEY_CHAPTER}
    ORDER BY page.k
  `;

  try {
    const session = readDb(db);
    const countStmt = session.prepare(countQuery).bind(...params, SEARCH_RESULT_WINDOW + 1);
    const searchStmt = session.prepare(searchQuery).bind(...params, limit, offset);

    let counted: number;
    let results: VerseRow[];

    if (typeof session.batch === "function") {
      // Single D1 round-trip for both statements.
      const [countRes, searchRes] = await session.batch([countStmt, searchStmt]);
      const countRow = (countRes?.results as Array<{ total_count: number }> | undefined)?.[0];
      counted = Number(countRow?.total_count ?? 0);
      results = (searchRes?.results as VerseRow[] | undefined) ?? [];
    } else {
      const [countResult, result] = await Promise.all([
        countStmt.first<{ total_count: number }>(),
        searchStmt.all<VerseRow>(),
      ]);
      counted = Number(countResult?.total_count ?? 0);
      results = result.results ?? [];
    }

    return {
      success: true,
      data: {
        results,
        total: Math.min(counted, SEARCH_RESULT_WINDOW),
        totalCapped: counted > SEARCH_RESULT_WINDOW,
      },
    };
  } catch (err) {
    console.error("Database error in searchVerses:", err);
    return { success: false, error: "Search query failed" };
  }
}

async function loadTranslationsCached(db: D1Database): Promise<DbResult<TranslationsCacheEntry>> {
  const cached = translationsCache.get(db);
  const now = Date.now();
  if (cached && now - cached.at < ISOLATE_CACHE_TTL_MS) {
    return { success: true, data: cached };
  }

  try {
    const result = await readDb(db)
      .prepare("SELECT * FROM translations ORDER BY id")
      .all<TranslationRow>();
    const list = result.results ?? [];
    const entry: TranslationsCacheEntry = {
      list,
      byId: new Map(list.map((row) => [row.id, row])),
      at: now,
    };
    if (list.length > 0) {
      translationsCache.set(db, entry);
    }
    return { success: true, data: entry };
  } catch (err) {
    console.error("Database error in getTranslations:", err);
    return { success: false, error: "Database query failed" };
  }
}

/**
 * Get all translations (cached per isolate for 1 hour; the table only changes on re-seed).
 */
export async function getTranslations(db: D1Database): Promise<DbResult<TranslationRow[]>> {
  const loaded = await loadTranslationsCached(db);
  if (!loaded.success) return loaded;
  return { success: true, data: loaded.data.list };
}

/**
 * Get a single translation. Reads from the per-isolate translations cache to avoid an extra
 * sequential D1 round-trip on every chapter, verse, search, and random request.
 */
export async function getTranslation(
  db: D1Database,
  id: string
): Promise<DbResult<TranslationRow | null>> {
  const loaded = await loadTranslationsCached(db);
  if (!loaded.success) return loaded;
  return { success: true, data: loaded.data.byId.get(id) ?? null };
}

/**
 * Build shared FROM/WHERE clause for random verse queries.
 * JOIN books only when filtering by testament; book_id filters use verses alone.
 * Testament queries rely on the UNIQUE(translation_id, ...) autoindex + idx_books_testament_order.
 * Assumes referential integrity (verses.book_id always references books.id); unfiltered and
 * book-only queries skip the JOIN intentionally for performance — orphan verses are not excluded.
 */
function buildRandomVerseFilter(
  translationId: string,
  options?: {
    bookId?: string;
    testament?: "OT" | "NT" | "AP";
  }
): { fromWhere: string; params: string[] } {
  const needsBookJoin = options?.testament != null;

  let fromWhere = needsBookJoin
    ? `
    FROM verses v
    INNER JOIN books b ON v.book_id = b.id
    WHERE v.translation_id = ?
  `
    : `
    FROM verses v
    WHERE v.translation_id = ?
  `;
  const params: string[] = [translationId];

  if (options?.bookId) {
    fromWhere += " AND v.book_id = ?";
    params.push(options.bookId);
  }

  if (options?.testament) {
    fromWhere += " AND b.testament = ?";
    params.push(options.testament);
  }

  return { fromWhere, params };
}

/**
 * Get a random verse with optional filters.
 * Uses cached COUNT + random OFFSET instead of ORDER BY RANDOM() to avoid full table scans.
 *
 * Tradeoffs:
 * - Scope counts are cached per isolate (1 hour) since scripture is read-only at request time,
 *   eliminating the repeated COUNT(*) scan on warm isolates.
 * - OFFSET cost is O(offset) per request; ID-range sampling was rejected because sparse IDs
 *   and partial filters would bias selection away from uniform distribution.
 */
export async function getRandomVerse(
  db: D1Database,
  translationId: string,
  options?: {
    bookId?: string;
    testament?: "OT" | "NT" | "AP";
  }
): Promise<DbResult<VerseRow | null>> {
  const { fromWhere, params } = buildRandomVerseFilter(translationId, options);
  const scopeKey = `${translationId}:${options?.bookId ?? ""}:${options?.testament ?? ""}`;

  try {
    const session = readDb(db);
    let countsByScope = randomCountCache.get(db);
    const now = Date.now();
    const cached = countsByScope?.get(scopeKey);
    let count: number;

    if (cached && now - cached.at < ISOLATE_CACHE_TTL_MS) {
      count = cached.count;
    } else {
      const countRow = await session
        .prepare(`SELECT COUNT(*) as count ${fromWhere}`)
        .bind(...params)
        .first<{ count: number }>();

      count = Number(countRow?.count ?? 0);
      if (Number.isFinite(count) && count > 0) {
        if (!countsByScope) {
          countsByScope = new Map();
          randomCountCache.set(db, countsByScope);
        }
        countsByScope.set(scopeKey, { count, at: now });
      }
    }

    if (!Number.isFinite(count) || count <= 0) {
      return { success: true, data: null };
    }

    const offset = Math.floor(Math.random() * count);

    // ORDER BY v.id ensures deterministic row order for uniform OFFSET-based selection.
    const result = await session
      .prepare(`SELECT ${VERSE_COLUMNS.split(", ").map((column) => `v.${column}`).join(", ")} ${fromWhere} ORDER BY v.id LIMIT 1 OFFSET ?`)
      .bind(...params, offset)
      .first<VerseRow>();

    return { success: true, data: result ?? null };
  } catch (err) {
    console.error("Database error in getRandomVerse:", err);
    return { success: false, error: "Database query failed" };
  }
}

/**
 * Get book name from ID
 */
export function getBookName(bookId: string): string {
  return BOOKS_BY_ID.get(bookId)?.name ?? bookId;
}

/**
 * Get all verses for a specific chapter
 */
export async function getChapterVerses(
  db: D1Database,
  bookId: string,
  chapter: number,
  translationId: string,
  options?: { includeWords?: boolean; includeLayout?: boolean }
): Promise<DbResult<VerseRow[]>> {
  const query = `
    SELECT ${VERSE_COLUMNS}${options?.includeWords ? ", words" : ""}${options?.includeLayout ? ", layout" : ""} FROM verses
    WHERE translation_id = ?
      AND book_id = ?
      AND chapter = ?
    ORDER BY verse
  `;
  try {
    const result = await readDb(db).prepare(query).bind(translationId, bookId, chapter).all<VerseRow>();
    return { success: true, data: result.results ?? [] };
  } catch (err) {
    console.error("Database error in getChapterVerses:", err);
    return { success: false, error: "Database query failed" };
  }
}

/**
 * Fetch lexicon entries by id ("G1841"). Ids are passed as one JSON array so a chapter's
 * few hundred lemmas stay within D1's bound-parameter limit.
 */
export async function getLexiconEntries(
  db: D1Database,
  ids: string[]
): Promise<DbResult<Map<string, string>>> {
  if (ids.length === 0) {
    return { success: true, data: new Map() };
  }
  try {
    const result = await readDb(db)
      .prepare("SELECT id, entry FROM lexicon WHERE id IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(ids))
      .all<{ id: string; entry: string }>();
    return { success: true, data: new Map((result.results ?? []).map((row) => [row.id, row.entry])) };
  } catch (err) {
    console.error("Database error in getLexiconEntries:", err);
    return { success: false, error: "Database query failed" };
  }
}
