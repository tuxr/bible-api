import { beforeEach, describe, expect, it, vi } from "vitest";
import lexicon from "../../routes/lexicon.js";
import * as db from "../../lib/db.js";
import { createRouteEnv } from "../helpers/route-test-helpers.js";
import { lexiconFixtures } from "../helpers/word-fixtures.js";

vi.mock("../../lib/db.js", () => ({
  getLexiconEntries: vi.fn(),
}));

const getLexiconEntries = vi.mocked(db.getLexiconEntries);

describe("GET /v1/lexicon route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 200 with immutable cache header for a single valid Strong's ID", async () => {
    const entry = lexiconFixtures[0]!;
    getLexiconEntries.mockResolvedValue({
      success: true,
      data: new Map([[entry.strong, JSON.stringify(entry)]]),
    });

    const res = await lexicon.request(`/${entry.strong}`, {}, createRouteEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("s-maxage=2592000");
    const body = (await res.json()) as { strong: string; attribution: unknown[] };
    expect(body.strong).toBe(entry.strong);
    expect(body.attribution.length).toBeGreaterThan(0);
  });

  it("returns 400 with no-store for an invalid Strong's ID", async () => {
    const res = await lexicon.request("/NOT_VALID", {}, createRouteEnv());
    expect(res.status).toBe(400);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
  });

  it("returns 404 with no-store when a Strong's ID is not found", async () => {
    getLexiconEntries.mockResolvedValue({ success: true, data: new Map() });
    const res = await lexicon.request("/G99999", {}, createRouteEnv());
    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
  });

  it("returns 503 with no-store when DB fails on single lookup", async () => {
    getLexiconEntries.mockResolvedValue({ success: false, error: "D1 offline" });
    const res = await lexicon.request("/G1841", {}, createRouteEnv());
    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    expect(await res.json()).toEqual({ error: "D1 offline" });
  });

  it("returns 503 with no-store when DB fails on batch lookup", async () => {
    getLexiconEntries.mockResolvedValue({ success: false, error: "D1 offline" });
    const res = await lexicon.request("/?ids=G1841,H7225", {}, createRouteEnv());
    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    expect(await res.json()).toEqual({ error: "D1 offline" });
  });

  it("returns 400 with no-store when batch ids parameter is missing", async () => {
    const res = await lexicon.request("/", {}, createRouteEnv());
    expect(res.status).toBe(400);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
  });
});
