import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { remoteExecute } from "./d1-remote.js";
export async function write(statements: string[]) {
  if (process.argv.includes("--dry-run"))
    return console.log(statements.length, statements[0]);
  if (process.argv.includes("--remote"))
    return remoteExecute("cross references", statements);
  const dir = mkdtempSync(tmpdir() + "/refs-"),
    file = dir + "/local.sql";
  writeFileSync(file, statements.join("\n"));
  try {
    execFileSync(
      "wrangler",
      ["d1", "execute", "bible-db", "--local", "--file", file],
      { stdio: "inherit" },
    );
  } finally {
    unlinkSync(file);
    rmdirSync(dir);
  }
}
