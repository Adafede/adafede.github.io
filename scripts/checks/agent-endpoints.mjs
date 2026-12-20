/**
 * Check the endpoints this site publishes *for other people's agents*.
 *
 * Three things are checked:
 *   1. every https://adafede.github.io/... URL in them resolves to a built file
 *   2. llm.txt stays a faithful alias of the canonical llms.txt
 *   3. ai-catalog.json, agent-skills/index.json and the SKILL.md files agree
 *      on their mutual URLs and on each skill's id and name
 *
 * Run: node scripts/checks/agent-endpoints.mjs            # strict
 *      node scripts/checks/agent-endpoints.mjs --if-built # skip if unbuilt
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const STATIC_DIR = join(ROOT, "static");
const args = process.argv.slice(2);
const ifBuilt = args.includes("--if-built");
const dirArg = args.find((a) => !a.startsWith("--"));
const SITE = resolve(ROOT, dirArg ?? "dist");
const ORIGIN = "https://adafede.github.io";
const HOST = `${ORIGIN}/`;

const problems = [];

const read = (path) => readFileSync(join(STATIC_DIR, path), "utf-8");
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const isFile = (path) => existsSync(path) && statSync(path).isFile();

/* ----------------------------------------------- 1. published URLs resolve --- */

const SOURCES = [
  "llm.txt",
  "llms.txt",
  "llms-full.txt",
  ".well-known/ai-catalog.json",
  ".well-known/api-catalog",
  ".well-known/ard.json",
  ".well-known/security.txt",
  ".well-known/agent-skills/index.json",
  ".well-known/agent-skills/site-navigation/SKILL.md",
];

/** Map a site-absolute URL onto the built file that serves it. */
function resolveBuiltFile(siteDir, url) {
  const clean = url.split(/[?#]/, 1)[0];
  let rel = clean === ORIGIN ? "" : clean.startsWith(HOST) ? clean.slice(HOST.length) : clean.replace(/^\//, "");
  try {
    rel = decodeURIComponent(rel);
  } catch {
    return null;
  }
  if (rel === "" || rel.endsWith("/")) return join(siteDir, rel, "index.html");
  const direct = join(siteDir, rel);
  if (isFile(direct)) return direct;
  if (!/\.[a-z0-9]+$/i.test(rel)) {
    const index = join(siteDir, rel, "index.html");
    if (isFile(index)) return index;
    return join(siteDir, `${rel}.html`);
  }
  return direct;
}

if (!existsSync(SITE) || readdirSync(SITE).length === 0) {
  const msg = `Build first: ${SITE} is missing or empty. Run \`bun run build:eleventy\` first.`;
  if (ifBuilt) {
    console.log(`  ${msg} Skipped (--if-built).`);
    process.exit(0);
  }
  console.error(msg);
  process.exit(2);
}

const URL_IN_SOURCE = new RegExp(
  `${escapeRegExp(ORIGIN)}(?:/[^\\s"'<>)\\]\`,]*)?`,
  "g",
);
const contents = new Map();

let checked = 0;
for (const source of SOURCES) {
  if (!existsSync(join(STATIC_DIR, source))) {
    problems.push(`static/${source}: missing`);
    continue;
  }
  const body = read(source);
  contents.set(source, body);
  const urls = [...body.matchAll(URL_IN_SOURCE)].map((m) =>
    m[0].replace(/[.,;:]+$/, ""),
  );
  for (const url of new Set(urls)) {
    checked += 1;
    const built = resolveBuiltFile(SITE, url);
    if (!built || !isFile(built)) {
      problems.push(`${source} advertises ${url} — not in the build`);
    }
  }
}

/* ------------------------------------------------- 2. llm.txt is an alias --- */

if (contents.has("llms.txt") && contents.has("llm.txt")) {
  const canonical = contents.get("llms.txt").split(/\r?\n/);
  const alias = contents.get("llm.txt").split(/\r?\n/);
  const maxLen = Math.max(canonical.length, alias.length);
  let drift = 0;
  for (let i = 0; i < maxLen; i++) {
    const isSummaryLine =
      canonical[i]?.startsWith("> ") && alias[i]?.startsWith("> ");
    if (!isSummaryLine && canonical[i] !== alias[i]) drift++;
  }
  if (drift) {
    problems.push(
      "llm.txt has drifted from llms.txt (it is declared an alias at llm.txt:4); " +
        `differing line(s): ${drift}`,
    );
  }
}

function parseJsonContent(path) {
  try {
    return JSON.parse(contents.get(path));
  } catch (err) {
    problems.push(`${path}: invalid JSON (${err.message})`);
    return null;
  }
}

/* ------------------------------------------- 2b. api-catalog linkset --- */

const API_CATALOG_PATH = ".well-known/api-catalog";
if (contents.has(API_CATALOG_PATH)) {
  const catalog = parseJsonContent(API_CATALOG_PATH);
  if (catalog !== null) {
    if (!Array.isArray(catalog?.linkset) || catalog.linkset.length === 0) {
      problems.push(`${API_CATALOG_PATH}: top-level "linkset" must be a non-empty array`);
    } else {
      for (const ctx of catalog.linkset) {
        if (typeof ctx?.anchor !== "string" || !ctx.anchor) {
          problems.push(`${API_CATALOG_PATH}: linkset entry missing string "anchor"`);
        }
        for (const [rel, targets] of Object.entries(ctx ?? {})) {
          if (rel === "anchor") continue;
          if (!Array.isArray(targets)) {
            problems.push(`${API_CATALOG_PATH}: relation "${rel}" must map to an array`);
            continue;
          }
          for (const target of targets) {
            if (typeof target?.href !== "string" || !target.href) {
              problems.push(`${API_CATALOG_PATH}: target under "${rel}" missing "href"`);
            }
            if ("rel" in (target ?? {})) {
              problems.push(`${API_CATALOG_PATH}: target under "${rel}" must not embed "rel" (RFC 9264)`);
            }
          }
        }
      }
    }
  }
}

/* --------------------------------------------- 3. the skill files agree --- */

const INDEX_PATH = ".well-known/agent-skills/index.json";
const CATALOG_PATH = ".well-known/ai-catalog.json";
if (contents.has(INDEX_PATH) && contents.has(CATALOG_PATH)) {
  const indexData = parseJsonContent(INDEX_PATH);
  const catalogData = parseJsonContent(CATALOG_PATH);
  const skills = indexData?.skills ?? [];
  const entries = catalogData?.entries ?? [];
  if (indexData !== null && catalogData !== null) {
    const entriesByUrl = new Map(entries.map((e) => [e.url, e]));

    for (const skill of skills) {
      if (!skill?.url?.startsWith(HOST)) {
        problems.push(`agent-skills/index.json skill ${skill?.id ?? "?"} has non-site url ${skill?.url}`);
        continue;
      }
      const relSkillPath = skill.url.slice(HOST.length);
      if (!existsSync(join(STATIC_DIR, relSkillPath))) {
        problems.push(`agent-skills/index.json points at ${skill.url}, which is missing from static/`);
      } else {
        const skillMd = read(relSkillPath);
        const nameRe = new RegExp(`^name:\\s*${escapeRegExp(skill.name)}\\s*$`, "m");
        if (!nameRe.test(skillMd)) {
          problems.push(
            `${relSkillPath} frontmatter does not carry the indexed name "${skill.name}"`,
          );
        }
      }
      const catalog = entriesByUrl.get(skill.url);
      if (!catalog) {
        problems.push(`ai-catalog.json is missing entry for ${skill.url}`);
      } else if (!catalog.identifier?.endsWith(`:${skill.id}`)) {
        problems.push(
          `ai-catalog.json identifier does not end with the indexed skill id "${skill.id}"`,
        );
      }
    }
  }
}

/* ----------------------------------------------------------------- report --- */

if (problems.length === 0) {
  console.log(`  agent endpoints: ${checked} advertised URL(s) resolve; llm.txt aligned; skill files agree.`);
  process.exit(0);
}
console.log(`  agent endpoints: ${problems.length} problem(s)`);
for (const problem of problems) console.log(`    - ${problem}`);
process.exit(1);
