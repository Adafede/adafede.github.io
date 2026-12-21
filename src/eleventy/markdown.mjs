import markdownIt from "markdown-it";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseBib } from "../lib/bib.mjs";
import {
  extractReferencesList,
  installCitationPlugin,
} from "../lib/citations.mjs";
import {
  elementText,
  escapeHtml,
  firstElement,
  htmlText as extractHtmlText,
} from "../lib/html.mjs";
import {
  delimitedInlineRule,
  describeTarget,
  installPanelTabset,
  markPdfLinks,
} from "../lib/markdown.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BIB_PATH = join(ROOT, "content", "posts", "references.bib");

const GENERIC_LINK_TEXT =
  /^\s*(here|link|this|read more|more|visit|click here)\s*$/i;
const RESOURCE_LINK_TEXT =
  /^\s*(slides|recording|video|poster|workshop material|seminar announcement)\b/i;

let bib = new Map();
let bibStamp = null;

export const md = markdownIt({ html: true, linkify: false, typographer: false });
delimitedInlineRule(md, 0x5e, "^", "superscript", "sup");
delimitedInlineRule(md, 0x7e, "~", "subscript", "sub");

const inlineMd = markdownIt({
  html: false,
  linkify: true,
  typographer: false,
});
inlineMd.linkify.set({ fuzzyLink: false, fuzzyEmail: false });
delimitedInlineRule(inlineMd, 0x5e, "^", "superscript", "sup");
delimitedInlineRule(inlineMd, 0x7e, "~", "subscript", "sub");
// Warm up linkify's regex state machine at module load time.
inlineMd.renderInline("https://example.org");

installPanelTabset(md);
installCitationPlugin(md, () => bib);

const inlineMarkdownCache = new Map();
const renderedCache = new Map();

/** Reload the BibTeX map if modified and clear per-build Markdown caches. */
export function refreshMarkdown() {
  inlineMarkdownCache.clear();
  renderedCache.clear();
  if (existsSync(BIB_PATH)) {
    const { mtimeMs, size } = statSync(BIB_PATH);
    const stamp = `${mtimeMs}:${size}`;
    if (stamp !== bibStamp) {
      bib = parseBib(readFileSync(BIB_PATH, "utf-8"));
      bibStamp = stamp;
    }
  } else {
    bib = new Map();
    bibStamp = null;
  }
}

/** The text of a fragment of HTML, tags out. */
export function stripTags(html) {
  return extractHtmlText(html, { separateTags: true });
}

function firstParagraphText(html) {
  return elementText(html, "p");
}

function firstImageSrc(html) {
  return (
    firstElement(html, "img")?.attrs.find(({ name }) => name === "src")
      ?.value ?? ""
  );
}

/** Render inline Markdown, adding descriptive context to generic link labels. */
export function inlineMarkdown(value) {
  if (!value) return "";
  const key = String(value);
  if (inlineMarkdownCache.has(key)) return inlineMarkdownCache.get(key);
  const rendered = markPdfLinks(
    inlineMd
      .renderInline(key)
      .replace(/<a href="([^"]+)">([^<]*)<\/a>/g, (match, href, text) =>
        GENERIC_LINK_TEXT.test(text)
          ? `<a href="${href}">${text}<span class="visually-hidden"> (${describeTarget(href)})</span></a>`
          : match,
      ),
  );
  inlineMarkdownCache.set(key, rendered);
  return rendered;
}

/**
 * Give resource links in a listing's description the item they belong to:
 * aria-label "Slides (PDF) — Prior Knowledge as a Compass…". The visible text
 * stays the start of the name, so speech input still matches it (2.5.3). A
 * label, not hidden text: the description is also the item's RDFa
 * `description`, and hidden text would end up in that literal.
 */
export function linksInContext(html, context) {
  return String(html ?? "").replace(
    /<a\b([^>]*)>([\s\S]*?)<\/a>/g,
    (match, attrs, inner) => {
      const text = stripTags(inner).replace(/\s+/g, " ").trim();
      if (!RESOURCE_LINK_TEXT.test(text) || /\baria-label=/i.test(attrs))
        return match;
      const label = escapeHtml(`${text} — ${context}`);
      return `<a${attrs} aria-label="${label}">${inner}</a>`;
    },
  );
}

/** Render Markdown body with bibliography extraction and feed metadata. */
export function renderBody(body, frontmatter = {}) {
  if (!body) return { html: "", references: [], firstParagraph: "", image: "" };
  const cacheKey = `${frontmatter.doi ?? frontmatter.title ?? ""}\0${body}`;
  if (renderedCache.has(cacheKey)) return renderedCache.get(cacheKey);
  const env = { frontmatter };
  let html = markPdfLinks(md.render(body, env));

  if (env.references) {
    const block = `<div class="references csl-bib-body hanging-indent" id="refs" role="list" property="citation">${env.references}</div>`;
    const refHeadingRe = /<h2\b[^>]*>\s*References\s*<\/h2>/i;
    html = refHeadingRe.test(html)
      ? html.replace(refHeadingRe, (m) => `${m}\n${block}`)
      : `${html}\n${block}`;
  }

  const bibliography = env.references || "";
  const references = extractReferencesList(bibliography, frontmatter.doi);

  const result = {
    html,
    references,
    // The first paragraph, tags out. The Quarto feed used the first paragraph
    // as the item summary; the truncated page meta description is a page
    // concern, not a feed one, so the feed gets the whole paragraph.
    firstParagraph: firstParagraphText(html),
    // The first figure's source, absolutized by the feed builder.
    image: firstImageSrc(html),
  };
  renderedCache.set(cacheKey, result);
  return result;
}
