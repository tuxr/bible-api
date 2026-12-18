/**
 * Unit tests for getVerses() — multi-chapter SQL, params, and row selection.
 */

import { describe, it, expect, vi, beforeAll } from "vitest";
import { env } from "cloudflare:test";
import {
  getLexiconEntries,
  getRandomVerse,
  getTranslation,
  getTranslations,
  getVerses,
  getVersesForMultipleReferences,
  readDb,
  searchVerses,
} from "../lib/db.js";
import { BOOKS_BY_ID } from "../lib/books-data.js";
import { setupTestDatabase } from "./helpers/test-db.js";
import type { ParsedReference } from "../lib/parser.js";
import type { VerseRow } from "../types.js";

const genesis = BOOKS_BY_ID.get("GEN")!;

beforeAll(async () => {
  await setupTestDatabase(env.DB);
});

function createMultiChapterRef(
  overrides: Partial<Omit<ParsedReference, "book">> & Pick<ParsedReference, "startChapter" | "endChapter">
): ParsedReference {
  return {
    book: genesis,
    startVerse: 1,
    endVerse: 1,
    ...overrides,
  };
}

function normalizeQuery(query: string): string {
  return query.replace(/\s+/g, " ").trim();
}

function createGetVersesMockDb(results: VerseRow[] = []) {
  const queries: string[] = [];
  const bindArgs: unknown[][] = [];

  const db = {
    prepare: vi.fn((query: string) => {
      queries.push(normalizeQuery(query));
      return {
        bind: vi.fn((...args: unknown[]) => {
          bindArgs.push(args);
          return {
            all: vi.fn(async () => ({ results })),
          };
        }),
      };
    }),
  } as unknown as D1Database;

  return { db, queries, bindArgs };
}

describe("getVerses multi-chapter SQL and params", () => {
  it("binds explicit endVerse with eight placeholders and no sentinel", async () => {
    const ref = createMultiChapterRef({
      startChapter: 1,
      startVerse: 1,
      endChapter: 2,
      endVerse: 3,
    });
    const { db, queries, bindArgs } = createGetVersesMockDb();

    const result = await getVerses(db, ref, "web");

    expect(result.success).toBe(true);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain("(chapter = ? AND verse <= ?)");
    expect(queries[0]).not.toContain("999");
    expect(bindArgs[0]).toEqual(["web", "GEN", 1, 1, 1, 2, 2, 3]);
  });

  it("omits endVerse bind for adjacent chapters when endVerse is null", async () => {
    const ref = createMultiChapterRef({
      startChapter: 1,
      startVerse: 2,
      endChapter: 2,
      endVerse: null,
    });
    const { db, queries, bindArgs } = createGetVersesMockDb();

    await getVerses(db, ref, "web");

    expect(queries[0]).toContain("OR (chapter = ?)");
    expect(queries[0]).not.toMatch(/OR \(chapter = \? AND verse <= \?\)/);
    expect(bindArgs[0]).toEqual(["web", "GEN", 1, 2, 1, 2, 2]);
    expect(bindArgs[0]).not.toContain(999);
  });

  it("omits endVerse bind when endVerse is null and a middle chapter exists", async () => {
    const ref = createMultiChapterRef({
      startChapter: 1,
      startVerse: 1,
      endChapter: 3,
      endVerse: null,
    });
    const { db, queries, bindArgs } = createGetVersesMockDb();

    await getVerses(db, ref, "web");

    expect(queries[0]).toContain("OR (chapter > ? AND chapter < ?)");
    expect(queries[0]).toContain("OR (chapter = ?)");
    expect(queries[0]).not.toMatch(/OR \(chapter = \? AND verse <= \?\)/);
    expect(bindArgs[0]).toEqual(["web", "GEN", 1, 1, 1, 3, 3]);
  });

  it("uses startVerse 1 when startVerse is null on the start chapter", async () => {
    const ref = createMultiChapterRef({
      startChapter: 1,
      startVerse: null,
      endChapter: 2,
      endVerse: 2,
    });
    const { db, bindArgs } = createGetVersesMockDb();

    await getVerses(db, ref, "web");

    expect(bindArgs[0]?.[3]).toBe(1);
  });

  /**
   * Defensive contract test: parseReference() does not yet emit multi-chapter
   * ranges with endVerse: null (only chapter:verse-chapter:verse sets endVerse).
   * getVerses() still honors ParsedReference semantics so future parser support
   * (e.g. "Genesis 1-2") works without changing the query layer.
   */
  it("honors ParsedReference contract when endVerse is null (parser does not emit this yet)", async () => {
    const ref = createMultiChapterRef({
      startChapter: 1,
      startVerse: null,
      endChapter: 2,
      endVerse: null,
    });
    const { db, queries, bindArgs } = createGetVersesMockDb();

    const result = await getVerses(db, ref, "web");

    expect(result.success).toBe(true);
    expect(queries[0]).not.toContain("999");
    expect(bindArgs[0]).toEqual(["web", "GEN", 1, 1, 1, 2, 2]);
  });
});

describe("getVerses multi-chapter results (D1)", () => {
  beforeAll(async () => {
    const extraVerses = [
      ["web", "GEN", 2, 1, "Thus the heavens and the earth were finished."],
      ["web", "GEN", 2, 2, "On the seventh day God finished his work."],
      ["web", "GEN", 2, 3, "God blessed the seventh day."],
      ["web", "GEN", 3, 1, "Now the serpent was more subtle than any animal."],
      ["web", "GEN", 3, 2, "The woman said to the serpent."],
    ] as const;

    for (const [translationId, bookId, chapter, verse, text] of extraVerses) {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO verses (translation_id, book_id, chapter, verse, text)
         VALUES (?, ?, ?, ?, ?)`
      )
        .bind(translationId, bookId, chapter, verse, text)
        .run();
    }
  });

  it("returns verses for multi-chapter range with explicit endVerse", async () => {
    const ref = createMultiChapterRef({
      startChapter: 1,
      startVerse: 2,
      endChapter: 2,
      endVerse: 2,
    });

    const result = await getVerses(env.DB, ref, "web");

    expect(result.success).toBe(true);
    if (!result.success) throw new Error(result.error);
    expect(result.data.map((row) => `${row.chapter}:${row.verse}`)).toEqual([
      "1:2",
      "1:3",
      "2:1",
      "2:2",
    ]);
  });

  it("returns all verses in adjacent chapters when endVerse is null", async () => {
    const ref = createMultiChapterRef({
      startChapter: 1,
      startVerse: 2,
      endChapter: 2,
      endVerse: null,
    });

    const result = await getVerses(env.DB, ref, "web");

    expect(result.success).toBe(true);
    if (!result.success) throw new Error(result.error);
    expect(result.data.map((row) => `${row.chapter}:${row.verse}`)).toEqual([
      "1:2",
      "1:3",
      "2:1",
      "2:2",
      "2:3",
    ]);
  });

  it("includes middle chapter verses when endVerse is null", async () => {
    const ref = createMultiChapterRef({
      startChapter: 1,
      startVerse: 3,
      endChapter: 3,
      endVerse: null,
    });

    const result = await getVerses(env.DB, ref, "web");

    expect(result.success).toBe(true);
    if (!result.success) throw new Error(result.error);
    expect(result.data.map((row) => `${row.chapter}:${row.verse}`)).toEqual([
      "1:3",
      "2:1",
      "2:2",
      "2:3",
      "3:1",
      "3:2",
    ]);
  });

  it("delegates to getVerses for a single reference", async () => {
    const john = BOOKS_BY_ID.get("JHN")!;
    const ref: ParsedReference = {
      book: john,
      startChapter: 3,
      startVerse: 16,
      endChapter: 3,
      endVerse: 16,
    };

    const result = await getVersesForMultipleReferences(env.DB, [ref], "web");

    expect(result.success).toBe(true);
    if (!result.success) throw new Error(result.error);
    expect(result.data).toHaveLength(1);
    expect(result.data[0]).toMatchObject({ book_id: "JHN", chapter: 3, verse: 16 });
  });

  it("returns verses in reference order across multiple books via batched query", async () => {
    const john = BOOKS_BY_ID.get("JHN")!;
    const refs: ParsedReference[] = [
      {
        book: genesis,
        startChapter: 1,
        startVerse: 1,
        endChapter: 1,
        endVerse: 1,
      },
      {
        book: john,
        startChapter: 3,
        startVerse: 16,
        endChapter: 3,
        endVerse: 16,
      },
    ];

    const result = await getVersesForMultipleReferences(env.DB, refs, "web");

    expect(result.success).toBe(true);
    if (!result.success) throw new Error(result.error);
    expect(result.data.map((row) => `${row.book_id}:${row.chapter}:${row.verse}`)).toEqual([
      "GEN:1:1",
      "JHN:3:16",
    ]);
  });

  it("orders whole-chapter references with intra-chapter verse order", async () => {
    const refs: ParsedReference[] = [
      {
        book: genesis,
        startChapter: 1,
        startVerse: null,
        endChapter: 1,
        endVerse: null,
      },
      {
        book: genesis,
        startChapter: 2,
        startVerse: null,
        endChapter: 2,
        endVerse: null,
      },
    ];

    const result = await getVersesForMultipleReferences(env.DB, refs, "web");

    expect(result.success).toBe(true);
    if (!result.success) throw new Error(result.error);
    expect(result.data.map((row) => `${row.book_id}:${row.chapter}:${row.verse}`)).toEqual([
      "GEN:1:1",
      "GEN:1:2",
      "GEN:1:3",
      "GEN:2:1",
      "GEN:2:2",
      "GEN:2:3",
    ]);
  });

  it("orders three references by comma-separated position", async () => {
    const john = BOOKS_BY_ID.get("JHN")!;
    const exodus = BOOKS_BY_ID.get("EXO")!;
    const refs: ParsedReference[] = [
      {
        book: genesis,
        startChapter: 1,
        startVerse: 1,
        endChapter: 1,
        endVerse: 1,
      },
      {
        book: john,
        startChapter: 3,
        startVerse: 16,
        endChapter: 3,
        endVerse: 16,
      },
      {
        book: exodus,
        startChapter: 1,
        startVerse: 1,
        endChapter: 1,
        endVerse: 1,
      },
    ];

    const result = await getVersesForMultipleReferences(env.DB, refs, "web");

    expect(result.success).toBe(true);
    if (!result.success) throw new Error(result.error);
    expect(result.data.map((row) => `${row.book_id}:${row.chapter}:${row.verse}`)).toEqual([
      "GEN:1:1",
      "JHN:3:16",
      "EXO:1:1",
    ]);
  });

  it("preserves chapter/verse order within each batched reference", async () => {
    const john = BOOKS_BY_ID.get("JHN")!;
    const refs: ParsedReference[] = [
      createMultiChapterRef({
        startChapter: 1,
        startVerse: 2,
        endChapter: 2,
        endVerse: 2,
      }),
      {
        book: john,
        startChapter: 3,
        startVerse: 16,
        endChapter: 3,
        endVerse: 16,
      },
    ];

    const result = await getVersesForMultipleReferences(env.DB, refs, "web");

    expect(result.success).toBe(true);
    if (!result.success) throw new Error(result.error);
    expect(result.data.map((row) => `${row.book_id}:${row.chapter}:${row.verse}`)).toEqual([
      "GEN:1:2",
      "GEN:1:3",
      "GEN:2:1",
      "GEN:2:2",
      "JHN:3:16",
    ]);
  });
});

describe("searchVerses pagination (D1)", () => {
  beforeAll(async () => {
    for (let verse = 1; verse <= 3; verse++) {
      await env.DB.prepare(
        `INSERT OR IGNORE INTO verses (translation_id, book_id, chapter, verse, text, text_plain)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
        .bind("web", "GEN", 10, verse, `High offset search match ${verse}`, `High offset search match ${verse}`)
        .run();
    }
  });

  it("returns the full total when the requested page is empty", async () => {
    const result = await searchVerses(env.DB, "High offset search match", "web", {
      limit: 20,
      offset: 10_000,
    });

    expect(result).toEqual({
      success: true,
      data: { results: [], total: 3, totalCapped: false },
    });
  });
});

describe("getVersesForMultipleReferences", () => {
  const john = BOOKS_BY_ID.get("JHN")!;

  const mockVerseRows: VerseRow[] = [
    {
      id: 1,
      translation_id: "web",
      book_id: "JHN",
      chapter: 3,
      verse: 16,
      text: "For God so loved the world...",
    },
    {
      id: 2,
      translation_id: "web",
      book_id: "GEN",
      chapter: 1,
      verse: 2,
      text: "The earth was formless and empty.",
    },
  ];

  function createGetVersesForMultipleMockDb(
    results: VerseRow[] = [],
    options?: { allError?: Error }
  ) {
    const queries: string[] = [];
    const bindArgs: unknown[][] = [];

    const db = {
      prepare: vi.fn((query: string) => {
        queries.push(normalizeQuery(query));
        return {
          bind: vi.fn((...args: unknown[]) => {
            bindArgs.push(args);
            return {
              all: vi.fn(async () => {
                if (options?.allError) {
                  throw options.allError;
                }
                return {
                  results: results.map((row, index) => ({ ...row, ref_index: index })),
                };
              }),
            };
          }),
        };
      }),
    } as unknown as D1Database;

    return { db, queries, bindArgs };
  }

  it("returns empty array without querying when refs is empty", async () => {
    const prepare = vi.fn();
    const db = { prepare } as unknown as D1Database;

    const result = await getVersesForMultipleReferences(db, [], "web");

    expect(result).toEqual({ success: true, data: [] });
    expect(prepare).not.toHaveBeenCalled();
  });

  it("skips UNION ALL for a single reference", async () => {
    const ref: ParsedReference = {
      book: john,
      startChapter: 3,
      startVerse: 16,
      endChapter: 3,
      endVerse: 16,
    };
    const { db, queries } = createGetVersesForMultipleMockDb(mockVerseRows);

    await getVersesForMultipleReferences(db, [ref], "web");

    expect(queries).toHaveLength(1);
    expect(queries[0]).not.toContain("UNION ALL");
    expect(queries[0]).not.toContain("ref_index");
    expect(queries[0]).toContain("ORDER BY verse");
  });

  it("builds a single UNION ALL query for multiple references including multi-chapter", async () => {
    const refs: ParsedReference[] = [
      {
        book: john,
        startChapter: 3,
        startVerse: 16,
        endChapter: 3,
        endVerse: 16,
      },
      createMultiChapterRef({
        startChapter: 1,
        startVerse: 2,
        endChapter: 2,
        endVerse: 2,
      }),
      {
        book: genesis,
        startChapter: 1,
        startVerse: 1,
        endChapter: 1,
        endVerse: 1,
      },
    ];
    const { db, queries, bindArgs } = createGetVersesForMultipleMockDb(mockVerseRows);

    const result = await getVersesForMultipleReferences(db, refs, "web");

    expect(result.success).toBe(true);
    if (!result.success) throw new Error(result.error);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain("UNION ALL");
    expect(queries[0]).toContain("ref_index");
    expect(queries[0]).toContain("segments");
    expect(queries[0]).toContain("(chapter = ? AND verse <= ?)");
    expect(queries[0]).toContain("ORDER BY ref_index, chapter, verse");
    expect(bindArgs[0]).toEqual([
      0,
      "web",
      "JHN",
      3,
      16,
      16,
      1,
      "web",
      "GEN",
      1,
      2,
      1,
      2,
      2,
      2,
      2,
      "web",
      "GEN",
      1,
      1,
      1,
    ]);
    expect(result.data).toEqual(mockVerseRows);
    expect(result.data[0]).not.toHaveProperty("ref_index");
    expect(result.data[1]).not.toHaveProperty("ref_index");
  });

  it("returns database error when UNION ALL query fails", async () => {
    const refs: ParsedReference[] = [
      {
        book: john,
        startChapter: 3,
        startVerse: 16,
        endChapter: 3,
        endVerse: 16,
      },
      {
        book: genesis,
        startChapter: 1,
        startVerse: 1,
        endChapter: 1,
        endVerse: 1,
      },
    ];
    const { db } = createGetVersesForMultipleMockDb([], { allError: new Error("query failed") });

    const result = await getVersesForMultipleReferences(db, refs, "web");

    expect(result).toEqual({ success: false, error: "Database query failed" });
  });
});

describe("D1 read replication sessions, batching, and isolate caching", () => {
  it("opens a first-unconstrained D1 session when withSession is available", () => {
    const session = { prepare: vi.fn() };
    const withSession = vi.fn(() => session);
    const db = { prepare: vi.fn(), withSession } as unknown as D1Database;

    expect(readDb(db)).toBe(session);
    expect(withSession).toHaveBeenCalledWith("first-unconstrained");
  });

  it("batches search count and page queries into a single D1 round-trip", async () => {
    const batch = vi.fn(async (_statements: unknown[]) => [
      { results: [{ total_count: 1 }] },
      {
        results: [
          {
            id: 1,
            translation_id: "web",
            book_id: "JHN",
            chapter: 3,
            verse: 16,
            text: "For God so loved the world",
          },
        ],
      },
    ]);
    const session = {
      prepare: vi.fn((sql: string) => ({
        bind: vi.fn((...args: unknown[]) => ({ sql, args })),
      })),
      batch,
    };
    const db = { withSession: vi.fn(() => session) } as unknown as D1Database;

    const result = await searchVerses(db, "loved", "web");

    expect(result.success).toBe(true);
    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch.mock.calls[0]?.[0]).toHaveLength(2);
    if (result.success) {
      expect(result.data.total).toBe(1);
      expect(result.data.results).toHaveLength(1);
    }
  });

  it("caches translations per D1 binding so getTranslation avoids extra D1 round-trips", async () => {
    const all = vi.fn(async () => ({
      results: [
        { id: "bsb", name: "Berean Standard Bible", language: "en", license: "Public Domain", description: null },
        { id: "web", name: "World English Bible", language: "en", license: "Public Domain", description: null },
      ],
    }));
    const prepare = vi.fn(() => ({ all }));
    const db = { prepare } as unknown as D1Database;

    const first = await getTranslations(db);
    const second = await getTranslation(db, "bsb");
    const missing = await getTranslation(db, "nonexistent");

    expect(first.success).toBe(true);
    expect(second).toMatchObject({ success: true, data: { id: "bsb" } });
    expect(missing).toEqual({ success: true, data: null });
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it("does not cache empty translations lists or DB failures, and isolates bindings", async () => {
    const all = vi.fn()
      .mockResolvedValueOnce({ results: [] })
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({
        results: [{ id: "web", name: "World English Bible", language: "en", license: null, description: null }],
      });
    const db1 = { prepare: vi.fn(() => ({ all })) } as unknown as D1Database;
    const db2 = {
      prepare: vi.fn(() => ({
        all: vi.fn(async () => ({
          results: [{ id: "kjv", name: "King James Version", language: "en", license: null, description: null }],
        })),
      })),
    } as unknown as D1Database;

    expect(await getTranslations(db1)).toEqual({ success: true, data: [] });
    expect((await getTranslations(db1)).success).toBe(false);
    expect(await getTranslation(db1, "web")).toMatchObject({ success: true, data: { id: "web" } });
    expect(await getTranslation(db2, "web")).toEqual({ success: true, data: null });
    expect(all).toHaveBeenCalledTimes(3);
  });

  it("caches random verse scope counts per D1 binding and isolates scopes", async () => {
    let countCalls = 0;
    const sampleRow = {
      id: 1,
      translation_id: "web",
      book_id: "JHN",
      chapter: 3,
      verse: 16,
      text: "For God so loved the world",
    };
    const db = {
      prepare: vi.fn((sql: string) => ({
        bind: vi.fn(() => ({
          first: vi.fn(async () => {
            if (sql.includes("COUNT(*)")) {
              countCalls++;
              return { count: 10 };
            }
            return sampleRow;
          }),
        })),
      })),
    } as unknown as D1Database;

    const r1 = await getRandomVerse(db, "web");
    const r2 = await getRandomVerse(db, "web");
    const r3 = await getRandomVerse(db, "web", { bookId: "JHN" });

    expect(r1.success).toBe(true);
    expect(r2.success).toBe(true);
    expect(r3.success).toBe(true);
    // Same scope ("web") hit cache on r2; different scope ("web:JHN") counted once more.
    expect(countCalls).toBe(2);
  });

  it("handles batched search errors cleanly and returns empty Map for empty getLexiconEntries", async () => {
    const failingSession = {
      prepare: vi.fn(() => ({ bind: vi.fn(() => ({})) })),
      batch: vi.fn(async () => { throw new Error("D1 batch failed"); }),
    };
    const failDb = { withSession: vi.fn(() => failingSession) } as unknown as D1Database;
    const searchRes = await searchVerses(failDb, "love", "web");
    expect(searchRes.success).toBe(false);

    const unusedDb = { prepare: vi.fn() } as unknown as D1Database;
    const emptyLex = await getLexiconEntries(unusedDb, []);
    expect(emptyLex).toEqual({ success: true, data: new Map() });
    expect(unusedDb.prepare).not.toHaveBeenCalled();

    const failLexDb = {
      prepare: vi.fn(() => ({
        bind: vi.fn(() => ({ all: vi.fn(async () => { throw new Error("lexicon down"); }) })),
      })),
    } as unknown as D1Database;
    expect((await getLexiconEntries(failLexDb, ["G1841"])).success).toBe(false);
  });
});