/**
 * Bundles and minifies the modular CSS under src/styles/ into build/styles.css.
 *
 * `src/styles/main.css` is the entry point; `scripts/build/inline-css.mjs`
 * prunes and inlines the resulting sheet into every built HTML page.
 *
 * Run: node scripts/build/build-css.mjs
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "lightningcss";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SOURCE = join(ROOT, "src", "styles", "main.css");
const TARGET = join(ROOT, "build", "styles.css");

const rawBytes = readFileSync(SOURCE).length;
const { code } = bundle({ filename: SOURCE, minify: true });

mkdirSync(dirname(TARGET), { recursive: true });
writeFileSync(TARGET, code);

const kb = (n) => `${(n / 1024).toFixed(0)} KB`;
console.log(
  `  + build/styles.css (entry ${kb(rawBytes)} -> ${kb(code.length)})`,
);
