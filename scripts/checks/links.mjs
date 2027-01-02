/**
 * Crawls a built site and reports internal links that resolve to nothing.
 *
 * External URLs are not fetched so checks stay deterministic and offline.
 *
 * Run: node scripts/checks/links.mjs dist
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  decodeEntities,
  isFile,
  removeComments,
  removeScriptAndStyle,
  resolveBuiltFile,
  siteHtmlFiles,
} from "../../src/lib/html.mjs";

const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

function collectIds(html) {
  const ids = new Set();
  for (const m of html.matchAll(/\bid="([^"]+)"/gi)) ids.add(decodeEntities(m[1]));
  for (const m of html.matchAll(/<a\b[^>]*\bname="([^"]+)"/gi)) {
    ids.add(decodeEntities(m[1]));
  }
  return ids;
}

function* extractTargets(html) {
  for (const match of html.matchAll(/\b(?:href|src)="([^"]+)"/gi)) yield match[1];
  for (const match of html.matchAll(/\b(?:srcset|imagesrcset)="([^"]+)"/gi)) {
    for (const candidate of match[1].split(",")) {
      const url = candidate.trim().split(/\s+/)[0];
      if (url) yield url;
    }
  }
}

function decodeFragment(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function recordDead(dead, from, href) {
  if (!dead.has(from)) dead.set(from, new Set());
  dead.get(from).add(href);
}

/** Check internal links and fragments across all HTML pages under `rawRoot`. */
export function checkLinks(rawRoot) {
  const root = rawRoot.replace(/\/+$/, "");
  const pages = siteHtmlFiles(root);
  const pageIds = new Map();
  for (const page of pages) {
    const rel = page.slice(root.length).replace(/\\/g, "/");
    const cleaned = removeComments(removeScriptAndStyle(readFileSync(page, "utf-8")));
    pageIds.set(rel, { html: cleaned, ids: collectIds(cleaned) });
  }

  const dead = new Map();
  const pathCache = new Map();
  for (const [rel, { html }] of pageIds) {
    const from = rel || "/";
    for (const href of extractTargets(html)) {
      const decoded = decodeEntities(href);
      if (EXTERNAL.test(decoded)) continue;

      let resolved;
      try {
        resolved = new URL(decoded, `https://site.local${from}`);
      } catch {
        recordDead(dead, from, href);
        continue;
      }

      let cached = pathCache.get(resolved.pathname);
      if (cached === undefined) {
        const built = resolveBuiltFile(root, resolved.pathname);
        cached = built
          ? {
              target: built.target,
              exists: pageIds.has(built.target) || isFile(built.filePath),
            }
          : null;
        pathCache.set(resolved.pathname, cached);
      }
      if (!cached || !cached.exists) {
        recordDead(dead, from, href);
        continue;
      }

      if (resolved.hash && pageIds.has(cached.target)) {
        const fragment = decodeFragment(resolved.hash.slice(1));
        if (fragment && !pageIds.get(cached.target).ids.has(fragment)) {
          recordDead(dead, from, href);
        }
      }
    }
  }
  return { pages: pages.length, dead };
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const roots = process.argv.slice(2);
  if (!roots.length) {
    console.error("usage: links.mjs <dir> [dir...]");
    process.exit(2);
  }

  let totalDead = 0;
  for (const rawRoot of roots) {
    const { pages, dead } = checkLinks(rawRoot);
    const broken = [...dead.values()].reduce((sum, links) => sum + links.size, 0);
    totalDead += broken;
    console.log(`${rawRoot}: ${pages} pages, ${broken} dead internal link(s)`);
    for (const [from, links] of dead) {
      const list = [...links];
      const shown = list.slice(0, 5).join(", ");
      const extra = list.length > 5 ? ` (+${list.length - 5} more)` : "";
      console.log(`  ${from} -> ${shown}${extra}`);
    }
  }
  process.exit(totalDead ? 1 : 0);
}
