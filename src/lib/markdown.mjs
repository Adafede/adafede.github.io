import { escapeHtml, htmlText as extractHtmlText } from "./html.mjs";
import { truncateAtWord } from "./frontmatter.mjs";

export const SITE_HOST = "adafede.github.io";

const PANEL_LANGS = {
  english: "en",
  francais: "fr",
  français: "fr",
  french: "fr",
  deutsch: "de",
  german: "de",
  italiano: "it",
  italian: "it",
  espanol: "es",
  español: "es",
  spanish: "es",
};

const REL_RE = /\srel=(["'])([^"']*)\1/i;
const PDF_LINK_RE =
  /<a\b([^>]*?)href="([^"]*\.pdf(?:[?#][^"]*)?)"([^>]*)>([\s\S]*?)<\/a>/gi;
const PANEL_OPEN_RE = /^:{3,}(?:\s+\{[^}]*\})?\s*$/;
const PANEL_CLOSE_RE = /^:{3,}\s*$/;

/**
 * Parse a frontmatter date string or Date instance deterministically in UTC.
 *
 * `YYYY-MM` pins to the first UTC day of that month; `YYYY-MM-DD` pins to UTC
 * midnight. Empty, null, undefined, or unparsable inputs return an invalid `Date`.
 */
export function toDate(value) {
  if (value instanceof Date) return value;
  const text = String(value ?? "").trim();
  if (!text) return new Date(Number.NaN);
  if (/^\d{4}-\d{2}$/.test(text)) return new Date(`${text}-01T00:00:00Z`);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return new Date(`${text}T00:00:00Z`);
  return new Date(text);
}

/** Return `YYYY-MM-DD`, or `""` when the input is not a valid date. */
export function readableDate(value) {
  const d = toDate(value);
  return Number.isNaN(d.valueOf()) ? "" : d.toISOString().slice(0, 10);
}

/** Return `MM-DD`, or `""` when the input is not a valid date. */
export function monthDay(value) {
  const d = toDate(value);
  return Number.isNaN(d.valueOf()) ? "" : d.toISOString().slice(5, 10);
}

/** Return four-digit UTC year string, or `""` when invalid. */
export function formatYear(value) {
  const d = toDate(value);
  return Number.isNaN(d.valueOf()) ? "" : String(d.getUTCFullYear());
}

/** Return ISO 8601 UTC timestamp, or `""` when invalid. */
export function isoDate(value) {
  const d = toDate(value);
  return Number.isNaN(d.valueOf()) ? "" : d.toISOString();
}

/** Return RFC 822 / HTTP-date UTC string, or `""` when invalid. */
export function toRfc822(value) {
  const d = toDate(value);
  return Number.isNaN(d.valueOf()) ? "" : d.toUTCString();
}

/** Escape a string for safe inclusion inside a double-quoted CSS string literal. */
export function cssAttrEscape(value) {
  return String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
}

/** Register a delimited inline Markdown rule (such as `^sup^` or `~sub~`) without internal whitespace. */
export function delimitedInlineRule(mdi, markerCode, markerChar, name, tag) {
  mdi.inline.ruler.before("emphasis", name, (state, silent) => {
    const start = state.pos;
    const max = state.posMax;
    if (state.src.charCodeAt(start) !== markerCode) return false;
    if (state.src[start + 1] === undefined || /\s/.test(state.src[start + 1])) {
      return false;
    }

    let pos = start + 1;
    while (pos < max) {
      const ch = state.src[pos];
      if (ch === markerChar) break;
      if (/\s/.test(ch) || ch === undefined) return false;
      pos++;
    }
    if (pos >= max || pos === start + 1) return false;

    if (!silent) {
      const token = state.push(name, "", 0);
      token.content = state.src.slice(start + 1, pos);
    }
    state.pos = pos + 1;
    return true;
  });

  mdi.renderer.rules[name] = (tokens, idx) =>
    `<${tag}>${escapeHtml(tokens[idx].content)}</${tag}>`;
}

function resolvePanelLang(label) {
  const lower = String(label ?? "")
    .trim()
    .toLowerCase();
  if (/^[a-z]{2}$/.test(lower)) return lower;
  return PANEL_LANGS[lower] ?? "";
}

function findPanelCloseLine(state, startLine, endLine) {
  let depth = 1;
  for (let lineNo = startLine + 1; lineNo < endLine; lineNo++) {
    const from = state.bMarks[lineNo] + state.tShift[lineNo];
    const line = state.src.slice(from, state.eMarks[lineNo]).trim();
    if (PANEL_CLOSE_RE.test(line)) {
      depth--;
      if (depth === 0) return lineNo;
    } else if (PANEL_OPEN_RE.test(line)) {
      depth++;
    }
  }
  return -1;
}

function parseTabsetPanels(lines) {
  const panels = [];
  let current = null;
  for (const line of lines) {
    const heading = /^\s*###\s+(.+?)\s*$/.exec(line);
    if (heading) {
      current = { label: heading[1].trim(), lines: [] };
      panels.push(current);
    } else if (current) {
      current.lines.push(line);
    }
  }
  return panels;
}

function slugifyPanel(label) {
  return (
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "panel"
  );
}

function renderTabsetHtml(panels, startLine, renderMarkdown) {
  const html = [
    '<div class="tabset">',
    '<fieldset class="tabset__tabs">',
    '<legend class="tabset__legend">Language</legend>',
  ];
  for (const [index, panel] of panels.entries()) {
    const id = `tabset-${startLine}-${index + 1}-${slugifyPanel(panel.label)}`;
    const lang = resolvePanelLang(panel.label);
    const langAttr = lang ? ` lang="${escapeHtml(lang)}"` : "";
    html.push(
      `<input class="tabset__radio tabset__radio--${index + 1}" type="radio" name="tabset-${startLine}" id="${id}"${index === 0 ? " checked" : ""}>`,
      `<label class="tabset__tab tabset__tab--${index + 1}" for="${id}"${langAttr}>${escapeHtml(panel.label)}</label>`,
    );
  }
  html.push("</fieldset>", '<div class="tabset__panels">');
  for (const [index, panel] of panels.entries()) {
    const lang = resolvePanelLang(panel.label);
    const langAttr = lang ? ` lang="${escapeHtml(lang)}"` : "";
    html.push(
      `<section class="tabset__panel tabset__panel--${index + 1}"${langAttr}>`,
      renderMarkdown(panel.lines.join("\n")),
      "</section>",
    );
  }
  html.push("</div>", "</div>");
  return html.join("\n");
}

/**
 * Convert Quarto `::: {.panel-tabset}` blocks into script-free radio tabs,
 * tracking nested fenced `:::` depth so nested blocks do not close the tabset early.
 */
export function installPanelTabset(md) {
  md.block.ruler.before(
    "fence",
    "panel_tabset",
    (state, startLine, endLine, silent) => {
      const start = state.bMarks[startLine] + state.tShift[startLine];
      if (state.src.slice(start, state.eMarks[startLine]).trim() !== "::: {.panel-tabset}") {
        return false;
      }
      if (silent) return true;

      const closeLine = findPanelCloseLine(state, startLine, endLine);
      if (closeLine === -1) return false;

      const lines = [];
      for (let i = startLine + 1; i < closeLine; i++) {
        lines.push(state.src.slice(state.bMarks[i], state.eMarks[i]));
      }
      const panels = parseTabsetPanels(lines);
      if (panels.length === 0) return false;

      state.line = closeLine + 1;
      const token = state.push("html_block", "", 0);
      token.content = renderTabsetHtml(panels, startLine, (src) =>
        md.render(src, state.env),
      );
      token.block = true;
      return true;
    },
  );
}

/** Merge extra `rel` attribute tokens into an HTML tag attribute string without duplicates. */
export function mergeRel(attrs, extraTokens) {
  const match = attrs.match(REL_RE);
  if (!match) return `${attrs} rel="${extraTokens.join(" ")}"`;
  const existing = match[2].split(/\s+/).filter(Boolean);
  const combined = [...new Set([...existing, ...extraTokens])].join(" ");
  return attrs.replace(REL_RE, ` rel="${combined}"`);
}

/** Describe a link destination for screen-reader context on generic link text. */
export function describeTarget(href, siteHost = SITE_HOST) {
  try {
    const u = new URL(href, `https://${siteHost}`);
    if (/\.pdf$/i.test(u.pathname)) return "PDF";
    if (u.hostname !== siteHost) return "external page";
    if (u.pathname === "/") return "home page";
    return "internal page";
  } catch {
    return /\.pdf$/i.test(href) ? "PDF" : "external page";
  }
}

/** Mark PDF links with a `(PDF)` suffix, so the format is known before following it; they open in place, like every link. */
export function markPdfLinks(html) {
  return String(html ?? "").replace(
    PDF_LINK_RE,
    (_match, before, href, after, text) => {
      const attrs = `${before}href="${href}"${after}`;

      const saysPdf = /\bpdf\b/i.test(
        extractHtmlText(text, { separateTags: true }),
      );
      const label = saysPdf ? "" : '<span class="link-format"> (PDF)</span>';
      return `<a${attrs}>${text}${label}</a>`;
    },
  );
}

/** Strip Markdown/HTML formatting into a single-escaped 300-character plain summary. */
export function plainText(value) {
  const markdown = String(value ?? "")
    .replace(/<https?:\/\/[^>\s]+>/gi, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`]/g, "");
  const text = extractHtmlText(markdown).replace(/\s+/g, " ").trim();
  return truncateAtWord(text, 300);
}

/** Return `abstract` or build a concise 300-character metadata fallback summary. */
export function orDescription(abstract, data) {
  if (abstract) return abstract;
  const parts = [`${data.title}.`];
  if (data.venue) parts.push(`Published in ${data.venue}.`);
  if (data.authors?.length) {
    parts.push(`Authors: ${data.authors.map((a) => a.name).join(", ")}.`);
  }
  if (data.tags?.length) parts.push(`Topics: ${data.tags.join(", ")}.`);
  return truncateAtWord(parts.join(" "), 300);
}
