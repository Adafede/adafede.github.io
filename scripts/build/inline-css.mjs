/**
 * Inlines only the CSS each page actually uses, straight into the built HTML.
 *
 * Drops rules whose selectors cannot match any tag, class, id, or attribute on
 * the page, verifies every bare `var(--x)` resolves, and eliminates unused
 * custom properties.
 *
 * Run: node scripts/build/inline-css.mjs   (after an Eleventy build)
 */

import {
  existsSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { transform } from "lightningcss";

import { htmlFiles, removeComments, removeScriptAndStyle } from "../../src/lib/html.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEFAULT_SITE = join(ROOT, "dist");
const CSS_LINK = /[ \t]*<link rel="stylesheet" href="\/styles\.css"\s*\/?>\n?/g;
const CSS_LINK_TEST = /<link rel="stylesheet" href="\/styles\.css"\s*\/?>/;
const ANY_STYLE = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
const OPEN_TAG_RE =
  /<([a-zA-Z][a-zA-Z0-9:-]*)((?:\s+(?:[^<>"']|"[^"]*"|'[^']*')*)?)\s*\/?>/g;
const TAG_ATTR_RE =
  /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const CLASS_IN_SELECTOR = /\.([a-zA-Z_][\w-]*)/g;
const ID_IN_SELECTOR = /#([a-zA-Z_][\w-]*)/g;
const CUSTOM_PROP_DECL_RE =
  /(--[\w-]+)\s*:(?:[^;}"'u]|"[^"]*"|'[^']*'|url\([^)]*\)|u)*;?/g;

/** Extract used tags, classes, ids, and attributes from opening HTML tags only. */
export function extractUsedSymbols(html) {
  const cleaned = removeComments(removeScriptAndStyle(html));
  const classes = new Set();
  const ids = new Set();
  const tags = new Set();
  const attrNames = new Set();
  const attrPairs = new Set();

  for (const tagMatch of cleaned.matchAll(OPEN_TAG_RE)) {
    tags.add(tagMatch[1].toLowerCase());
    const attrBlob = tagMatch[2];
    if (!attrBlob) continue;
    for (const attr of attrBlob.matchAll(TAG_ATTR_RE)) {
      const name = attr[1].toLowerCase();
      const value = attr[2] ?? attr[3] ?? attr[4];
      attrNames.add(name);
      if (value !== undefined) attrPairs.add(`${name}=${value}`);
      if (name === "class" && value) {
        for (const cls of value.split(/\s+/)) {
          if (cls) classes.add(cls);
        }
      } else if (name === "id" && value) {
        ids.add(value);
      }
    }
  }

  return { classes, ids, tags, attrNames, attrPairs };
}

function indexCssSymbols(css) {
  // Strip url(...) so extensions like `.svg` in `url("/logos/doi.svg")` are not indexed as classes.
  const selectorsOnly = css.replace(/url\([^)]*\)/g, "");
  const definedClasses = [
    ...new Set([...selectorsOnly.matchAll(CLASS_IN_SELECTOR)].map((m) => m[1])),
  ];
  const definedIds = [
    ...new Set(
      [
        ...selectorsOnly
          .replace(/#[0-9a-fA-F]{3,8}\b/g, "")
          .matchAll(ID_IN_SELECTOR),
      ].map((m) => m[1]),
    ),
  ];
  return { definedClasses, definedIds, buffer: Buffer.from(css) };
}

function validateCustomProperties(css, extraCss, pageLabel) {
  const fullScope = `${css}\n${extraCss}`;
  const definedVars = new Set();
  for (const m of fullScope.matchAll(/(--[\w-]+)\s*:/g)) definedVars.add(m[1]);
  const orphanSet = new Set();
  for (const m of fullScope.matchAll(/var\(\s*(--[\w-]+)\s*([,)])/g)) {
    if (m[2] === ")" && !definedVars.has(m[1])) orphanSet.add(m[1]);
  }
  if (orphanSet.size > 0) {
    const list = [...orphanSet];
    throw new Error(
      `${pageLabel}: ${list.length > 1 ? "unresolved custom properties" : "unresolved custom property"} ${list.join(", ")}`,
    );
  }
}

function pruneUnusedCustomProperties(css, extraCss) {
  const extraUsedVars = new Set();
  for (const m of extraCss.matchAll(/var\(\s*(--[\w-]+)/g)) {
    extraUsedVars.add(m[1]);
  }
  let pruned = css;
  while (true) {
    const usedVars = new Set(extraUsedVars);
    for (const m of pruned.matchAll(/var\(\s*(--[\w-]+)/g)) {
      usedVars.add(m[1]);
    }
    const next = pruned.replace(CUSTOM_PROP_DECL_RE, (decl, name) =>
      usedVars.has(name) ? decl : "",
    );
    if (next === pruned) break;
    pruned = next;
  }
  return pruned.replace(/:root\{\}/g, "").replace(/@media[^{]+\{\}/g, "");
}

function pruneSelectors(cssIndex, unused, isMissing) {
  // Returning a cloned Rule fails LightningCSS serde on some AST nodes (e.g. Specifier),
  // so prune matching selector branches via a sentinel class in the Selector visitor.
  const nestedSigs = new Set();
  const topMissingCounts = new Map();
  const collectNested = (sel) => {
    for (const comp of sel) {
      if (Array.isArray(comp.selectors)) {
        for (const inner of comp.selectors) {
          nestedSigs.add(JSON.stringify(inner));
          collectNested(inner);
        }
      }
    }
  };

  const { code } = transform({
    filename: "inline.css",
    code: cssIndex.buffer,
    minify: true,
    unusedSymbols: unused,
    visitor: {
      Selector(sel) {
        const sig = JSON.stringify(sel);
        const count = topMissingCounts.get(sig) ?? 0;
        if (count > 0) {
          topMissingCounts.set(sig, count - 1);
          return [{ type: "class", name: "__unused__" }];
        }
      },
      Rule: {
        style(rule) {
          if (rule.value.selectors.every((sel) => sel.some(isMissing))) {
            return [];
          }
          nestedSigs.clear();
          for (const sel of rule.value.selectors) collectNested(sel);
          for (const sel of rule.value.selectors) {
            if (sel.some(isMissing)) {
              const sig = JSON.stringify(sel);
              if (!nestedSigs.has(sig)) {
                topMissingCounts.set(sig, (topMissingCounts.get(sig) ?? 0) + 1);
              }
            }
          }
        },
      },
    },
  });

  return code.toString().replace(/(?:,\.__unused__)+|\.__unused__,/g, "");
}

/**
 * Strip unused CSS rules and custom properties for one page while preserving
 * nested functional pseudo-classes (`:not`, `:is`, `:where`, `:has`).
 */
export function pruneCss(css, used, extraCss = "", pageLabel = "page", cssIndex = null) {
  const index = cssIndex ?? indexCssSymbols(css);
  const unused = [
    ...index.definedClasses.filter((name) => !used.classes.has(name)),
    ...index.definedIds.filter((name) => !used.ids.has(name)),
  ];

  const isMissing = (comp) => {
    if (comp.type === "class") return !used.classes.has(comp.name);
    if (comp.type === "id") return !used.ids.has(comp.name);
    if (comp.type === "type") return !used.tags.has(comp.name.toLowerCase());
    if (comp.type === "attribute") {
      const attr = comp.name.toLowerCase();
      if (!used.attrNames.has(attr)) return true;
      if (comp.operation?.operator === "equal") {
        return !used.attrPairs.has(`${attr}=${comp.operation.value}`);
      }
    }
    return false;
  };

  const rawOut = pruneSelectors(index, unused, isMissing);
  validateCustomProperties(rawOut, extraCss, pageLabel);
  return pruneUnusedCustomProperties(rawOut, extraCss);
}

/** Inline pruned CSS into every built HTML page that links `/styles.css`. */
export function inlineSiteCss(siteDir = DEFAULT_SITE) {
  const cssFile = join(siteDir, "styles.css");
  if (!existsSync(siteDir) || !readdirSync(siteDir, { withFileTypes: true }).length) {
    throw new Error(`${siteDir} is empty; run the Eleventy build first`);
  }
  if (!existsSync(cssFile)) {
    throw new Error(`${cssFile} is missing; run \`bun run build:css\``);
  }

  const css = readFileSync(cssFile, "utf-8").trim();
  const cssIndex = indexCssSymbols(css);
  const pages = htmlFiles(siteDir);
  const purgedCache = new Map();

  let rewritten = 0;
  let shipped = 0;

  for (const page of pages) {
    const rawHtml = readFileSync(page, "utf-8");
    if (!CSS_LINK_TEST.test(rawHtml)) continue;

    const extraStyles = [];
    let html = rawHtml;
    let previousHtml;
    do {
      previousHtml = html;
      ANY_STYLE.lastIndex = 0;
      html = html.replace(ANY_STYLE, (_, block) => {
        extraStyles.push(block.trim());
        return "";
      });
    } while (html !== previousHtml);
    const extraCss = extraStyles.join("\n");

    const used = extractUsedSymbols(html);
    const key = JSON.stringify([
      [...used.classes].sort(),
      [...used.ids].sort(),
      [...used.tags].sort(),
      [...used.attrNames].sort(),
      [...used.attrPairs].sort(),
      extraCss,
    ]);

    let out = purgedCache.get(key);
    if (out === undefined) {
      const label = page.replace(`${ROOT}/`, "");
      out = pruneCss(css, used, extraCss, label, cssIndex);
      purgedCache.set(key, out);
    }

    const combinedCss = extraStyles.length
      ? `${out}${extraStyles.join("")}`
      : out;
    const styleTag = `<style>${combinedCss}</style>`;
    const updated = html.replace(CSS_LINK, () => `    ${styleTag}\n`);
    if (updated === rawHtml) continue;

    writeFileSync(page, updated);
    shipped += combinedCss.length;
    rewritten++;
  }

  if (rewritten > 0) unlinkSync(cssFile);
  const averageBytes = rewritten > 0 ? shipped / rewritten : 0;
  return { rewritten, shipped, cssBytes: css.length, averageBytes };
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  try {
    const { rewritten, shipped, cssBytes, averageBytes } = inlineSiteCss();
    const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
    if (rewritten === 0) {
      console.log("  inlined 0 page(s) (styles.css kept)");
    } else {
      console.log(
        `  inlined ${kb(averageBytes)} per page into ${rewritten} page(s)` +
          ` (from ${kb(cssBytes)}; ${kb(cssBytes * rewritten - shipped)} not shipped)`,
      );
    }
  } catch (error) {
    console.error(`  ! ${error.message}`);
    process.exit(1);
  }
}
