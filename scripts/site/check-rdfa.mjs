/**
 * Checks that the RDFa in a built site is internally consistent.
 *
 * Asserts that every prefixed term used on a page is declared in that page's
 * prefix list and conforms to known identifier grammars (Wikidata, ORCID, ROR).
 *
 * Run: node scripts/site/check-rdfa.mjs _eleventy_site
 */
import { readFileSync } from "node:fs";

import { siteHtmlFiles, removeComments, removeScriptAndStyle } from "./html.mjs";
import { extractCuries } from "../../src/lib/prefixes.mjs";

const roots = process.argv.slice(2);
if (!roots.length) {
  console.error("usage: check-rdfa.mjs <dir> [dir...]");
  process.exit(2);
}

/** Attributes whose value may contain prefixed terms. */
const RDFA_ATTRS = [
  "about",
  "resource",
  "property",
  "rel",
  "typeof",
  "datatype",
  "vocab",
];

const ATTR_RES = Object.fromEntries(
  RDFA_ATTRS.map((attr) => [
    attr,
    new RegExp(`\\b${attr}=(?:"([^"]*)"|'([^']*)')`, "i"),
  ]),
);

/** Expected local-part syntax for registry prefixes whose IDs have a fixed grammar. */
const LOCAL_PATTERNS = {
  wd: /^[QPML]\d+$/,
  wdt: /^P\d+$/,
  wdtn: /^P\d+$/,
  wdno: /^P\d+$/,
  p: /^P\d+$/,
  ps: /^P\d+$/,
  pq: /^P\d+$/,
  orcid: /^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/,
  ror: /^0[a-z0-9]{6}\d{2}$/,
};

const TAG_RE = /<(?:"[^"]*"|'[^']*'|[^>"'])+>/g;

let totalProblems = 0;

for (const rawRoot of roots) {
  const root = rawRoot.replace(/\/+$/, "");
  const pages = siteHtmlFiles(root);
  const problems = [];

  for (const page of pages) {
    const rawHtml = readFileSync(page, "utf-8");
    const html = removeComments(removeScriptAndStyle(rawHtml));
    const name = page.slice(root.length) || "/";

    const declared = new Set();
    for (const m of html.matchAll(/prefix="([^"]*)"/gi)) {
      for (const pair of m[1].matchAll(/([\w-]+):\s*(\S+)/g)) {
        declared.add(pair[1]);
      }
    }

    // Strip <head> before scanning elements so Open Graph / Twitter <meta> tags
    // are not mistaken for body RDFa, while body <meta>/<link> RDFa elements ARE validated.
    const bodyScope = html.replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, "");

    for (const m of bodyScope.matchAll(TAG_RE)) {
      const tag = m[0];
      for (const attr of RDFA_ATTRS) {
        const attrMatch = ATTR_RES[attr].exec(tag);
        const value = attrMatch ? (attrMatch[1] ?? attrMatch[2]) : "";
        if (!value) continue;
        for (const { term, prefix, local } of extractCuries(value)) {
          if (!declared.has(prefix)) {
            problems.push(
              `${name}: ${tag.slice(0, 90)}… uses undeclared prefix "${prefix}:"`,
            );
            break;
          }
          const pattern = LOCAL_PATTERNS[prefix];
          if (pattern && !pattern.test(local)) {
            problems.push(
              `${name}: ${tag.slice(0, 90)}… has malformed CURIE "${term}"`,
            );
            break;
          }
        }
      }
    }
  }

  const uniqueProblems = [...new Set(problems)];
  totalProblems += uniqueProblems.length;
  console.log(
    `${rawRoot}: ${pages.length} pages, ${uniqueProblems.length} RDFa problem(s)`,
  );
  for (const problem of uniqueProblems.slice(0, 20))
    console.log(`  ${problem}`);
  if (uniqueProblems.length > 20)
    console.log(`  ... and ${uniqueProblems.length - 20} more`);
}

process.exit(totalProblems ? 1 : 0);
