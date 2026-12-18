/**
 * Route-level tests for GET /v1/chapters/:book/:chapter
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type { VerseRow } from "../../types.js";
import { createRouteEnv, parseJson, sampleTranslation } from "../helpers/route-test-helpers.js";
import type { ChapterApiResponse } from "../../types.js";

const genesisVerses: VerseRow[] = [
  { id: 1, translation_id: "web", book_id: "GEN", chapter: 1, verse: 1, text: "Verse 1" },
  { id: 2, translation_id: "web", book_id: "GEN", chapter: 1, verse: 2, text: "Verse 2" },
];

const { getChapterVerses, getLexiconEntries, getTranslation } = vi.hoisted(() => ({
  getChapterVerses: vi.fn(),
  getLexiconEntries: vi.fn(),
  getTranslation: vi.fn(),
}));

vi.mock("../../lib/db.js", () => ({
  getChapterVerses,
  getLexiconEntries,
  getTranslation,
}));

import chapters from "../../routes/chapters.js";

describe("GET /v1/chapters/:book/:chapter route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getTranslation.mockResolvedValue({ success: true, data: sampleTranslation });
  });

  it("returns 200 with chapter data and navigation", async () => {
    getChapterVerses.mockResolvedValue({ success: true, data: genesisVerses });

    const res = await chapters.request("/Genesis/1", {}, createRouteEnv());

    expect(res.status).toBe(200);
    const body = await parseJson<ChapterApiResponse>(res);
    expect(body.book).toEqual({ id: "GEN", name: "Genesis", testament: "OT" });
    expect(body.chapter).toBe(1);
    expect(body.verse_count).toBe(2);
    expect(Object.keys(body.verses[0]!)).toEqual(["verse", "text"]);
    expect(body.navigation.previous).toBeNull();
    expect(body.navigation.next).toEqual({ book: "GEN", chapter: 2, testament: "OT" });
  });

  it.each([
    ["web", "World English Bible", "en"],
    ["kjv", "King James Version", "en"],
    ["wlc", "Westminster Leningrad Codex", "he"],
    ["tcgnt", "Text-Critical Greek New Testament", "grc"],
  ])("includes %s translation language", async (id, name, language) => {
    getTranslation.mockResolvedValue({
      success: true,
      data: { ...sampleTranslation, id, name, language },
    });
    getChapterVerses.mockResolvedValue({ success: true, data: genesisVerses });

    const res = await chapters.request(`/Genesis/1?translation=${id}`, {}, createRouteEnv());

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      translation: { id, name, language },
    });
  });

  it("returns 400 for unknown book", async () => {
    const res = await chapters.request("/NotABook/1", {}, createRouteEnv());

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "Unknown book: NotABook",
    });
  });

  it("returns 400 for invalid chapter number", async () => {
    const res = await chapters.request("/Genesis/0", {}, createRouteEnv());

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "Invalid chapter: 0",
    });
  });

  it("returns 400 for a chapter with trailing non-numeric characters", async () => {
    const res = await chapters.request("/Genesis/3foo", {}, createRouteEnv());

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: "Invalid chapter: 3foo",
    });
    expect(getTranslation).not.toHaveBeenCalled();
    expect(getChapterVerses).not.toHaveBeenCalled();
  });

  it("returns 400 when chapter exceeds book length", async () => {
    const res = await chapters.request("/Genesis/999", {}, createRouteEnv());

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: expect.stringContaining("Invalid chapter"),
    });
  });

  it("returns 404 when translation is not found", async () => {
    getTranslation.mockResolvedValue({ success: true, data: null });

    const res = await chapters.request("/Genesis/1?translation=missing", {}, createRouteEnv());

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: "Translation not found: missing",
    });
  });

  it("returns 404 when no verses exist for chapter", async () => {
    getChapterVerses.mockResolvedValue({ success: true, data: [] });

    const res = await chapters.request("/Genesis/1", {}, createRouteEnv());

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: "No verses found for Genesis 1",
    });
  });

  it("returns 503 when getChapterVerses fails", async () => {
    getChapterVerses.mockResolvedValue({ success: false, error: "Database query failed" });

    const res = await chapters.request("/Genesis/1", {}, createRouteEnv());

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: "Database query failed",
    });
  });

  it("includes segments for valid opt-in and rejects invalid flags", async () => {
    getChapterVerses.mockResolvedValue({ success: true, data: [{ ...genesisVerses[0], segments: '[{"text":"Verse 1","speaker":"jesus"}]' }] });
    const marked = await chapters.request("/Genesis/1?segments=true", {}, createRouteEnv());
    const body = await marked.json() as { verses: unknown[] };
    expect(body.verses[0]).toHaveProperty("segments");
    const invalid = await chapters.request("/Genesis/1?segments=0", {}, createRouteEnv());
    expect(invalid.status).toBe(400);
  });

  it("includes layout only under layout=1, and only where it partitions the verse text", async () => {
    const layout = [
      { type: "heading", text: "The Creation", level: 2 },
      { type: "text", text: "Verse 1", block: "p" },
    ];
    getChapterVerses.mockResolvedValue({
      success: true,
      data: [
        { ...genesisVerses[0], layout: JSON.stringify(layout) },
        // Stale: written for other text. Never served wrong.
        { ...genesisVerses[1], layout: JSON.stringify([{ type: "text", text: "Old verse 2", block: "p" }]) },
      ],
    });

    const res = await chapters.request("/Genesis/1?layout=1", {}, createRouteEnv());
    expect(res.status).toBe(200);
    expect(getChapterVerses).toHaveBeenCalledWith(expect.anything(), "GEN", 1, "web", { includeWords: false, includeLayout: true });
    const body = await parseJson<ChapterApiResponse>(res);
    expect(body.verses[0]).toEqual({ verse: 1, text: "Verse 1", layout });
    expect(Object.keys(body.verses[1]!)).toEqual(["verse", "text"]);
  });

  it("keeps the default response unchanged, and rejects an invalid layout flag", async () => {
    getChapterVerses.mockResolvedValue({ success: true, data: genesisVerses });

    await chapters.request("/Genesis/1", {}, createRouteEnv());
    expect(getChapterVerses).toHaveBeenCalledWith(expect.anything(), "GEN", 1, "web", { includeWords: false, includeLayout: false });

    const invalid = await chapters.request("/Genesis/1?layout=0", {}, createRouteEnv());
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "Invalid layout flag" });
  });

  it("omits segments for unmarked verses even when opted in", async () => {
    getChapterVerses.mockResolvedValue({ success: true, data: genesisVerses });

    const res = await chapters.request("/Genesis/1?segments=1", {}, createRouteEnv());
    const body = await res.json() as { verses: Array<Record<string, unknown>> };

    expect(body.verses[0]).not.toHaveProperty("segments");
  });

  it("returns 503 with no-store when words=1 lexicon lookup fails", async () => {
    getTranslation.mockResolvedValue({
      success: true,
      data: { id: "sblgnt", name: "SBL Greek New Testament", language: "grc", license: "CC BY 4.0", description: null },
    });
    getChapterVerses.mockResolvedValue({
      success: true,
      data: [
        {
          ...genesisVerses[0],
          translation_id: "sblgnt",
          book_id: "JHN",
          chapter: 3,
          verse: 16,
          words: JSON.stringify([{ surface: "θεὸς", strong: "G2316", gloss: "God" }]),
        },
      ],
    });
    getLexiconEntries.mockResolvedValue({ success: false, error: "Lexicon unavailable" });

    const res = await chapters.request("/John/3?translation=sblgnt&words=1", {}, createRouteEnv());
    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    expect(await res.json()).toEqual({ error: "Lexicon unavailable" });
  });
});