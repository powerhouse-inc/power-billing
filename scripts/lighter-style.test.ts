import { expect, it } from "vitest";
import { lighter } from "./lighter-style.js";

it("takes the class out of the brackets, and leaves the rest alone", () => {
  expect(
    lighter(
      String.raw`:where(.space-y-0\.5>:not(:last-child)){a:b}:where(.app .divide-\[a\(b\,1\)\] > :not(:last-child)),.c{a:b}@media print{:is(.\*\:block>*):hover{a:b}}`,
    ),
  ).toBe(
    String.raw`:where(.space-y-0\.5)>:where(:not(:last-child)){a:b}:where(.app .divide-\[a\(b\,1\)\])>:where(:not(:last-child)),.c{a:b}@media print{.\*\:block>*:hover{a:b}}`,
  );
  const same =
    ".b :is(.a>*){a:b}.b>:where(.a>:not(:last-child)){a:b}:is(.a,.b)>*{a:b}:where(.a>:not(:first-child)){a:b}:is(.a>*,.b){a:b}";
  expect(lighter(same)).toBe(same);
});
