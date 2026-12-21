/**
 * Verify WCAG contrast for the palette in src/styles/tokens.css.
 *
 * Light tokens live in top-level `:root` blocks; dark tokens override them in
 * `@media (prefers-color-scheme: dark)`. Resolves nested `var()` references and
 * checks every foreground/background pair against WCAG AAA (7:1).
 *
 * Run: bun run check:contrast
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SHEET = join(ROOT, "src", "styles", "tokens.css");

/** Strip CSS comments so commented-out declarations are ignored. */
function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Pull `--name: value;` out of a block of CSS. */
function readBlock(block) {
  const tokens = {};
  for (const m of stripComments(block).matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) {
    tokens[m[1]] = m[2].trim();
  }
  return tokens;
}

/** Return the interior of the `{ ... }` block whose `{` is at or after `from`. */
function readBraced(css, from) {
  const open = css.indexOf("{", from);
  if (open < 0) return null;
  let depth = 1;
  for (let i = open + 1; i < css.length; i++) {
    if (css[i] === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    if (css[i] === "{") depth++;
    else if (css[i] === "}" && --depth === 0) {
      return css.slice(open + 1, i);
    }
  }
  return null;
}

function extractThemeBlocks(cleaned) {
  const lightTokens = {};
  const darkTokens = {};

  for (const m of cleaned.matchAll(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)/g)) {
    const mediaBody = readBraced(cleaned, m.index);
    if (!mediaBody) continue;
    for (const r of mediaBody.matchAll(/(?:^|\n)\s*:root\s*\{/g)) {
      const candidate = readBraced(mediaBody, r.index);
      if (candidate) Object.assign(darkTokens, readBlock(candidate));
    }
  }

  let depth = 0;
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i] === "{") depth++;
    else if (cleaned[i] === "}") depth = Math.max(0, depth - 1);
    else if (depth === 0 && cleaned.startsWith(":root", i)) {
      const prev = i === 0 ? "\n" : cleaned[i - 1];
      const next = cleaned.slice(i + 5);
      if (/\s/.test(prev) && /^\s*\{/.test(next)) {
        const body = readBraced(cleaned, i);
        if (body !== null) Object.assign(lightTokens, readBlock(body));
      }
    }
  }

  if (Object.keys(lightTokens).length === 0) {
    throw new Error(`Could not locate any light :root block in ${SHEET}`);
  }
  if (!darkTokens.bg) {
    throw new Error(`Could not locate dark :root palette block in ${SHEET}`);
  }
  return { lightTokens, darkTokens };
}

function resolveThemeVars(source) {
  const resolved = {};
  for (const [name, raw] of Object.entries(source)) {
    let value = raw;
    for (let i = 0; i < 16; i++) {
      const next = value.replace(
        /var\(\s*--([\w-]+)(?:\s*,\s*([^)]+))?\)/g,
        (whole, ref, fallback) => {
          if (ref in source) return source[ref];
          return fallback ? fallback.trim() : whole;
        },
      );
      if (next === value) break;
      value = next;
    }
    resolved[name] = value.trim();
  }
  return resolved;
}

/** Pull `--name: value;` out of the `:root` blocks, one per theme. */
export function extractTokens(css) {
  const { lightTokens, darkTokens } = extractThemeBlocks(stripComments(css));
  return {
    light: resolveThemeVars(lightTokens),
    dark: resolveThemeVars({ ...lightTokens, ...darkTokens }),
  };
}

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

function hexToRgb(hex) {
  const trimmed = String(hex ?? "").trim();
  if (!HEX_COLOR_RE.test(trimmed)) {
    throw new RangeError(`Invalid hex color: ${hex}`);
  }
  let h = trimmed.slice(1);
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  const n = parseInt(h, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** WCAG 2.1 / IEC 61966-2-1 relative luminance for a `#rgb` or `#rrggbb` hex colour. */
export function luminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  const channel = (c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG 2.1 contrast ratio between two hex colours, in `[1, 21]`. */
export function contrast(a, b) {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

/** [foreground, background, required ratio (WCAG AAA 7:1), label] */
const PAIRS = [
  ["text", "bg", 7.0, "body text"],
  ["text", "surface", 7.0, "text on raised surface"],
  ["text-muted", "bg", 7.0, "muted text"],
  ["text-muted", "surface", 7.0, "muted text on surface"],
  ["text-muted", "surface-sunken", 7.0, "muted text on sunken"],
  ["text-faint", "bg", 7.0, "faint text (CiTO labels)"],
  ["link", "bg", 7.0, "link"],
  ["link", "surface", 7.0, "link on surface"],
  ["link-visited", "bg", 7.0, "visited link"],
  ["brand-ink", "brand", 7.0, "button text"],
  ["text", "code-bg", 7.0, "text on code background"],
  ["border-strong", "bg", 7.0, "tag border + year rule"],
  ["focus", "bg", 7.0, "focus ring"],
  ["focus", "surface", 7.0, "focus ring on surface"],
  // Topic pills render brand text on brand-soft; selected pills render brand-ink on brand.
  ["brand", "brand-soft", 7.0, "topic pill on brand-soft (hover)"],
  ["text-faint", "surface-sunken", 7.0, "topic count on sunken"],
  // A registry value (`.identifier`) inherits its colour from its link.
  ["link", "brand-soft", 7.0, "identifier link on brand-soft"],
];

function runCheck() {
  const css = readFileSync(SHEET, "utf-8");
  const themes = extractTokens(css);

  let failures = 0;
  let unresolved = 0;
  let checks = 0;

  for (const theme of ["light", "dark"]) {
    const t = themes[theme];
    console.log(`\n${theme} scheme`);
    for (const [fg, bg, required, label] of PAIRS) {
      if (
        !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(t[fg] ?? "") ||
        !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(t[bg] ?? "")
      ) {
        console.log(`  ?  ${label}: unresolved (${fg}=${t[fg]}, ${bg}=${t[bg]})`);
        unresolved++;
        continue;
      }
      const ratio = contrast(t[fg], t[bg]);
      checks++;
      const pass = ratio >= required;
      if (!pass) failures++;
      const grade =
        ratio >= 7
          ? "AAA"
          : ratio >= 4.5
            ? "AA"
            : ratio >= 3
              ? "AA-large"
              : "FAIL";
      console.log(
        `  ${pass ? "ok " : "FAIL"}  ${ratio.toFixed(2).padStart(5)}:1 ` +
          `(need ${required})  ${label} — ${t[fg]} on ${t[bg]} [${grade}]`,
      );
    }
  }

  console.log(
    `\n${checks - failures}/${checks} checks passed, ${unresolved} unresolved`,
  );
  return failures || unresolved ? 1 : 0;
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    process.exit(runCheck());
  } catch (error) {
    console.error(`  ! ${error.message}`);
    process.exit(2);
  }
}
