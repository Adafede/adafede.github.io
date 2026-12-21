/**
 * Check the endpoints this site publishes for other agents.
 *
 * Verifies:
 *   1. every https://adafede.github.io/... URL in them resolves to a built file
 *   2. llm.txt stays aligned with canonical llms.txt
 *   3. ai-catalog.json, agent-skills/index.json, and SKILL.md agree
 *
 * Run: node scripts/checks/agent-endpoints.mjs            # strict
 *      node scripts/checks/agent-endpoints.mjs --if-built # skip if unbuilt
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isFile, resolveBuiltFile } from "../../src/lib/html.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const STATIC_DIR = join(ROOT, "static");
const ORIGIN = "https://adafede.github.io";
const HOST = `${ORIGIN}/`;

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

const API_CATALOG_PATH = ".well-known/api-catalog";
const INDEX_PATH = ".well-known/agent-skills/index.json";
const CATALOG_PATH = ".well-known/ai-catalog.json";

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const readStatic = (path) => readFileSync(join(STATIC_DIR, path), "utf-8");

const URL_IN_SOURCE = new RegExp(
  `${escapeRegExp(ORIGIN)}(?:/[^\\s"'<>)\\]\`,]*)?`,
  "g",
);

function parseJsonContent(contents, path, problems) {
  try {
    return JSON.parse(contents.get(path));
  } catch (err) {
    problems.push(`${path}: invalid JSON (${err.message})`);
    return null;
  }
}

function checkAdvertisedUrls(siteDir, contents, problems) {
  let checked = 0;
  for (const source of SOURCES) {
    if (!existsSync(join(STATIC_DIR, source))) {
      problems.push(`static/${source}: missing`);
      continue;
    }
    const body = readStatic(source);
    contents.set(source, body);
    const urls = [...body.matchAll(URL_IN_SOURCE)].map((m) =>
      m[0].replace(/[.,;:]+$/, ""),
    );
    for (const url of new Set(urls)) {
      checked += 1;
      const pathname =
        url === ORIGIN ? "/" : url.startsWith(HOST) ? url.slice(ORIGIN.length) : url;
      const built = resolveBuiltFile(siteDir, pathname);
      if (!built || !isFile(built.filePath)) {
        problems.push(`${source} advertises ${url} — not in the build`);
      }
    }
  }
  return checked;
}

function checkLlmAlias(contents, problems) {
  if (!contents.has("llms.txt") || !contents.has("llm.txt")) return;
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

function checkApiCatalog(contents, problems) {
  if (!contents.has(API_CATALOG_PATH)) return;
  const catalog = parseJsonContent(contents, API_CATALOG_PATH, problems);
  if (catalog === null) return;
  if (!Array.isArray(catalog?.linkset) || catalog.linkset.length === 0) {
    problems.push(`${API_CATALOG_PATH}: top-level "linkset" must be a non-empty array`);
    return;
  }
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
          problems.push(
            `${API_CATALOG_PATH}: target under "${rel}" must not embed "rel" (RFC 9264)`,
          );
        }
      }
    }
  }
}

function checkSkillCatalog(contents, problems) {
  if (!contents.has(INDEX_PATH) || !contents.has(CATALOG_PATH)) return;
  const indexData = parseJsonContent(contents, INDEX_PATH, problems);
  const catalogData = parseJsonContent(contents, CATALOG_PATH, problems);
  if (indexData === null || catalogData === null) return;

  const entriesByUrl = new Map((catalogData.entries ?? []).map((e) => [e.url, e]));
  for (const skill of indexData.skills ?? []) {
    if (!skill?.url?.startsWith(HOST)) {
      problems.push(
        `agent-skills/index.json skill ${skill?.id ?? "?"} has non-site url ${skill?.url}`,
      );
      continue;
    }
    const relSkillPath = skill.url.slice(HOST.length);
    if (!existsSync(join(STATIC_DIR, relSkillPath))) {
      problems.push(
        `agent-skills/index.json points at ${skill.url}, which is missing from static/`,
      );
    } else {
      const nameRe = new RegExp(`^name:\\s*${escapeRegExp(skill.name)}\\s*$`, "m");
      if (!nameRe.test(readStatic(relSkillPath))) {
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

/** Validate published agent endpoint files against the built output at `siteDir`. */
export function checkAgentEndpoints(siteDir) {
  const contents = new Map();
  const problems = [];
  const checked = checkAdvertisedUrls(siteDir, contents, problems);
  checkLlmAlias(contents, problems);
  checkApiCatalog(contents, problems);
  checkSkillCatalog(contents, problems);
  return { checked, problems };
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const args = process.argv.slice(2);
  const ifBuilt = args.includes("--if-built");
  const dirArg = args.find((a) => !a.startsWith("--"));
  const siteDir = resolve(ROOT, dirArg ?? "dist");

  if (!existsSync(siteDir) || readdirSync(siteDir).length === 0) {
    const msg = `Build first: ${siteDir} is missing or empty. Run \`bun run build:eleventy\` first.`;
    if (ifBuilt) {
      console.log(`  ${msg} Skipped (--if-built).`);
      process.exit(0);
    }
    console.error(msg);
    process.exit(2);
  }

  const { checked, problems } = checkAgentEndpoints(siteDir);
  if (problems.length === 0) {
    console.log(
      `  agent endpoints: ${checked} advertised URL(s) resolve; llm.txt aligned; skill files agree.`,
    );
    process.exit(0);
  }
  console.log(`  agent endpoints: ${problems.length} problem(s)`);
  for (const problem of problems) console.log(`    - ${problem}`);
  process.exit(1);
}
