import { readFileSync } from "node:fs";
import { write } from "./write-cross-refs.js";
const rows: unknown[] = JSON.parse(
  readFileSync("data/parsed/cross-references.json", "utf8"),
);
const statements: string[] = [];
for (let i = 0; i < rows.length; i += 300) {
  const values = rows.slice(i, i + 300).map((row) => {
    if (!Array.isArray(row) || row.length !== 8) throw Error("Invalid row");
    return (
      "(" +
      row
        .map((value, index) => {
          if (index === 0 || index === 3) {
            if (typeof value === "string" && /^[A-Z0-9]{3}$/.test(value))
              return "'" + value + "'";
          } else if (Number.isSafeInteger(value) && value > 0) return value;
          throw Error("Invalid value");
        })
        .join(",") +
      ")"
    );
  });
  statements.push(
    "INSERT OR REPLACE INTO cross_references VALUES " + values.join(",") + ";",
  );
}
await write(statements);
