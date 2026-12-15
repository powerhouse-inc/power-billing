import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL(".", import.meta.url)));
execFileSync("../node_modules/.bin/tsc", ["-p", "tsconfig.json"], {
  stdio: "inherit",
});
const css = readFileSync("tokens.css", "utf8");
function readTokens(selector) {
  const block = css.split(selector + " {")[1]?.split("}")[0];
  if (!block) throw Error("Missing token group " + selector);
  return Object.fromEntries(
    [...block.matchAll(/--bl-([\w-]+):\s*([^;]+);/g)].map(([, name, v]) => [
      name,
      v.trim(),
    ]),
  );
}
const shared = readTokens(".billing");
const result = { shared };
function luminance(hex) {
  const values = hex
    .slice(1)
    .match(/../g)
    .map((s) => parseInt(s, 16) / 255)
    .map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
}
for (const theme of ["light", "dark"]) {
  const tokens = readTokens('.billing[data-theme="' + theme + '"]');
  result[theme] = tokens;
  const checks = [
    ["text", "surface"],
    ["text", "rail"],
    ["text", "canvas"],
    ["muted", "surface"],
    ["muted", "rail"],
    ["muted", "canvas"],
    ["muted", "soft"],
    ["muted", "tint"],
    ["muted", "tint-end"],
    ["link", "surface"],
    ["link", "selected"],
    ["on-primary", "primary"],
    ["on-primary", "hover"],
    ["ring", "surface", 3],
    ["field", "surface", 3],
  ];
  for (const tone of ["slate", "green", "blue", "amber", "purple", "red"])
    checks.push([tone === "purple" ? "purple-ink" : tone, tone + "-bg"]);
  for (const [a, b, min = 4.5] of checks) {
    const [x, y] = [luminance(tokens[a]), luminance(tokens[b])].sort(
      (a, b) => a - b,
    );
    const ratio = (y + 0.05) / (x + 0.05);
    if (ratio < min) throw Error([theme, a, b, ratio].join(" "));
  }
  console.log(theme, checks.length, "contrast pairs passed");
}
if (
  Object.keys(result.light).sort().join() !==
  Object.keys(result.dark).sort().join()
)
  throw Error("Missing theme key");
writeFileSync("tokens.json", JSON.stringify(result, null, 2) + "\n");
execFileSync(
  "bun",
  [
    "build",
    "showcase.tsx",
    "--target=browser",
    "--format=iife",
    "--minify",
    "--outfile=showcase.js",
    "--define",
    'process.env.NODE_ENV="production"',
  ],
  { stdio: "inherit" },
);
