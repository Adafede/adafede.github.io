import {
  MONTH_NAMES,
  detex,
  inlineCitation,
  parseAuthors,
  referenceDoi,
  renderReference,
} from "./bib.mjs";
import { escapeHtml } from "./html.mjs";

/**
 * CiTO predicates are snake_case in post sources (`[@cites_as_data_source:key]`)
 * and camelCase in rendered `cito:*` RDFa properties and `[cito:…]` labels.
 */
const CITO_CANONICAL = {
  cites: "cites",
  cites_as_recommended_reading: "citesAsRecommendedReading",
  cites_as_data_source: "citesAsDataSource",
  cites_as_motivational_work: "citesAsMotivationalWork",
  uses_method_in: "usesMethodIn",
  uses_dataset: "usesDataset",
  obtains_background_from: "obtainsBackgroundFrom",
  is_supplemented_by: "isSupplementedBy",
  is_supplement_to: "isSupplementTo",
  is_continued_by: "isContinuedBy",
  agrees_with: "agreesWith",
  disagrees_with: "disagreesWith",
  has_version: "hasVersion",
  concludes: "concludes",
  criticizes: "criticizes",
  documents: "documents",
  discusses: "discusses",
  mentions: "mentions",
  refutes: "refutes",
  replicates: "replicates",
  retracts: "retracts",
  reviews: "reviews",
  corrects: "corrects",
  disputes: "disputes",
  extends: "extends",
  updates: "updates",
  continues: "continues",
  forks: "forks",
};

export const citoPredicate = (name) =>
  CITO_CANONICAL[String(name).toLowerCase()] ??
  String(name).replace(/_([a-z])/g, (_, c) => c.toUpperCase());

/**
 * Synthesize a self-citation entry for a post from its frontmatter metadata.
 */
export function selfCitation(fm) {
  if (!fm?.title || !fm?.doi || !fm?.pubDate) return null;
  const date = new Date(fm.pubDate);
  if (Number.isNaN(date.valueOf())) return null;

  const names = (fm.authors ?? []).map((a) => a?.name).filter(Boolean);
  const first = names[0] ?? "Adriano Rutz";
  const family = first.trim().split(/\s+/).pop().toLowerCase();

  return {
    key: `${family}${date.getUTCFullYear()}`,
    type: "article",
    fields: {
      author: names.join(" and "),
      year: String(date.getUTCFullYear()),
      month: `${MONTH_NAMES[date.getUTCMonth()]} ${date.getUTCDate()}`,
      title: String(fm.title),
      doi: String(fm.doi),
      url: `https://doi.org/${fm.doi}`,
    },
  };
}

/** Bijective base-26 alphabetic suffix (`0 -> a`, `25 -> z`, `26 -> aa`). */
export function yearSuffix(index) {
  let n = index;
  let out = "";
  do {
    out = String.fromCharCode(97 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/** CSL year disambiguation suffixes across the full author list and year. */
export function yearSuffixes(keys, entries) {
  const out = new Map();
  const groups = new Map();
  for (const key of keys) {
    const entry = entries.get(key);
    if (!entry) continue;
    const author = parseAuthors(entry.fields.author ?? "").join(";");
    const year = detex(entry.fields.year ?? "");
    if (!author || !year) continue;
    const group = `${author}|${year}`;
    groups.set(group, [...(groups.get(group) ?? []), key]);
  }
  for (const [, group] of groups) {
    if (group.length < 2) continue;
    const decorated = group.map((key) => ({
      key,
      title: detex(entries.get(key)?.fields.title ?? ""),
    }));
    decorated.sort((a, b) => a.title.localeCompare(b.title));
    for (let i = 0; i < decorated.length; i++) {
      out.set(decorated[i].key, yearSuffix(i));
    }
  }
  return out;
}

/**
 * Build rendered bibliography entries HTML and resolved citation lookup tables
 * for a document's cited keys and CiTO predicates.
 */
export function buildReferencesHtml(cited, bibEntries, frontmatter = {}) {
  const entries = new Map(bibEntries);
  const self = selfCitation(frontmatter);
  if (self) entries.set(self.key, self);

  const decoratedKeys = [...cited.keys()].map((key) => ({
    key,
    label: inlineCitation(entries.get(key)),
  }));
  decoratedKeys.sort((a, b) => a.label.localeCompare(b.label));
  const keys = decoratedKeys.map((item) => item.key);
  const suffixes = yearSuffixes(keys, entries);

  const html = keys
    .map((key) => {
      const predicates = [
        ...new Set([...(cited.get(key) ?? [])].map(citoPredicate)),
      ].sort();
      const resolved = entries.get(key) ?? { key, type: "misc", fields: {} };
      const entry = renderReference(resolved, suffixes.get(key) ?? "");
      const doi = detex(resolved.fields?.doi ?? "") || referenceDoi(entry);
      const doiAttr = doi
        ? ` resource="https://doi.org/${escapeHtml(doi)}"`
        : // No DOI: name the entry by its anchor, the IRI the in-text
          // citations already point at, instead of an unlinked blank node.
          ` resource="#ref-${escapeHtml(key)}"`;
      const citoProp = predicates.length
        ? ` property="${escapeHtml(predicates.map((p) => `cito:${p}`).join(" "))}"`
        : "";
      const cito = predicates.length
        ? `<span class="cito"> [cito:${escapeHtml(predicates.join(","))}]</span>`
        : "";
      return `<div class="csl-entry" id="ref-${escapeHtml(key)}" role="listitem"${citoProp} typeof="ScholarlyArticle"${doiAttr}>${entry}${cito}</div>`;
    })
    .join("");

  return { html, entries, suffixes };
}

/**
 * Extract structured `{ url, doi, cito? }` reference records from rendered
 * bibliography HTML, excluding the post's own DOI and deduplicating case-insensitively.
 */
export function extractReferencesList(bibliographyHtml, ownDoi = "") {
  const references = [];
  const seenDois = new Set();
  const normalizedOwn = String(ownDoi || "").toLowerCase();
  const entryRe = /<div class="csl-entry"[^>]*>([\s\S]*?)<\/div>/g;

  for (const match of String(bibliographyHtml ?? "").matchAll(entryRe)) {
    const entry = match[1];
    const doi = referenceDoi(entry);
    if (!doi) continue;
    const lowerDoi = doi.toLowerCase();
    if (lowerDoi === normalizedOwn || seenDois.has(lowerDoi)) continue;
    seenDois.add(lowerDoi);

    const ref = { url: `https://doi.org/${doi}`, doi };
    const cito = [];
    for (const c of entry.matchAll(/\[cito:([^\]]+)\]/g)) {
      for (const p of c[1].split(",")) {
        const t = p.trim();
        if (t && !cito.includes(t)) cito.push(t);
      }
    }
    if (cito.length) ref.cito = cito;
    references.push(ref);
  }
  return references;
}

/** Register inline `[@pred:key]` citation parsing and bibliography rendering on a markdown-it instance. */
export function installCitationPlugin(md, getBib) {
  md.inline.ruler.before("html_inline", "cito_citation", (state, silent) => {
    if (
      state.src.charCodeAt(state.pos) !== 0x5b /* [ */ ||
      state.src.charCodeAt(state.pos + 1) !== 0x40 /* @ */
    ) {
      return false;
    }
    const close = state.src.indexOf("]", state.pos + 2);
    if (close === -1) return false;
    const inner = state.src.slice(state.pos + 1, close);
    if (inner.includes("[")) return false;

    const items = inner
      .split(";")
      .map((part) => part.trim().replace(/^@/, ""))
      .filter(Boolean)
      .map((item) => {
        const colon = item.indexOf(":");
        const hasPredicate =
          colon > 0 && /^[a-z_]+$/i.test(item.slice(0, colon).trim());
        const predicate = hasPredicate ? item.slice(0, colon).trim() : null;
        const key = (hasPredicate ? item.slice(colon + 1) : item).trim();
        return { key, predicate };
      })
      .filter((item) => Boolean(item.key));

    if (!items.length) return false;

    if (!silent) {
      const token = state.push("cito_citation", "", 0);
      token.meta = items;
      state.env.cito ??= new Map();
      for (const item of items) {
        if (!state.env.cito.has(item.key)) state.env.cito.set(item.key, new Set());
        if (item.predicate) state.env.cito.get(item.key).add(item.predicate);
      }
    }

    state.pos = close + 1;
    return true;
  });

  md.renderer.rules.cito_citation = (tokens, idx, _opts, env) => {
    const entries = env?.bibEntries ?? getBib();
    const suffixes = env?.yearSuffixes;
    const byKey = new Map();
    for (const item of tokens[idx].meta) {
      if (!byKey.has(item.key)) byKey.set(item.key, new Set());
      if (item.predicate) byKey.get(item.key).add(citoPredicate(item.predicate));
    }
    const keys = [...byKey.keys()];
    const links = keys
      .map((key) => {
        const preds = byKey.get(key);
        const prop = preds.size
          ? [...preds].map((p) => `cito:${p}`).join(" ")
          : "cito:cites";
        const safeKey = escapeHtml(key);
        const label = escapeHtml(
          inlineCitation(entries.get(key), suffixes?.get(key) ?? ""),
        );
        return `<a href="#ref-${safeKey}" role="doc-biblioref" property="${escapeHtml(prop)}" resource="#ref-${safeKey}">${label}</a>`;
      })
      .join("; ");
    return `<span class="citation" data-cites="${escapeHtml(keys.join(" "))}">(${links})</span>`;
  };

  md.core.ruler.push("eleventy_references", (state) => {
    const cited = state.env.cito;
    if (!cited || !cited.size) return;

    const { html, entries, suffixes } = buildReferencesHtml(
      cited,
      getBib(),
      state.env.frontmatter ?? {},
    );
    state.env.bibEntries = entries;
    state.env.yearSuffixes = suffixes;
    state.env.references = html;
  });
}
