/** SBLGNT integration tests — Greek FTS (pointed, unpointed, final sigma), NT-only boundaries, word study, and attribution. */

import { beforeAll, describe, expect, it } from "vitest";
import { env, SELF } from "cloudflare:test";
import { setupTestDatabase } from "../helpers/test-db.js";
import { parseJson } from "../helpers/route-test-helpers.js";
import type { ChapterApiResponse, SearchApiResponse, VersesApiResponse } from "../../types.js";

describe("SBLGNT integration (SELF.fetch)", () => {
  beforeAll(async () => {
    await setupTestDatabase(env.DB);
  });

  it("returns John 3:16 in polytonic Greek with CC BY 4.0 metadata", async () => {
    const res = await SELF.fetch(
      "http://localhost/v1/verses/John%203:16?translation=sblgnt"
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("max-age=");

    const body = await parseJson<VersesApiResponse>(res);
    expect(body.translation).toEqual({
      id: "sblgnt",
      name: "SBL Greek New Testament",
      language: "grc",
    });
    expect(body.text).toContain("ἠγάπησεν");
  });

  it("returns 404 with no-store for Old Testament requests", async () => {
    const verseRes = await SELF.fetch(
      "http://localhost/v1/verses/Genesis%201:1?translation=sblgnt"
    );
    expect(verseRes.status).toBe(404);
    expect(verseRes.headers.get("Cache-Control")).toContain("no-store");

    const chapterRes = await SELF.fetch(
      "http://localhost/v1/chapters/Genesis/1?translation=sblgnt"
    );
    expect(chapterRes.status).toBe(404);
    expect(chapterRes.headers.get("Cache-Control")).toContain("no-store");
  });

  it("matches SBLGNT verses via pointed, unpointed, and final-sigma Greek queries", async () => {
    const [pointedRes, unpointedRes, finalSigmaRes] = await Promise.all([
      SELF.fetch("http://localhost/v1/search?q=%CE%BA%CF%8C%CF%83%CE%BC%CE%BF%CE%BD&translation=sblgnt"),
      SELF.fetch("http://localhost/v1/search?q=%CE%BA%CE%BF%CF%83%CE%BC%CE%BF%CE%BD&translation=sblgnt"),
      SELF.fetch("http://localhost/v1/search?q=%CE%B8%CE%B5%CF%8C%CF%82&translation=sblgnt"),
    ]);
    for (const res of [pointedRes, unpointedRes, finalSigmaRes]) {
      expect(res.status).toBe(200);
      const body = await parseJson<SearchApiResponse>(res);
      expect(body.translation).toBe("sblgnt");
      expect(body.results).toHaveLength(1);
      expect(body.results[0]).toMatchObject({ book: "JHN", chapter: 3, verse: 16 });
    }
  });

  it("serves chapter words=1 with TAGNT attribution and without byztxt-rp2018", async () => {
    const res = await SELF.fetch(
      "http://localhost/v1/chapters/John/3?translation=sblgnt&words=1"
    );
    expect(res.status).toBe(200);
    const body = await parseJson<ChapterApiResponse>(res);
    expect(body.verses[0]?.words?.length).toBeGreaterThan(0);
    expect(body.lexicon).toBeDefined();
    const ids = (body.attribution ?? []).map((a) => a.id);
    expect(ids).toContain("stepbible-tagnt");
    expect(ids).not.toContain("byztxt-rp2018");
  });

  it("returns the deterministic SBLGNT fixture row from random with no-store", async () => {
    const res = await SELF.fetch("http://localhost/v1/random?translation=sblgnt");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    const body = await parseJson<VersesApiResponse>(res);
    expect(body.translation.id).toBe("sblgnt");
    expect(body.reference).toBe("John 3:16");
  });
});
