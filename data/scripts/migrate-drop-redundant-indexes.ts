/**
 * Drop redundant indexes on an existing database:
 * - idx_verses_lookup: 100% duplicate of UNIQUE(translation_id, book_id, chapter, verse)
 * - idx_verses_translation: redundant prefix of that same UNIQUE autoindex
 * - idx_books_testament: redundant prefix of idx_books_testament_order(testament, book_order)
 *
 *   npm run db:migrate:drop-redundant-indexes              # local
 *   npm run db:migrate:drop-redundant-indexes -- --remote  # production (D1 query API)
 *
 * Idempotent: safe to run multiple times. Reads no verse rows.
 */

import { spawn } from "child_process";
import { remoteQuery } from "./d1-remote.js";

const target = process.argv.includes("--remote") ? "--remote" : "--local";
const REDUNDANT_INDEXES = [
  "idx_verses_lookup",
  "idx_verses_translation",
  "idx_books_testament",
] as const;

function runWrangler(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn("npx", ["wrangler", ...args], { shell: false });
    let stdout = "";
    let stderr = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => { stdout += chunk; });
    proc.stderr.on("data", (chunk) => { stderr += chunk; });
    proc.on("close", (code) => code === 0 ? resolve(stdout) : reject(new Error(stderr || `Wrangler exited with code ${code}`)));
    proc.on("error", reject);
  });
}

async function query<T>(sql: string): Promise<T[]> {
  if (target === "--remote") return (await remoteQuery<T>(sql))[0]?.results ?? [];
  const output = await runWrangler(["d1", "execute", "bible-db", target, "--json", `--command=${sql}`]);
  return (JSON.parse(output.trim()) as Array<{ results?: T[] }>)[0]?.results ?? [];
}

async function main() {
  for (const name of REDUNDANT_INDEXES) {
    await query(`DROP INDEX IF EXISTS ${name}`);
    console.log(`Dropped (if present): ${name}`);
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
