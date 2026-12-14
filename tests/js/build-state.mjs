// Shared by tests that read generated output (`build/content/`, `dist/`).
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const CONTENT_SOURCES = [
  "content",
  "data",
  "scripts/build",
];

const SITE_SOURCES = [
  ...CONTENT_SOURCES,
  "src/site",
  "src/eleventy",
  "src/lib",
  "src/styles",
  "eleventy.config.mjs",
  "static",
];

function newestMtime(path) {
  if (!existsSync(path)) return 0;
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = 0;
  for (const entry of readdirSync(path)) {
    newest = Math.max(newest, newestMtime(join(path, entry)));
  }
  return newest;
}

function skipReason(marker, sources, command) {
  if (process.env.CI) return false;
  const markerPath = join(ROOT, marker);
  if (!existsSync(markerPath)) return `needs ${marker} (${command})`;
  const built = statSync(markerPath).mtimeMs;
  const stale = sources.find((source) => newestMtime(join(ROOT, source)) > built);
  return stale ? `${marker} is older than ${stale} (${command})` : false;
}

/** `skip` value for a test that reads `build/content/`. */
export const contentSkip = () =>
  skipReason("build/content/affiliations.json", CONTENT_SOURCES, "bun run sync:content");

/** `skip` value for a test that reads `dist/`. */
export const siteSkip = () =>
  skipReason(
    "dist/index.html",
    SITE_SOURCES,
    "bun run sync:content && bun run build:eleventy",
  );
