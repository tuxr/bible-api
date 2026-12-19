import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import unzipper from "unzipper";
import { sha256, readLock } from "./sources-lock.js";
import { row } from "./cross-rows.js";
const zip = readFileSync("data/sources/cross-references.zip");
if (sha256(zip) !== (await readLock()).crossReferences.sha256)
  throw Error("Source mismatch");
const file = (await unzipper.Open.buffer(zip)).files.find(
  (f) => f.path === "cross_references.txt",
)!;
const lines = (await file.buffer()).toString().trim().split(/\r?\n/).slice(1);
const rows = lines
  .map(row)
  .filter((r) => r !== null)
  .sort(
    (a, b) =>
      a[0].localeCompare(b[0]) ||
      a[1] - b[1] ||
      a[2] - b[2] ||
      b[7] - a[7] ||
      a[3].localeCompare(b[3]) ||
      a[4] - b[4] ||
      a[5] - b[5] ||
      a[6] - b[6],
  );
console.log({ accepted: rows.length, skipped: lines.length - rows.length });
mkdirSync("data/parsed", { recursive: true });
writeFileSync("data/parsed/cross-references.json", JSON.stringify(rows));
