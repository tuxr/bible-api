import { readFileSync } from "node:fs";
import { write } from "./write-cross-refs.js";
const ddl = readFileSync("schemas/schema.sql", "utf8").match(
  /CREATE TABLE IF NOT EXISTS cross_references[^;]+;\s*CREATE INDEX IF NOT EXISTS idx_cross_refs_from[^;]+;/,
);
if (!ddl) throw Error("Missing schema");
await write([ddl[0]]);
