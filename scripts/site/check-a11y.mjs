/**
 * Run pa11y-ci (axe + HTML_CodeSniffer, WCAG 2 AAA) over every built page.
 *
 * `.pa11yci.json` holds the settings; the URL list is not kept by hand. A
 * hand-kept list tested whichever pages someone remembered to add, so a new
 * page type could ship untested. Every `*.html` under `_eleventy_site/` is
 * collected here and checked on the server that is already running on
 * localhost:8080 (see README "check:a11y").
 *
 * Run: bun run check:a11y
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SITE = join(ROOT, "_eleventy_site");
const BASE = "http://localhost:8080";

/** A zero-delay redirect stub (`/blog.html` → `/posts.html`, …). */
const REDIRECT_STUB_RE = /<meta\s+http-equiv=["']refresh["']\s+content=["']0;/i;

/**
 * Every `.html` page under `dir`, as paths relative to it, sorted. Redirect
 * stubs are left out: pa11y follows them and audits the target, which is
 * collected on its own — or, for `/rss.html`, is the XML feed, not a page.
 */
export function htmlPages(dir) {
  const pages = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (
        entry.name.endsWith(".html") &&
        !REDIRECT_STUB_RE.test(readFileSync(path, "utf-8"))
      )
        pages.push(relative(dir, path).split(sep).join("/"));
    }
  };
  walk(dir);
  return pages.sort();
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!existsSync(join(SITE, "index.html"))) {
    console.error("Build first: _eleventy_site/index.html is missing");
    process.exit(2);
  }
  const config = JSON.parse(
    readFileSync(join(ROOT, ".pa11yci.json"), "utf-8"),
  );
  config.urls = htmlPages(SITE).map((page) => `${BASE}/${page}`);
  const dir = mkdtempSync(join(tmpdir(), "pa11y-"));
  try {
    const path = join(dir, "pa11yci.json");
    writeFileSync(path, JSON.stringify(config));
    console.log(`check:a11y: ${config.urls.length} page(s)`);
    const result = spawnSync(
      "bunx",
      ["pa11y-ci@4", "--config", path],
      { stdio: "inherit" },
    );
    process.exitCode = result.status ?? 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
