#!/usr/bin/env node
/**
 * Runs after `ph-cli build`. Connect's import map shares only the top-level
 * entries of its shared packages (for example `@powerhousedao/document-engineering`,
 * `/scalars`, `/ui`), but the build externalizes every deep path under them too.
 * A deep path left in dist/browser makes Connect refuse the whole package
 * ("Failed to resolve module specifier").
 *
 * 1. Rewrites known deep imports to the shared entry that exports the same
 *    name. The only one today comes from @powerhousedao/invoice's bundled
 *    editor: CountryCodePicker, which `/ui` also exports.
 * 2. Fails the build if any other deep path under a shared package remains.
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BROWSER = path.join(ROOT, "dist", "browser");

/** Shared packages whose deep paths Connect does not serve. */
const SHARED = ["@powerhousedao/document-engineering"];
/** Top-level entries Connect serves for them. */
const SERVED = new Set([
  "@powerhousedao/document-engineering",
  "@powerhousedao/document-engineering/scalars",
  "@powerhousedao/document-engineering/ui",
  "@powerhousedao/document-engineering/table",
  "@powerhousedao/document-engineering/graphql",
  "@powerhousedao/document-engineering/graphql-scalars",
]);
/** Deep path → served entry exporting the same names. */
const REWRITES = {
  "@powerhousedao/document-engineering/ui/components/data-entry/country-code-picker/country-code-picker.js":
    "@powerhousedao/document-engineering/ui",
};

function jsFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return jsFiles(file);
    return entry.name.endsWith(".js") ? [file] : [];
  });
}

const IMPORT = /(\bfrom\s*|\bimport\s*|\bimport\s*\(\s*)(["'])([^"'\n]+)\2/g;
const unresolved = [];
let rewritten = 0;
for (const file of jsFiles(BROWSER)) {
  const source = readFileSync(file, "utf8");
  const next = source.replace(IMPORT, (match, lead, quote, spec) => {
    if (REWRITES[spec]) {
      rewritten++;
      return `${lead}${quote}${REWRITES[spec]}${quote}`;
    }
    if (SHARED.some((pkg) => spec.startsWith(`${pkg}/`)) && !SERVED.has(spec)) {
      unresolved.push(`${path.relative(ROOT, file)}: ${spec}`);
    }
    return match;
  });
  if (next !== source) writeFileSync(file, next);
}

if (unresolved.length > 0) {
  console.error(
    "Deep imports Connect cannot resolve (import from a top-level entry instead):\n  " +
      unresolved.join("\n  "),
  );
  process.exit(1);
}
console.log(`browser imports ok (${rewritten} rewritten to a shared entry)`);
