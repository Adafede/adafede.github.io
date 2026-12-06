import { htmlText as extractHtmlText } from "../../scripts/site/html.mjs";
import { escapeHtml } from "./bib.mjs";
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
 * Coerce a frontmatter date string or Date instance to a Date.
 *
 * Partial `YYYY-MM` dates become the first UTC day of that month; bare
 * `YYYY-MM-DD` dates pin to UTC midnight. Empty values default to now, while
 * unparsable strings return an invalid `Date` for callers to guard explicitly.
 */
export function toDate(value) {
  if (value instanceof Date) return value;
  const text = String(value ?? "").trim() || new Date().toISOString();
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

export function resolvePanelLang(label) {
  const lower = String(label ?? "")
    .trim()
    .toLowerCase();
  if (/^[a-z]{2}$/.test(lower)) return lower;
  return PANEL_LANGS[lower] ?? "";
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
      const max = state.eMarks[startLine];
      if (state.src.slice(start, max).trim() !== "::: {.panel-tabset}") {
        return false;
      }
      if (silent) return true;

      let nextLine = startLine;
      let depth = 1;
      let closed = false;
      while (nextLine + 1 < endLine) {
        nextLine++;
        const from = state.bMarks[nextLine] + state.tShift[nextLine];
        const to = state.eMarks[nextLine];
        const line = state.src.slice(from, to).trim();
        if (PANEL_CLOSE_RE.test(line)) {
          depth--;
          if (depth === 0) {
            closed = true;
            break;
          }
        } else if (PANEL_OPEN_RE.test(line)) {
          depth++;
        }
      }
      if (!closed) return false;

      const lines = [];
      for (let i = startLine + 1; i < nextLine; i++) {
        lines.push(state.src.slice(state.bMarks[i], state.eMarks[i]));
      }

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
      if (panels.length === 0) return false;

      const slug = (label) =>
        label
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "") || "panel";

      const html = [];
      html.push('<div class="tabset">');
      html.push('<fieldset class="tabset__tabs">');
      html.push('<legend class="tabset__legend">Language</legend>');
      panels.forEach((panel, index) => {
        const id = `tabset-${startLine}-${index + 1}-${slug(panel.label)}`;
        const lang = resolvePanelLang(panel.label);
        const langAttr = lang ? ` lang="${escapeHtml(lang)}"` : "";
        html.push(
          `<input class="tabset__radio tabset__radio--${index + 1}" type="radio" name="tabset-${startLine}" id="${id}"${index === 0 ? " checked" : ""}>`,
        );
        html.push(
          `<label class="tabset__tab tabset__tab--${index + 1}" for="${id}"${langAttr}>${escapeHtml(panel.label)}</label>`,
        );
      });
      html.push("</fieldset>");
      html.push('<div class="tabset__panels">');
      for (const [index, panel] of panels.entries()) {
        const lang = resolvePanelLang(panel.label);
        const langAttr = lang ? ` lang="${escapeHtml(lang)}"` : "";
        html.push(
          `<section class="tabset__panel tabset__panel--${index + 1}"${langAttr}>`,
        );
        html.push(md.render(panel.lines.join("\n"), state.env));
        html.push("</section>");
      }
      html.push("</div>");
      html.push("</div>");

      state.line = nextLine + 1;
      const token = state.push("html_block", "", 0);
      token.content = html.join("\n");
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

/** Annotate PDF anchor links with `rel="noopener noreferrer"`, `target="_blank"`, and a `(PDF)` suffix. */
export function markPdfLinks(html) {
  return String(html ?? "").replace(
    PDF_LINK_RE,
    (_match, before, href, after, text) => {
      const rawAttrs = `${before}href="${href}"${after}`;
      let attrs = mergeRel(rawAttrs, ["noopener", "noreferrer"]);
      if (!/\btarget=/i.test(attrs)) attrs += ' target="_blank"';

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
