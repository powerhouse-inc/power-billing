// Writes some selectors in `dist/style.css` another way, one that means the
// same and costs the browser less. Runs after `ph-cli build`.
//
// Connect loads the styles of every package on every page, whichever app is
// open. Tailwind makes `:where(.space-y-2>:not(:last-child))` of `space-y-2`:
// no class or tag at its end, so the browser tries it in full on every element
// of every app. With the class outside of the brackets it sees at once that no
// parent has it. Seventy such rules took a quarter of all time for styles.
//
//   :where(.a>:not(:last-child))  becomes  :where(.a)>:where(:not(:last-child))
//   :is(.a>*)                     becomes  .a>*
//
// They match the same elements and rank the same: `:where` counts nothing, and
// `:is` as much as what is in it. This file is the same in every app that has
// such classes.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Only where a selector begins: after `.b ` the brackets would matter.
const BEGINS = String.raw`(?<=^|[{},;]\s*)`;
const INSIDE = String.raw`((?:\\.|[^(){},>\\])+?)\s*>\s*`;
const SPACED = new RegExp(
  String.raw`${BEGINS}:where\(${INSIDE}:not\(:last-child\)\)`,
  "g",
);
const CHILDREN = new RegExp(String.raw`${BEGINS}:is\(${INSIDE}\*\)`, "g");

export const lighter = (css: string): string =>
  css
    .replace(SPACED, ":where($1)>:where(:not(:last-child))")
    .replace(CHILDREN, "$1>*");

if (import.meta.main) {
  const file = fileURLToPath(new URL("../dist/style.css", import.meta.url));
  const css = readFileSync(file, "utf8");
  writeFileSync(file, lighter(css));
}
