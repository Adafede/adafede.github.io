import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** True when `path` exists and is a regular file. */
export function isFile(path) {
  return existsSync(path) && statSync(path).isFile();
}

/**
 * Map a URL pathname onto the built file under `siteDir`.
 * Returns `{ target, filePath }` where `target` is the leading-slash POSIX path,
 * or `null` when percent-decoding fails.
 */
export function resolveBuiltFile(siteDir, rawPathname) {
  const clean = String(rawPathname ?? "").split(/[?#]/, 1)[0];
  let decoded;
  try {
    decoded = decodeURIComponent(clean);
  } catch {
    return null;
  }
  const rel = decoded.replace(/^\/+/, "");
  let targetRel;
  if (rel === "" || rel.endsWith("/")) {
    targetRel = `${rel}index.html`;
  } else {
    const direct = join(siteDir, rel);
    if (isFile(direct)) {
      targetRel = rel;
    } else if (!/\.[a-z0-9]+$/i.test(rel)) {
      const indexFile = join(siteDir, rel, "index.html");
      targetRel = isFile(indexFile) ? `${rel}/index.html` : `${rel}.html`;
    } else {
      targetRel = rel;
    }
  }
  return { target: `/${targetRel}`, filePath: join(siteDir, targetRel) };
}

const ESCAPE_HTML_RE = /[&<>"']/;
const SCRIPT_OR_STYLE_TEST_RE = /<(?:script|style)\b/i;

/** Escape HTML special characters for safe interpolation into text or quoted attributes. */
export function escapeHtml(value) {
  const text = String(value ?? "");
  if (!ESCAPE_HTML_RE.test(text)) return text;
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Every .html file under a directory, recursively in sorted order.
 *
 * Shared by the validators and the inline-CSS pass, which all walk a built site
 * the same way. Uses Dirent rather than a stat per entry so the walk costs one
 * readdir per directory rather than two syscalls per file.
 */
export function htmlFiles(dir) {
  const out = [];
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...htmlFiles(path));
    else if (entry.name.endsWith(".html")) out.push(path);
  }
  return out;
}

/**
 * htmlFiles() for a validator: exits instead of returning nothing.
 *
 * A validator that finds no pages reports "0 problems" and exits 0, so a build
 * that wrote nothing, or a check pointed at the wrong directory, passed. A
 * missing directory used to surface as a bare ENOENT stack trace.
 */
export function siteHtmlFiles(dir) {
  if (!existsSync(dir)) {
    console.error(`${dir}: no such directory. Build first: bun run build:eleventy`);
    process.exit(2);
  }
  const pages = htmlFiles(dir);
  if (pages.length === 0) {
    console.error(`${dir}: no .html files. Build first: bun run build:eleventy`);
    process.exit(2);
  }
  return pages;
}

const SCRIPT_OR_STYLE_RE = /<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const TAG_RE =
  /<![^>]*>|<\/?[a-zA-Z][\w:-]*(?:\s+(?:[^<>"']|"[^"]*"|'[^']*')*)?>/g;
const ATTR_RE =
  /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  ndash: "\u2013",
  mdash: "\u2014",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  hellip: "\u2026",
  middot: "\u00b7",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  times: "\u00d7",
  larr: "\u2190",
  rarr: "\u2192",
};
const VOID_ELEMENTS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

function safeCodePoint(cp) {
  return cp >= 1 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)
    ? String.fromCodePoint(cp)
    : "\uFFFD";
}

export function decodeEntities(text) {
  if (!text.includes("&")) return text;
  return text.replace(
    /&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z0-9]+));/g,
    (match, dec, hex, named) => {
      if (dec) return safeCodePoint(Number.parseInt(dec, 10));
      if (hex) return safeCodePoint(Number.parseInt(hex, 16));
      return NAMED_ENTITIES[named.toLowerCase()] ?? match;
    },
  );
}

export function removeScriptAndStyle(html) {
  let cleaned = String(html ?? "");
  if (!SCRIPT_OR_STYLE_TEST_RE.test(cleaned)) return cleaned;
  let previous;
  do {
    previous = cleaned;
    cleaned = cleaned.replace(SCRIPT_OR_STYLE_RE, "");
  } while (cleaned !== previous);
  return cleaned;
}

/**
 * Strip HTML comments repeatedly so a removal cannot reveal a new comment
 * boundary (incomplete multi-character sanitization).
 */
export function removeComments(html) {
  let cleaned = String(html ?? "");
  if (!cleaned.includes("<!--")) return cleaned;
  let previous;
  do {
    previous = cleaned;
    cleaned = cleaned.replace(HTML_COMMENT_RE, "");
  } while (cleaned !== previous);
  return cleaned;
}

export function htmlText(html, { separateTags = false } = {}) {
  const withoutComments = removeComments(removeScriptAndStyle(html));
  const replacement = separateTags ? " " : "";
  let stripped = withoutComments;
  let previous;
  do {
    previous = stripped;
    stripped = stripped.replace(TAG_RE, replacement);
  } while (stripped !== previous);
  return decodeEntities(stripped).replace(/\s+/g, " ").trim();
}

/**
 * Parse attributes from a single opening HTML tag into a lowercase-keyed Map.
 * Preserves the first occurrence per name (per HTML5) and decodes entities.
 */
export function parseTagAttrs(tag) {
  const attrs = new Map();
  const body = String(tag ?? "")
    .replace(/^<[a-zA-Z][\w:-]*/, "")
    .replace(/\s*\/?>$/, "");
  for (const attr of body.matchAll(ATTR_RE)) {
    const name = attr[1].toLowerCase();
    if (!attrs.has(name)) {
      attrs.set(name, decodeEntities(attr[2] ?? attr[3] ?? attr[4] ?? ""));
    }
  }
  return attrs;
}

export function firstElement(html, tagName) {
  const tag = String(tagName).toLowerCase();
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const openRe = new RegExp(
    `<${escaped}\\b((?:\\s+(?:[^<>"']|"[^"]*"|'[^']*')*)?)\\s*/?>`,
    "i",
  );
  const cleaned = removeComments(removeScriptAndStyle(html));
  const match = openRe.exec(cleaned);
  if (!match) return null;

  const attrs = [];
  for (const attr of match[1].matchAll(ATTR_RE)) {
    attrs.push({
      name: attr[1].toLowerCase(),
      value: decodeEntities(attr[2] ?? attr[3] ?? attr[4] ?? ""),
    });
  }

  if (VOID_ELEMENTS.has(tag) || match[0].endsWith("/>")) {
    return { tagName: tag, attrs, innerHtml: "" };
  }

  const start = match.index + match[0].length;
  const tokenRe = new RegExp(
    `<(\\/)?${escaped}\\b(?:\\s+(?:[^<>"']|"[^"]*"|'[^']*')*)?\\s*/?>`,
    "gi",
  );
  tokenRe.lastIndex = start;
  let depth = 1;
  let closeIndex = -1;
  let token;
  while ((token = tokenRe.exec(cleaned)) !== null) {
    if (token[1]) {
      depth--;
      if (depth === 0) {
        closeIndex = token.index;
        break;
      }
    } else if (!token[0].endsWith("/>")) {
      depth++;
    }
  }
  const innerHtml = closeIndex >= 0 ? cleaned.slice(start, closeIndex) : "";

  return { tagName: tag, attrs, innerHtml };
}

export function elementText(html, tagName) {
  const element = firstElement(html, tagName);
  return element ? htmlText(element.innerHtml) : "";
}
