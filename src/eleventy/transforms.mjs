import { SITE_HOST, mergeRel } from "../lib/markdown.mjs";
import { pruneRdfaPrefixes } from "../lib/prefixes.mjs";
import { rdfaSafeRel } from "../lib/rdfaRel.mjs";

const EXTERNAL_LINK_RE = /<a\b([^>]*)>/gi;
const HREF_RE = /\bhref=(["'])([^"']*)\1/i;

/** Register HTML output transforms in dependency order. */
export function registerTransforms(eleventyConfig) {
  eleventyConfig.addTransform("externalLinks", (content, outputPath) => {
    if (!outputPath || !outputPath.endsWith(".html")) return content;
    return content.replace(EXTERNAL_LINK_RE, (tag, attrs) => {
      const hrefMatch = attrs.match(HREF_RE);
      if (!hrefMatch) return tag;
      const href = hrefMatch[2];
      if (!/^https?:\/\//i.test(href)) return tag;
      let url;
      try {
        url = new URL(href);
      } catch {
        return tag;
      }
      if (url.hostname === SITE_HOST) return tag;

      // `external`, the HTML link type for "not part of this site": it is
      // what the ↗ cue in src/styles/base.css hangs on. No `target`: a link opens where
      // the reader chooses (WCAG 3.2.5 AAA, technique G200), so there is no new
      // browsing context to guard with noopener either.
      return `<a${mergeRel(attrs, ["external"])}>`;
    });
  });

  // After externalLinks, which adds `rel="external"`: see src/lib/rdfaRel.mjs
  // for why link types need a `property`.
  eleventyConfig.addTransform("rdfaSafeRel", (content, outputPath) => {
    if (!outputPath || !outputPath.endsWith(".html")) return content;
    return rdfaSafeRel(content);
  });

  eleventyConfig.addTransform("pruneRdfaPrefixes", (content, outputPath) => {
    if (!outputPath || !outputPath.endsWith(".html")) return content;
    return pruneRdfaPrefixes(content);
  });
}
