/**
 * Fail if AGENTS.md or README.md names a command or a path that does not exist.
 *
 * Extracts every executable reference and repo path and checks them against:
 *
 *   - `bun run <name>`  -> script in package.json
 *   - `uv run <tool>`   -> declared dependency or dependency group in pyproject.toml
 *   - `node <path>`     -> file on disk
 *   - backticked paths  -> file/directory on disk or gitignored generated output
 *
 * Uses Node built-ins only (`node:fs`, `node:child_process`, `node:path`,
 * `node:url`) so it runs in pre-commit and CI without external packages.
 *
 * Run: node scripts/site/check-agent-docs.mjs                       # AGENTS.md
 *      node scripts/site/check-agent-docs.mjs AGENTS.md README.md   # several
 */
import { readFileSync, existsSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { basename, dirname, join, resolve } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function loadDocContext() {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf-8"));
  const pyproject = readFileSync(join(ROOT, "pyproject.toml"), "utf-8");
  const trackedBasenames = new Set(
    execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf-8" })
      .split("\0")
      .filter(Boolean)
      .map((p) => basename(p)),
  );
  return {
    scripts: pkg.scripts ?? {},
    declaredUvDeps: parseDeclaredUvDeps(pyproject),
    trackedBasenames,
  };
}

/** Extract declared package names from `[project].dependencies` and `[dependency-groups]`. */
export function parseDeclaredUvDeps(toml) {
  const declared = new Set();
  const blockRe =
    /(?:^dependencies\s*=\s*\[([\s\S]*?)\]|^\[dependency-groups\][\s\S]*?(?=\r?\n\[|$(?![\s\S])))/gm;
  for (const block of toml.matchAll(blockRe)) {
    for (const item of block[0].matchAll(/"([A-Za-z0-9._-]+)(?:\[[^\]]+\])?(?:[\s<>=!~;,]|")/g)) {
      declared.add(item[1].toLowerCase());
    }
  }
  return declared;
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const targets = process.argv.slice(2);
  if (!targets.length) targets.push("AGENTS.md");
  const context = loadDocContext();
  let failed = 0;
  for (const target of targets) failed += checkDoc(target, context);
  process.exit(failed ? 1 : 0);
}

/** Report every unresolved command or path in one file; 1 if any, else 0. */
export function checkDoc(target, context = loadDocContext()) {
  const { scripts, declaredUvDeps, trackedBasenames } = context;
  const doc = join(ROOT, target);

  if (!existsSync(doc)) {
    console.error(`${target}: no such file`);
    return 1;
  }

  const text = readFileSync(doc, "utf-8");
  const problems = [];

  /* ---------------------------------------------------------------- bun run --- */

  const scriptNames = new Set();
  for (const match of text.matchAll(/bun run ([\w:-]+)/g)) scriptNames.add(match[1]);
  for (const name of [...scriptNames].sort()) {
    if (!(name in scripts)) {
      problems.push(`\`bun run ${name}\` — no such script in package.json`);
    }
  }

  /* ----------------------------------------------------------------- uv run --- */

  const uvNames = new Set();
  for (const match of text.matchAll(
    /uv run (?:-(?:q|v)\s+|--quiet\s+)*(?!--with(?:=|\s))([a-z][\w-]*)/g,
  )) {
    uvNames.add(match[1]);
  }
  for (const name of [...uvNames].sort()) {
    if (name === "python" || name === "python3") continue;
    if (!declaredUvDeps.has(name.toLowerCase())) {
      problems.push(
        `\`uv run ${name}\` — not a declared dependency; it only works if ` +
          `${name} happens to be on PATH. Use \`uv run --with ${name} ${name}\`.`,
      );
    }
  }

  /* ------------------------------------------------------------ node <path> --- */

  for (const match of text.matchAll(
    /node\s+(?:--test\s+)?([\w./-]+\.(?:mjs|js))/g,
  )) {
    if (!existsSync(join(ROOT, match[1]))) {
      problems.push(`\`node ${match[1]}\` — no such file`);
    }
  }

  /* ------------------------------------------------- backticked repo paths --- */

  const IGNORED = /[<>*?|(){}]/;
  const seenPaths = new Set();
  const missingPaths = [];

  for (const match of text.matchAll(/`([\w./@-]+)`/g)) {
    const candidate = match[1];
    if (IGNORED.test(candidate) || candidate.includes("…") || seenPaths.has(candidate))
      continue;
    seenPaths.add(candidate);
    const hasSlash = candidate.includes("/");
    if (hasSlash) {
      if (!candidate.replace(/\/$/, "").includes("/")) continue;
      if (!/\.[a-z0-9]{1,5}$/i.test(candidate) && !candidate.endsWith("/")) {
        if (!existsSync(join(ROOT, candidate))) continue;
      }
      if (!existsSync(join(ROOT, candidate))) {
        missingPaths.push(candidate);
      }
      continue;
    }
    const namedFile =
      /^[A-Za-z0-9][\w.-]*\.(?:md|mjs|js|py|yml|yaml|toml|json|txt|css|njk|qmd|bib|lua|tex|csl|lock)$/i.test(
        candidate,
      );
    if (!namedFile) continue;
    if (!existsSync(join(ROOT, candidate)) && !trackedBasenames.has(candidate)) {
      missingPaths.push(candidate);
    }
  }

  if (missingPaths.length > 0) {
    const ignored = new Set();
    const check = spawnSync("git", ["check-ignore", "--stdin", "-z"], {
      cwd: ROOT,
      input: missingPaths.join("\0"),
      encoding: "utf-8",
    });
    for (const p of (check.stdout ?? "").split("\0")) {
      if (p) ignored.add(p);
    }
    for (const path of missingPaths) {
      if (!ignored.has(path)) {
        problems.push(
          `\`${path}\` — referenced in the map, but neither on disk nor gitignored`,
        );
      }
    }
  }

  /* ----------------------------------------------------------------- report --- */

  if (problems.length === 0) {
    console.log(`  ${target}: every command and path resolves.`);
    return 0;
  }

  console.log(`  ${target}: ${problems.length} unresolved reference(s)`);
  for (const problem of problems) console.log(`    - ${problem}`);
  return 1;
}
