/**
 * Checks that the RDFa in a built site is internally consistent.
 *
 * Asserts that every prefixed term used on a page is declared in that page's
 * prefix list and conforms to known identifier grammars (Wikidata, ORCID, ROR).
 *
 * Run: node scripts/checks/rdfa.mjs dist
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  removeComments,
  removeScriptAndStyle,
  siteHtmlFiles,
} from "../../src/lib/html.mjs";
import { extractCuries } from "../../src/lib/prefixes.mjs";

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

/** Check RDFa prefix declarations and CURIE syntax for all HTML pages under `rawRoot`. */
export function checkRdfa(rawRoot) {
  const root = rawRoot.replace(/\/+$/, "");
  const pages = siteHtmlFiles(root);
  const problems = [];

  for (const page of pages) {
    const html = removeComments(removeScriptAndStyle(readFileSync(page, "utf-8")));
    const name = page.slice(root.length) || "/";

    const declared = new Set();
    for (const m of html.matchAll(/prefix="([^"]*)"/gi)) {
      for (const pair of m[1].matchAll(/([\w-]+):\s*(\S+)/g)) declared.add(pair[1]);
    }

    // Strip <head> so Open Graph / Twitter <meta> tags are ignored while body RDFa is checked.
    const bodyScope = html.replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, "");
    for (const m of bodyScope.matchAll(TAG_RE)) {
      const tag = m[0];
      if (!tag.includes(":")) continue;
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

  return { pages: pages.length, problems: [...new Set(problems)] };
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const roots = process.argv.slice(2);
  if (!roots.length) {
    console.error("usage: rdfa.mjs <dir> [dir...]");
    process.exit(2);
  }

  let totalProblems = 0;
  for (const rawRoot of roots) {
    const { pages, problems } = checkRdfa(rawRoot);
    totalProblems += problems.length;
    console.log(`${rawRoot}: ${pages} pages, ${problems.length} RDFa problem(s)`);
    for (const problem of problems.slice(0, 20)) console.log(`  ${problem}`);
    if (problems.length > 20) console.log(`  ... and ${problems.length - 20} more`);
  }
  process.exit(totalProblems ? 1 : 0);
}
