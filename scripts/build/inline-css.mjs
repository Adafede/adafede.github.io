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

import { htmlFiles } from "../../src/lib/html.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEFAULT_SITE = join(ROOT, "dist");
const CSS_LINK = /[ \t]*<link rel="stylesheet" href="\/styles\.css"\s*\/?>\n?/g;
const CSS_LINK_TEST = /<link rel="stylesheet" href="\/styles\.css"\s*\/?>/;
const ANY_STYLE = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
const TAG_ATTR_RE =
  /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const CUSTOM_PROP_DECL_RE =
  /(--[\w-]+)\s*:(?:[^;}"'u]|"[^"]*"|'[^']*'|url\([^)]*\)|u)*;?/g;
const VAR_REF_RE = /var\(\s*(--[\w-]+)/g;
const VAR_REF_CHECK_RE = /var\(\s*(--[\w-]+)\s*([,)])/g;
const CUSTOM_PROP_DEF_RE = /(--[\w-]+)\s*:/g;
const SENTINEL_STRIP_RE = /(?:,\.__unused__)+|\.__unused__,/g;

function isAsciiAlpha(code) {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameChar(code) {
  return (
    isAsciiAlpha(code) ||
    (code >= 48 && code <= 57) ||
    code === 45 || // -
    code === 58 // :
  );
}

function isRawTextCloseTag(html, pos, tagName) {
  const len = tagName.length;
  if (pos + 2 + len > html.length) return false;
  if (html.charCodeAt(pos) !== 60 || html.charCodeAt(pos + 1) !== 47) return false;
  for (let k = 0; k < len; k++) {
    const ch = html.charCodeAt(pos + 2 + k);
    const lc = ch >= 65 && ch <= 90 ? ch + 32 : ch;
    if (lc !== tagName.charCodeAt(k)) return false;
  }
  const after = pos + 2 + len;
  if (after >= html.length) return false;
  const endCh = html.charCodeAt(after);
  return endCh === 62 || endCh === 32 || endCh === 9 || endCh === 10 || endCh === 13 || endCh === 12;
}

/**
 * Extract used tags, classes, ids, and attributes in a single linear `O(N)`
 * pass over opening HTML tags while skipping comments, `<script>`, and `<style>`
 * blocks inline without allocating stripped intermediate copies of the document.
 */
export function extractUsedSymbols(html) {
  const text = String(html ?? "");
  const n = text.length;
  const classes = new Set();
  const ids = new Set();
  const tags = new Set();
  const attrNames = new Set();
  const attrPairs = new Set();

  let i = 0;
  while (i < n) {
    const lt = text.indexOf("<", i);
    if (lt === -1) break;

    if (text.charCodeAt(lt + 1) === 33 && text.startsWith("<!--", lt)) {
      const commentEnd = text.indexOf("-->", lt + 4);
      i = commentEnd === -1 ? n : commentEnd + 3;
      continue;
    }

    const first = text.charCodeAt(lt + 1);
    if (!isAsciiAlpha(first)) {
      i = lt + 1;
      continue;
    }

    let nameEnd = lt + 2;
    while (nameEnd < n && isTagNameChar(text.charCodeAt(nameEnd))) nameEnd++;
    const tagName = text.slice(lt + 1, nameEnd).toLowerCase();

    // Scan forward to matching unquoted `>`.
    let j = nameEnd;
    let quote = 0;
    while (j < n) {
      const ch = text.charCodeAt(j);
      if (quote !== 0) {
        if (ch === quote) quote = 0;
      } else if (ch === 34 || ch === 39) {
        quote = ch;
      } else if (ch === 62) {
        break;
      } else if (ch === 60) {
        // Malformed unclosed `<` before `>`: treat current `<` as text.
        j = -1;
        break;
      }
      j++;
    }
    if (j === -1 || j >= n) {
      i = lt + 1;
      continue;
    }

    if (tagName === "script" || tagName === "style") {
      let scan = j + 1;
      let closeEnd = n;
      while (scan < n) {
        const nextLt = text.indexOf("</", scan);
        if (nextLt === -1) break;
        if (isRawTextCloseTag(text, nextLt, tagName)) {
          const gt = text.indexOf(">", nextLt + 2 + tagName.length);
          closeEnd = gt === -1 ? n : gt + 1;
          break;
        }
        scan = nextLt + 2;
      }
      i = closeEnd;
      continue;
    }

    tags.add(tagName);
    if (j > nameEnd) {
      const attrBlob = text.slice(nameEnd, j);
      TAG_ATTR_RE.lastIndex = 0;
      let attr;
      while ((attr = TAG_ATTR_RE.exec(attrBlob)) !== null) {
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
    i = j + 1;
  }

  return { classes, ids, tags, attrNames, attrPairs };
}

/**
 * Index the exact finite selector basis $\mathcal{S}$ of a stylesheet via a
 * single read-only LightningCSS AST pass so both pruning and quotient cache
 * keying operate strictly on symbols that appear in the stylesheet.
 */
export function indexCssSymbols(css) {
  const buffer = Buffer.from(css);
  const definedClassesSet = new Set();
  const definedIdsSet = new Set();
  const definedTagsSet = new Set();
  const definedAttrNamesSet = new Set();
  const definedAttrPairsSet = new Set();

  const walkSelector = (sel) => {
    for (const comp of sel) {
      if (comp.type === "class") {
        definedClassesSet.add(comp.name);
      } else if (comp.type === "id") {
        definedIdsSet.add(comp.name);
      } else if (comp.type === "type") {
        definedTagsSet.add(comp.name.toLowerCase());
      } else if (comp.type === "attribute") {
        const attr = comp.name.toLowerCase();
        definedAttrNamesSet.add(attr);
        if (comp.operation?.operator === "equal") {
          definedAttrPairsSet.add(`${attr}=${comp.operation.value}`);
        }
      }
      if (Array.isArray(comp.selectors)) {
        for (const inner of comp.selectors) walkSelector(inner);
      }
    }
  };

  transform({
    filename: "index.css",
    code: buffer,
    minify: false,
    visitor: {
      Selector(sel) {
        walkSelector(sel);
      },
    },
  });

  return {
    definedClasses: [...definedClassesSet],
    definedIds: [...definedIdsSet],
    definedClassesSet,
    definedIdsSet,
    definedTagsSet,
    definedAttrNamesSet,
    definedAttrPairsSet,
    buffer,
  };
}

function intersectSorted(usedSet, basisSet) {
  const out = [];
  for (const item of basisSet) {
    if (usedSet.has(item)) out.push(item);
  }
  out.sort();
  return out;
}

/**
 * Compute the canonical selector-basis quotient key $\Pi_{\mathcal{S}}(U)$ for
 * caching pruned stylesheets across pages sharing the same relevant DOM profile.
 */
export function selectorBasisCacheKey(used, cssIndex, extraCss = "") {
  return JSON.stringify([
    intersectSorted(used.classes, cssIndex.definedClassesSet),
    intersectSorted(used.ids, cssIndex.definedIdsSet),
    intersectSorted(used.tags, cssIndex.definedTagsSet),
    intersectSorted(used.attrNames, cssIndex.definedAttrNamesSet),
    intersectSorted(used.attrPairs, cssIndex.definedAttrPairsSet),
    extraCss,
  ]);
}

function validateCustomProperties(css, extraCss, pageLabel) {
  const fullScope = `${css}\n${extraCss}`;
  const definedVars = new Set();
  CUSTOM_PROP_DEF_RE.lastIndex = 0;
  let m;
  while ((m = CUSTOM_PROP_DEF_RE.exec(fullScope)) !== null) {
    definedVars.add(m[1]);
  }
  const orphanSet = new Set();
  VAR_REF_CHECK_RE.lastIndex = 0;
  while ((m = VAR_REF_CHECK_RE.exec(fullScope)) !== null) {
    if (m[2] === ")" && !definedVars.has(m[1])) orphanSet.add(m[1]);
  }
  if (orphanSet.size > 0) {
    const list = [...orphanSet];
    throw new Error(
      `${pageLabel}: ${list.length > 1 ? "unresolved custom properties" : "unresolved custom property"} ${list.join(", ")}`,
    );
  }
}

/**
 * Eliminate unreachable CSS custom properties in linear $O(|V| + |E|)$ time
 * using dependency-graph BFS seeded from `extraCss` and all non-declaration
 * `var(--x)` sites in `css`.
 */
function pruneUnusedCustomProperties(css, extraCss) {
  const decls = [];
  const deps = new Map();
  CUSTOM_PROP_DECL_RE.lastIndex = 0;
  let m;
  while ((m = CUSTOM_PROP_DECL_RE.exec(css)) !== null) {
    const full = m[0];
    const name = m[1];
    const start = m.index;
    const end = start + full.length;
    decls.push({ start, end, name });

    let depList = deps.get(name);
    if (!depList) {
      depList = [];
      deps.set(name, depList);
    }
    VAR_REF_RE.lastIndex = 0;
    let depMatch;
    while ((depMatch = VAR_REF_RE.exec(full)) !== null) {
      depList.push(depMatch[1]);
    }
  }
  if (decls.length === 0) return css;

  const live = new Set();
  const queue = [];
  const seedFrom = (text) => {
    VAR_REF_RE.lastIndex = 0;
    let ref;
    while ((ref = VAR_REF_RE.exec(text)) !== null) {
      const name = ref[1];
      if (!live.has(name)) {
        live.add(name);
        queue.push(name);
      }
    }
  };

  if (extraCss) seedFrom(extraCss);
  let cursor = 0;
  for (const decl of decls) {
    if (decl.start > cursor) seedFrom(css.slice(cursor, decl.start));
    cursor = decl.end;
  }
  if (cursor < css.length) seedFrom(css.slice(cursor));

  // BFS reachability over the custom-property dependency graph.
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    const nextList = deps.get(current);
    if (!nextList) continue;
    for (let k = 0; k < nextList.length; k++) {
      const dep = nextList[k];
      if (!live.has(dep)) {
        live.add(dep);
        queue.push(dep);
      }
    }
  }

  let out = "";
  let pos = 0;
  let removedAny = false;
  for (const decl of decls) {
    if (live.has(decl.name)) continue;
    out += css.slice(pos, decl.start);
    pos = decl.end;
    removedAny = true;
  }
  if (!removedAny) return css;
  out += css.slice(pos);
  return out.replace(/:root\{\}/g, "").replace(/@media[^{]+\{\}/g, "");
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

  return code.toString().replace(SENTINEL_STRIP_RE, "");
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
    const key = selectorBasisCacheKey(used, cssIndex, extraCss);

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
