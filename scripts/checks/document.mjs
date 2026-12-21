/**
 * Checks the document-level facts every page must get right.
 *
 * Accessibility tooling catches what a rule can express: contrast, labels,
 * names, roles. It does not catch the rest of what makes a page correct, which
 * is why this exists as a separate pass:
 *
 *   - one <h1>, and no skipped heading levels (screen readers navigate by level)
 *   - a <main> landmark, a skip link, a <html lang> (the three things that make
 *     a document navigable at all)
 *   - a canonical URL and a description, on every page and not just some: a
 *     canonical link present on a subset reads as a decision rather than an
 *     omission
 *   - intrinsic width/height on every <img> (an image without them is a layout
 *     shift the browser cannot reserve space for)
 *   - no double-escaped text, which is what a description looks like when it
 *     has been through two escaping passes
 *   - no empty links, and no link that opens a new tab or window: a link
 *     opens where the reader chooses (WCAG 3.2.5 AAA, technique G200)
 *   - no two links on a page with the same accessible name and different
 *     destinations: a link's text alone must say where it goes (WCAG 2.4.9
 *     AAA). axe and HTML_CodeSniffer do not test this one.
 *
 * Run: node scripts/checks/document.mjs dist
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  siteHtmlFiles,
  htmlText,
  parseTagAttrs,
  removeComments,
  removeScriptAndStyle,
} from "../../src/lib/html.mjs";

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain && !process.argv.slice(2).length) {
  console.error("usage: document.mjs <dir> [dir...]");
  process.exit(2);
}

/** The redirect stubs are deliberately minimal documents. */
const isStub = (html) => /http-equiv=["']refresh["']/i.test(html);

function checkHeadAndLang(doc, problems) {
  const htmlTag = doc.match(/<html\b[^>]*>/i)?.[0] ?? "";
  const lang = parseTagAttrs(htmlTag).get("lang") ?? null;
  if (!lang || !lang.trim()) problems.push("no lang on <html>");

  const metas = [...doc.matchAll(/<meta\b[^>]*>/gi)].map((m) => parseTagAttrs(m[0]));
  const links = [...doc.matchAll(/<link\b[^>]*>/gi)].map((m) => parseTagAttrs(m[0]));

  const isNoindex = metas.some(
    (attrs) =>
      (attrs.get("name") ?? "").toLowerCase() === "robots" &&
      /\bnoindex\b/i.test(attrs.get("content") ?? ""),
  );
  const hasCanonical = links.some(
    (attrs) =>
      /\bcanonical\b/i.test(attrs.get("rel") ?? "") &&
      /^https?:\/\/\S+/i.test(attrs.get("href") ?? ""),
  );
  if (!isNoindex && !hasCanonical) problems.push("no canonical URL");

  const hasDescription = metas.some(
    (attrs) =>
      (attrs.get("name") ?? "").toLowerCase() === "description" &&
      Boolean((attrs.get("content") ?? "").trim()),
  );
  if (!hasDescription) problems.push("no meta description");
}

function checkHeadings(doc, main, problems) {
  const docTitle = doc.match(/<title>([\s\S]*?)<\/title>/i);
  const h1 = main.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  if (docTitle && h1) {
    const norm = (value) =>
      htmlText(value)
        .replace(/\s+—\s+[^—]+$/, "")
        .replace(/[\s\u00a0]+/g, " ")
        .trim()
        .toLowerCase();
    if (norm(h1[1]) === norm(docTitle[1])) {
      problems.push(`<h1> "${norm(h1[1])}" repeats the <title>`);
    }
  }
  const headings = [...main.matchAll(/<h([1-6])[\s>]/gi)].map((m) => Number(m[1]));
  const h1s = headings.filter((level) => level === 1).length;
  if (h1s === 0) problems.push("no <h1> in <main>");
  if (h1s > 1) problems.push(`${h1s} <h1> elements in <main> (expected 1)`);

  let previous = 0;
  for (const level of headings) {
    if (previous && level > previous + 1) {
      problems.push(`heading level jumps from h${previous} to h${level}`);
      break;
    }
    previous = level;
  }
}

function checkImages(doc, problems) {
  for (const img of doc.matchAll(/<img\b[^>]*>/gi)) {
    const tag = img[0];
    const attrs = parseTagAttrs(tag);
    const w = Number(attrs.get("width") ?? "0");
    const h = Number(attrs.get("height") ?? "0");
    if (!(w > 0 && h > 0)) {
      problems.push(`<img> without intrinsic size: ${tag.slice(0, 80)}`);
    }
    if (!attrs.has("alt")) {
      problems.push(`<img> without alt: ${tag.slice(0, 80)}`);
    }
  }
}

function checkLedes(main, problems) {
  for (const lede of main.matchAll(
    /<p\b[^>]*class="[^"]*\bpage-header__lede\b[^"]*"[^>]*>([\s\S]*?)<\/p>/gi,
  )) {
    const text = htmlText(lede[1]).trim();
    if (text.length < 50 || !/[.?!]$/.test(text)) {
      problems.push(
        `short or unpunctuated .page-header__lede ("${text}") triggers WAVE's "possible heading" alert`,
      );
    }
  }
}

function checkLinks(doc, problems) {
  let hasSkipLink = false;
  let prevHref = null;
  let prevEnd = -1;
  const destinationsByName = new Map();

  for (const link of doc.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = parseTagAttrs(`<a${link[1]}>`);
    const href = attrs.get("href") ?? null;
    if (/\bskip-link\b/.test(attrs.get("class") ?? "")) hasSkipLink = true;

    const label = htmlText(link[2], { separateTags: true });
    if (href && /\.pdf(?:#[^"]*)?$/i.test(href) && !/\bpdf\b/i.test(label)) {
      problems.push(`PDF link whose text does not say PDF: "${label || "(empty)"}"`);
    }

    const hidden =
      attrs.get("aria-hidden") === "true" || attrs.get("tabindex") === "-1";
    const name = (attrs.get("aria-label") || htmlText(link[2]))
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    if (!hidden && name && href) {
      if (!destinationsByName.has(name)) destinationsByName.set(name, new Set());
      destinationsByName.get(name).add(href);
    }

    if (href === null) problems.push("anchor without href");
    else if (href === "") problems.push("empty href");

    const target = (attrs.get("target") ?? "").toLowerCase();
    if (target && target !== "_self") {
      problems.push(`link opens a new browsing context (target="${target}")`);
    }

    if (
      href &&
      href === prevHref &&
      prevEnd >= 0 &&
      doc.slice(prevEnd, link.index).trim() === ""
    ) {
      problems.push(`adjacent links to the same URL: "${href}"`);
    }
    prevHref = href;
    prevEnd = link.index + link[0].length;

    if (!label && !(attrs.get("aria-label") ?? "").trim()) {
      problems.push(`empty link text for href="${href ?? ""}"`);
    } else if (/^(?:visit|click here|read more|more|link)$/i.test(label)) {
      problems.push(`generic link text: "${label}"`);
    }
  }

  if (!hasSkipLink) problems.push("no skip link");
  for (const [name, hrefs] of destinationsByName) {
    if (hrefs.size > 1) {
      problems.push(
        `links named "${name}" lead to ${hrefs.size} different places (2.4.9)`,
      );
    }
  }
}

function checkIframes(doc, problems) {
  for (const frame of doc.matchAll(/<iframe\b[^>]*>/gi)) {
    const attrs = parseTagAttrs(frame[0]);
    if (!(attrs.get("title") ?? "").trim()) problems.push("<iframe> without title");
    if (!attrs.has("sandbox")) problems.push("<iframe> without sandbox");
  }
}

/** Validate document-level structure, accessibility, and escaping invariants on one HTML page. */
export function checkDocument(html) {
  const problems = [];
  const doc = removeComments(removeScriptAndStyle(html));

  checkHeadAndLang(doc, problems);
  const mainMatch = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(doc);
  if (!mainMatch) problems.push("no <main> landmark");
  const main = mainMatch ? mainMatch[1] : "";

  checkHeadings(doc, main, problems);
  // Escaped twice: the first pass turns `<`, the second turns `&`.
  for (const m of doc.matchAll(/&amp;(?:lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi)) {
    problems.push(`double-escaped text: ${m[0]}`);
  }
  checkImages(doc, problems);
  checkLedes(main, problems);
  checkLinks(doc, problems);
  checkIframes(doc, problems);
  return problems;
}

if (isMain) {
  const roots = process.argv.slice(2);
  let total = 0;

  for (const rawRoot of roots) {
    const root = rawRoot.replace(/\/+$/, "");
    let pages = 0;
    const failures = [];

    for (const page of siteHtmlFiles(root)) {
      const html = readFileSync(page, "utf-8");
      if (isStub(html)) continue;
      pages++;
      const problems = checkDocument(html);
      if (problems.length) {
        failures.push([page.slice(root.length) || "/", [...new Set(problems)]]);
      }
    }

    total += failures.reduce((sum, [, problems]) => sum + problems.length, 0);
    console.log(`${rawRoot}: ${pages} pages, ${failures.length} with problems`);
    for (const [name, problems] of failures.slice(0, 12)) {
      console.log(`  ${name}`);
      for (const problem of problems) console.log(`    - ${problem}`);
    }
    if (failures.length > 12)
      console.log(`  ... and ${failures.length - 12} more`);
  }

  process.exit(total ? 1 : 0);
}
