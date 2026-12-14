/**
 * RDFa prefix table.
 *
 * Maintained alongside content/_filters/expand-prefixes.lua so posts can write
 * `about="wd:Q12345"` instead of repeating the Wikidata namespace.
 *
 * `xsd` and `article` are the additions. schema.org dates are written
 * `datatype="xsd:date"`, and neither the Quarto prefix table nor this one
 * declared it, so those literals did not resolve. Kept here rather than in the
 * Quarto source so the two builds stay comparable while the comparison runs.
 */
export const PREFIXES = {
  wd: "http://www.wikidata.org/entity/",
  wdt: "http://www.wikidata.org/prop/direct/",
  wdtn: "http://www.wikidata.org/prop/direct-normalized/",
  wdno: "http://www.wikidata.org/prop/novalue/",
  wds: "http://www.wikidata.org/entity/statement/",
  p: "http://www.wikidata.org/prop/",
  ps: "http://www.wikidata.org/prop/statement/",
  pq: "http://www.wikidata.org/prop/qualifier/",
  schema: "https://schema.org/",
  rdfs: "http://www.w3.org/2000/01/rdf-schema#",
  rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
  dcterms: "http://purl.org/dc/terms/",
  dc: "http://purl.org/dc/elements/1.1/",
  foaf: "http://xmlns.com/foaf/0.1/",
  skos: "http://www.w3.org/2004/02/skos/core#",
  owl: "http://www.w3.org/2002/07/owl#",
  bibo: "http://purl.org/ontology/bibo/",
  dbo: "http://dbpedia.org/ontology/",
  dbr: "http://dbpedia.org/resource/",
  cc: "http://creativecommons.org/ns#",
  cito: "http://purl.org/spar/cito/",
  orcid: "https://orcid.org/",
  ror: "https://ror.org/",
  viaf: "http://viaf.org/viaf/",
  xsd: "http://www.w3.org/2001/XMLSchema#",
  // Open Graph's article namespace. `og:` is in the RDFa initial context and
  // needs no declaration; `article:` is not, so without this
  // `article:published_time` parsed as the IRI <article:published_time>.
  article: "http://ogp.me/ns/article#",
};

const RDFA_ATTRS = [
  "about",
  "resource",
  "property",
  "rel",
  "typeof",
  "datatype",
];

export const RDFA_BARE_TERMS = new Set([
  "a",
  "describedby",
  "label",
  "title",
  "type",
  "value",
  "xml:lang",
  "role",
]);

export const RDFA_IRI_RE = /^(?:[a-z][a-z0-9+.-]*:\/\/|(?:mailto|tel|urn|data|javascript|about):)/i;
const SCRIPT_OR_STYLE_RE = /<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const HTML_OPEN_TAG_RE = /<html\b((?:[^>"']|"[^"]*"|'[^']*')*)>/i;
const TAG_RE = /<[a-zA-Z][\w:-]*(?:\s+(?:[^<>"']|"[^"]*"|'[^']*')*)?>/g;

const HTML_PREFIX_ATTR_RE = /\bprefix=(?:"[^"]*"|'[^']*')/i;
const HTML_PREFIX_ATTR_WS_RE = /\s+\bprefix=(?:"[^"]*"|'[^']*')/i;
const HEAD_SCOPE_RE = /<head\b[^>]*>([\s\S]*?)<\/head>/i;
const HEAD_STRIP_RE = /<head\b[^>]*>[\s\S]*?<\/head>/gi;
const META_PROPERTY_RE = /<meta\b[^>]*\bproperty=(?:"([^"]*)"|'([^']*)')/gi;
const RDFA_ATTR_PATTERNS = RDFA_ATTRS.map(
  (attr) => new RegExp(`\\b${attr}=(?:"([^"]*)"|'([^']*)')`, "i"),
);

/** Yield `{ term, prefix, local }` for each prefixed CURIE token in an RDFa attribute value. */
export function* extractCuries(value) {
  for (const term of String(value ?? "").split(/\s+/)) {
    if (!term || RDFA_BARE_TERMS.has(term) || !term.includes(":")) continue;
    if (RDFA_IRI_RE.test(term)) continue;
    const colon = term.indexOf(":");
    yield { term, prefix: term.slice(0, colon), local: term.slice(colon + 1) };
  }
}

function stripNonContent(html) {
  let cleaned = String(html ?? "");
  let previous;
  do {
    previous = cleaned;
    cleaned = cleaned.replace(SCRIPT_OR_STYLE_RE, "");
  } while (cleaned !== previous);
  do {
    previous = cleaned;
    cleaned = cleaned.replace(HTML_COMMENT_RE, "");
  } while (cleaned !== previous);
  return cleaned;
}

/**
 * Rewrite `<html ... prefix="...">` on a built HTML document so it declares only
 * the RDFa prefixes actually referenced by CURIEs on that page.
 */
export function pruneRdfaPrefixes(html, prefixes = PREFIXES) {
  const htmlMatch = HTML_OPEN_TAG_RE.exec(html);
  if (!htmlMatch || !HTML_PREFIX_ATTR_RE.test(htmlMatch[0])) {
    return html;
  }

  const cleaned = stripNonContent(html);
  const used = new Set();
  const addTerms = (value) => {
    for (const { prefix } of extractCuries(value)) {
      if (Object.hasOwn(prefixes, prefix)) used.add(prefix);
    }
  };

  const headMatch = HEAD_SCOPE_RE.exec(cleaned);
  if (headMatch) {
    for (const meta of headMatch[1].matchAll(META_PROPERTY_RE)) {
      addTerms(meta[1] ?? meta[2] ?? "");
    }
  }

  const bodyScope = cleaned.replace(HEAD_STRIP_RE, "");
  for (const m of bodyScope.matchAll(TAG_RE)) {
    const tag = m[0];
    if (/^<link\b/i.test(tag)) continue;
    for (const pattern of RDFA_ATTR_PATTERNS) {
      const match = tag.match(pattern);
      const value = match?.[1] ?? match?.[2];
      if (value) addTerms(value);
    }
  }

  const usedEntries = Object.entries(prefixes).filter(([prefix]) =>
    used.has(prefix),
  );
  const updatedHtmlTag = usedEntries.length
    ? htmlMatch[0].replace(
        HTML_PREFIX_ATTR_RE,
        `prefix="${usedEntries.map(([prefix, iri]) => `${prefix}: ${iri}`).join(" ")}"`,
      )
    : htmlMatch[0].replace(HTML_PREFIX_ATTR_WS_RE, "");

  return (
    html.slice(0, htmlMatch.index) +
    updatedHtmlTag +
    html.slice(htmlMatch.index + htmlMatch[0].length)
  );
}
