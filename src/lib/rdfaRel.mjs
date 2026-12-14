/**
 * Keep HTML link types out of the RDFa graph.
 *
 * Under `vocab="https://schema.org/"` every bare `rel` token is a schema.org
 * property, so `<a rel="sameAs me external" href="https://orcid.org/…">` says
 * three things about the person: sameAs, and two properties that do not
 * exist, `schema:me` and `schema:external`. Browsers, IndieWeb tools and the
 * ↗ cue in the stylesheet need those tokens; the graph must not have them.
 *
 * HTML+RDFa 1.1, §3.1, processing step 7: when an element carries `@property`
 * as well as `@rel`, the `@rel` values that are plain terms (not CURIEs or
 * IRIs) are ignored. So the meaning moves to `property`, and `rel` stays as it
 * is for the browser:
 *
 *   rel="sameAs external"  →  property="sameAs" rel="sameAs external"
 *   rel="external"         →  property=""       rel="external"
 *
 * The empty `property` is the second case of the same rule: a link with no
 * meaning in the graph says so, rather than saying something false. Moving to
 * `property` also puts the children of the link back on the parent's subject:
 * under `rel`, a `<span property="name">` inside a ROR link named the ROR IRI
 * instead of the organization.
 */

/** `rel` tokens that are schema.org properties, and so carry meaning here. */
export const SCHEMA_REL_TOKENS = new Set(["sameAs", "url", "license"]);

const A_TAG_RE = /<a\b([^>]*)>/gi;
const REL_RE = /\srel=(["'])([^"']*)\1/i;
const PROPERTY_RE = /\sproperty=(["'])([^"']*)\1/i;

/**
 * Add the `property` that keeps a link's `rel` tokens out of the graph.
 *
 * Links whose `rel` is made only of schema.org properties (`rel="sameAs"`)
 * are left alone: they already say exactly what they mean. Inline `<svg>`
 * anchors are intentionally included because HTML+RDFa extracts `@rel`
 * inside inline SVG elements too.
 */
export function rdfaSafeRel(html) {
  return String(html).replace(A_TAG_RE, (tag, attrs) => {
    const rel = attrs.match(REL_RE);
    if (!rel) return tag;
    const tokens = rel[2].split(/\s+/).filter(Boolean);
    if (tokens.every((t) => SCHEMA_REL_TOKENS.has(t))) return tag;
    const meaning = tokens.filter((t) => SCHEMA_REL_TOKENS.has(t));
    const property = attrs.match(PROPERTY_RE);
    if (property) {
      const existing = property[2].split(/\s+/).filter(Boolean);
      const merged = [...new Set([...existing, ...meaning])].join(" ");
      return `<a${attrs.replace(PROPERTY_RE, ` property="${merged}"`)}>`;
    }
    return `<a property="${meaning.join(" ")}"${attrs}>`;
  });
}
