import { Hono } from "hono";
import type { Env } from "../types.js";
import { parseReference } from "../lib/parser.js";
import { getTranslation, getBookName, readDb } from "../lib/db.js";
import {
  badRequest,
  notFound,
  serviceUnavailable,
  jsonWithCache,
  CACHE_IMMUTABLE,
} from "../lib/response.js";
type Target = {
  to_book_id: string;
  to_chapter: number;
  to_verse_start: number;
  to_verse_end: number;
  votes: number;
};
const route = new Hono<{ Bindings: Env }>();
route.get("/:reference", async (c) => {
  const parsed = parseReference(c.req.param("reference"));
  if (!parsed.success) return badRequest(c, parsed.error);
  const {
    book,
    startChapter: chapter,
    startVerse: verse,
    endChapter,
    endVerse,
  } = parsed.reference;
  if (!verse || chapter !== endChapter || verse !== endVerse)
    return badRequest(c, "Specify one verse");
  const db = readDb(c.env.DB),
    q = c.req.query();
  const translation = (q.translation ?? "web").trim().toLowerCase() || "web",
    fallback = q.fallback?.trim().toLowerCase() || undefined;
  const editions = [
    ...new Set(
      fallback === undefined ? [translation] : [translation, fallback],
    ),
  ];
  for (const id of editions) {
    const result = await getTranslation(c.env.DB, id);
    if (!result.success) return serviceUnavailable(c, result.error);
    if (!result.data) return notFound(c, "Unknown translation: " + id);
  }
  const limit = Math.min(
    25,
    Math.max(1, parseInt(q.limit ?? "10", 10) || (q.limit === "0" ? 1 : 10)),
  );
  const offset = Math.min(100, Math.max(0, parseInt(q.offset ?? "", 10) || 0));
  let results: Target[];
  let previews: D1Result<{ text: string }>[];
  try {
    ({ results } = await db
      .prepare(
        "SELECT * FROM cross_references WHERE from_book_id=? AND from_chapter=? AND from_verse=? ORDER BY votes DESC LIMIT ? OFFSET ?",
      )
      .bind(book.id, chapter, verse, limit + 1, offset)
      .all<Target>());
    const page = results.slice(0, limit);
    const previewStatements = page.flatMap((r) =>
      editions.map((id) =>
        db
          .prepare(
            "SELECT text FROM verses WHERE translation_id=? AND book_id=? AND chapter=? AND verse BETWEEN ? AND ? ORDER BY verse",
          )
          .bind(
            id,
            r.to_book_id,
            r.to_chapter,
            r.to_verse_start,
            Math.min(r.to_verse_end, r.to_verse_start + 2),
          ),
      ),
    );
    previews = previewStatements.length
      ? typeof db.batch === "function"
        ? await db.batch<{ text: string }>(previewStatements)
        : await Promise.all(previewStatements.map((s) => s.all<{ text: string }>()))
      : [];
  } catch (err) {
    console.error("Failed to fetch cross-references:", err);
    return serviceUnavailable(c, "Database temporarily unavailable");
  }
  const page = results.slice(0, limit);
  const references = page.map(
    (
      {
        to_book_id: book,
        to_chapter: chapter,
        to_verse_start: verse_start,
        to_verse_end: verse_end,
        votes,
      },
      i,
    ) => {
      const book_name = getBookName(book);
      const j = editions.findIndex(
        (_, k) => previews[i * editions.length + k]!.results.length > 0,
      );
      return {
        book,
        book_name,
        chapter,
        verse_start,
        verse_end,
        votes,
        reference:
          book_name +
          " " +
          chapter +
          ":" +
          verse_start +
          (verse_end > verse_start ? "-" + verse_end : ""),
        text:
          j < 0
            ? null
            : previews[i * editions.length + j]!.results.map(
                (v) => v.text,
              ).join(" "),
        text_translation: editions[j] ?? null,
        preview_truncated: verse_end - verse_start >= 3,
      };
    },
  );
  return jsonWithCache(
    c,
    {
      reference: parsed.normalized,
      book: book.id,
      book_name: book.name,
      chapter,
      verse,
      translation,
      limit,
      offset,
      has_more: results.length > limit,
      attribution: ["openbible-cross-references"],
      references,
    },
    CACHE_IMMUTABLE,
  );
});
export default route;
