const osis =
  "Gen Exod Lev Num Deut Josh Judg Ruth 1Sam 2Sam 1Kgs 2Kgs 1Chr 2Chr Ezra Neh Esth Job Ps Prov Eccl Song Isa Jer Lam Ezek Dan Hos Joel Amos Obad Jonah Mic Nah Hab Zeph Hag Zech Mal Matt Mark Luke John Acts Rom 1Cor 2Cor Gal Eph Phil Col 1Thess 2Thess 1Tim 2Tim Titus Phlm Heb Jas 1Pet 2Pet 1John 2John 3John Jude Rev".split(
    " ",
  );
const ids =
  "GEN EXO LEV NUM DEU JOS JDG RUT 1SA 2SA 1KI 2KI 1CH 2CH EZR NEH EST JOB PSA PRO ECC SNG ISA JER LAM EZK DAN HOS JOL AMO OBA JON MIC NAM HAB ZEP HAG ZEC MAL MAT MRK LUK JHN ACT ROM 1CO 2CO GAL EPH PHP COL 1TH 2TH 1TI 2TI TIT PHM HEB JAS 1PE 2PE 1JN 2JN 3JN JUD REV".split(
    " ",
  );
function point(value: string): [string, number, number] {
  const [code, c, v] = value.split(".");
  const id = ids[osis.indexOf(code!)];
  if (!id || !/^\w+\.[1-9]\d*\.[1-9]\d*$/.test(value)) throw Error(value);
  return [id, Number(c), Number(v)];
}
export function row(line: string) {
  const [from, to, count] = line.split("\t");
  const votes = Number(count);
  if (!Number.isSafeInteger(votes) || votes <= 0 || from === to) return null;
  const [start, end = start] = to!.split("-");
  const [b, c, v] = point(start!),
    [last, ch, w] = point(end!);
  if (b !== last || c !== ch || w < v) return null;
  return [...point(from!), b, c, v, w, votes] as const;
}
