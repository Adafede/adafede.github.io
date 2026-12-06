/**
 * Fail if any tracked file contains an absolute path into a user's home
 * directory.
 *
 *   /Users/<name>/…      macOS
 *   C:\Users\<name>\…    Windows (backslashes or forward slashes)
 *   /home/<name>/…       Linux
 *
 * Run: node scripts/site/check-no-local-paths.mjs
 * Exits nonzero on any hit.
 */
import { readFileSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const PATTERNS = [
  { name: "macOS home", re: /(?<![\w.:])(\/Users\/[A-Za-z0-9._-]+\/?)/g },
  { name: "Windows home", re: /[A-Za-z]:(?:\\+|\/)Users(?:\\+|\/)[A-Za-z0-9._-]+/g },
  { name: "Linux home", re: /(?<![\w.:])(\/home\/[A-Za-z0-9._-]+\/?)/g },
];

/** Return `{ line, kind, text }` matches for any local home-directory paths in `text`. */
export function findLocalPaths(text) {
  const findings = [];
  for (const { name, re } of PATTERNS) {
    re.lastIndex = 0;
    for (const match of text.matchAll(re)) {
      const line = text.slice(0, match.index).split("\n").length;
      findings.push({ line, kind: name, text: match[0] });
    }
  }
  return findings;
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  /** `git ls-files -z` so paths with spaces survive the round trip. */
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf-8" })
    .split("\0")
    .filter(Boolean);

  const findings = [];
  const unreadable = [];
  let scanned = 0;

  for (const file of files) {
    const path = join(ROOT, file);
    let stat;
    try {
      stat = statSync(path);
    } catch (error) {
      unreadable.push(`${file}: ${error.message}`);
      continue;
    }
    if (!stat.isFile()) continue;
    if (stat.size > 4_000_000) {
      unreadable.push(`${file}: exceeds 4 MB scan limit (${stat.size} bytes)`);
      continue;
    }

    let buffer;
    try {
      buffer = readFileSync(path);
    } catch (error) {
      unreadable.push(`${file}: ${error.message}`);
      continue;
    }
    // A NUL in the first kilobyte means binary: lockfiles, caches, images.
    if (buffer.subarray(0, 1024).includes(0)) continue;
    const text = buffer.toString("utf-8");
    scanned += 1;
    for (const hit of findLocalPaths(text)) {
      findings.push({ file, ...hit });
    }
  }

  if (unreadable.length > 0) {
    console.error(`  local paths: ${unreadable.length} tracked file(s) could not be scanned:`);
    for (const msg of unreadable) console.error(`    - ${msg}`);
    process.exit(1);
  }

  if (findings.length === 0) {
    console.log(`  local paths: ${scanned} tracked file(s) scanned, none found.`);
    process.exit(0);
  }

  console.log(`  local paths: ${findings.length} absolute home path(s) in tracked files`);
  for (const f of findings) {
    console.log(`    - ${f.file}:${f.line}  [${f.kind}]  ${f.text}`);
  }
  console.log("  Replace with a repo-relative path, an env var, or `~`.");
  process.exit(1);
}
