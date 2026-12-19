import { it, expect } from "vitest";
import { row } from "../../data/scripts/cross-rows.js";

it("maps OSIS and skips self, noise and cross-chapter targets", () => {
  expect(row("John.3.16\t1John.4.9-1John.4.10\t3")).toEqual(["JHN",3,16,"1JN",4,9,10,3]);
  for (const target of ["John.3.16\t3","Rom.5.8\t0","Ps.1.1-Ps.2.1\t3"]) {
    expect(row("John.3.16\t"+target)).toBeNull();
  }
});
