/**
 * Eleventy configuration.
 *
 *   Quarto   -> _site/           (system of record for content)
 *   Eleventy -> _eleventy_site/  (the candidate replacement)
 *
 * Both consume the same generated Markdown and JSON under src/content/, so the
 * content pipeline is shared and only the templating differs. That is what makes
 * the parallel comparison useful: a difference in output is a difference between
 * the pipelines, not between two sets of content.
 *
 * Eleventy has no component model, so reusable markup is Nunjucks includes and
 * data files here.
 */
import markdownIt from "markdown-it";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  elementText,
  firstElement,
  htmlText as extractHtmlText,
} from "./scripts/site/html.mjs";
import { escapeHtml, parseBib } from "./src/lib/bib.mjs";
import {
  extractReferencesList,
  installCitationPlugin,
} from "./src/lib/citations.mjs";
import {
  obfuscateEmailHtml,
  obfuscateMailto,
  spellEmail,
} from "./src/lib/email.mjs";
import siteContent, { resetSiteContent } from "./src/eleventy/_data/sitecontent.js";
import { buildJsonFeed } from "./src/lib/jsonFeed.mjs";
import {
  SITE_HOST,
  cssAttrEscape,
  delimitedInlineRule,
  describeTarget,
  formatYear,
  installPanelTabset,
  isoDate,
  markPdfLinks,
  mergeRel,
  monthDay,
  orDescription,
  plainText,
  readableDate,
  toDate,
  toRfc822,
} from "./src/lib/markdown.mjs";
import { pruneRdfaPrefixes } from "./src/lib/prefixes.mjs";
import { rdfaSafeRel } from "./src/lib/rdfaRel.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
const BIB_PATH = fileURLToPath(new URL("./posts/references.bib", import.meta.url));

let bib = new Map();
let bibStamp = null;

const md = markdownIt({ html: true, linkify: false, typographer: false });
delimitedInlineRule(md, 0x5e, "^", "superscript", "sup");
delimitedInlineRule(md, 0x7e, "~", "subscript", "sub");

const inlineMd = markdownIt({
  html: false,
  linkify: true,
  typographer: false,
});
inlineMd.linkify.set({ fuzzyLink: false, fuzzyEmail: false });
delimitedInlineRule(inlineMd, 0x5e, "^", "superscript", "sup");
delimitedInlineRule(inlineMd, 0x7e, "~", "subscript", "sub");
// Warm up linkify's regex state machine at module load time.
inlineMd.renderInline("https://example.org");

const rawIncludeCache = new Map();

installPanelTabset(md);
installCitationPlugin(md, () => bib);

export default function (eleventyConfig) {
  eleventyConfig.setQuietMode(true);
  let affiliationsMap = new Map();
  let artworkManifest = {};
  let artworkThumbnails = {};
  let artworkSizes = {};
  let artworkSrcsets = {};

  const inlineMarkdownCache = new Map();
  const renderedCache = new Map();
  const plainTextCache = new Map();

  const readArtworkManifest = (name) => {
    const path = join(ROOT, "public", "images", "artwork", name);
    if (!existsSync(path)) return {};
    // Missing is normal before fetch-artwork has run. Corrupt is not: falling
    // back to {} silently served original URLs and 576x576 sizes everywhere.
    try {
      return JSON.parse(readFileSync(path, "utf-8"));
    } catch (error) {
      throw new Error(`${path}: unreadable artwork manifest`, { cause: error });
    }
  };

  const refreshState = () => {
    resetSiteContent();
    rawIncludeCache.clear();
    inlineMarkdownCache.clear();
    renderedCache.clear();
    plainTextCache.clear();
    if (existsSync(BIB_PATH)) {
      const { mtimeMs, size } = statSync(BIB_PATH);
      const stamp = `${mtimeMs}:${size}`;
      if (stamp !== bibStamp) {
        bib = parseBib(readFileSync(BIB_PATH, "utf-8"));
        bibStamp = stamp;
      }
    } else {
      bib = new Map();
      bibStamp = null;
    }
    affiliationsMap = new Map(
      siteContent()
        .affiliations()
        .map((a) => [a.id, a]),
    );
    artworkManifest = readArtworkManifest("manifest.json");
    artworkThumbnails = readArtworkManifest("thumbnails.json");
    artworkSizes = readArtworkManifest("sizes.json");
    artworkSrcsets = readArtworkManifest("srcsets.json");
  };
  refreshState();
  eleventyConfig.on("eleventy.before", refreshState);

  // --- assets --------------------------------------------------------
  eleventyConfig.addPassthroughCopy({
    "build/eleventy/styles.css": "styles.css",
  });
  eleventyConfig.addPassthroughCopy({ "src/eleventy/static": "." });
  eleventyConfig.addPassthroughCopy({ public: "." });

  // Root-level resources that Quarto handles via `resources:` in _quarto.yml.
  // Eleventy needs explicit passthrough copies for each.
  eleventyConfig.addPassthroughCopy({ ".well-known": ".well-known" });
  eleventyConfig.addPassthroughCopy({ images: "images" });
  eleventyConfig.addPassthroughCopy("robots.txt");
  eleventyConfig.addPassthroughCopy("_headers");
  eleventyConfig.addPassthroughCopy("humans.txt");
  eleventyConfig.addPassthroughCopy("llm.txt");
  eleventyConfig.addPassthroughCopy("llms.txt");
  eleventyConfig.addPassthroughCopy("llms-full.txt");
  eleventyConfig.addPassthroughCopy("site.webmanifest");

  eleventyConfig.addWatchTarget("src/content/");
  eleventyConfig.addWatchTarget("posts/references.bib");

  // --- transforms ----------------------------------------------------
  const EXTERNAL_LINK_RE = /<a\b([^>]*)>/gi;
  const HREF_RE = /\bhref=(["'])([^"']*)\1/i;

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
      // what the ↗ cue in global.css hangs on. No `target`: a link opens where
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

  // --- collections ---------------------------------------------------
  eleventyConfig.addCollection("posts", () => siteContent().posts());
  eleventyConfig.addCollection("articles", () => siteContent().articles());
  eleventyConfig.addCollection("talks", () => siteContent().talks());
  eleventyConfig.addCollection("teaching", () => siteContent().teaching());
  eleventyConfig.addCollection("variaItems", () => siteContent().varia());

  const ARTICLE_GROUPS = [
    { key: "first", label: "Articles as single first author", table: false },
    { key: "shared", label: "Articles as shared first author", table: false },
    { key: "co", label: "Articles as co-author", table: true },
    { key: "thesis", label: "Doctoral thesis", table: true },
  ];

  eleventyConfig.addCollection("articleGroups", () => {
    const articles = siteContent().articles();
    return ARTICLE_GROUPS.map((group) => ({
      ...group,
      items: articles.filter((a) => a.data.group === group.key),
    }));
  });

  // --- global data ---------------------------------------------------
  // Not named `cv`: Eleventy reserves that on the data cascade.
  eleventyConfig.addGlobalData("curriculum", () => siteContent().cv());
  eleventyConfig.addGlobalData("profiles", () => siteContent().profiles());
  eleventyConfig.addGlobalData("varia", () => siteContent().varia());

  eleventyConfig.addGlobalData("postsJsonFeed", () =>
    buildJsonFeed(siteContent().posts(), {
      url: "https://adafede.github.io/posts.html",
      renderBody: (post) => renderBody(post.body, post.data),
    }),
  );

  // --- filters -------------------------------------------------------
  eleventyConfig.setLibrary("md", md);
  eleventyConfig.addShortcode("rawInclude", (name) => {
    let html = rawIncludeCache.get(name);
    if (html === undefined) {
      html = readFileSync(
        join(ROOT, "src", "eleventy", "_includes", name),
        "utf-8",
      );
      rawIncludeCache.set(name, html);
    }
    return html;
  });

  const GENERIC_LINK_TEXT = /^\s*(here|link|this|read more|more|visit|click here)\s*$/i;

  /** The text of a fragment of HTML, tags out. */
  function stripTags(html) {
    return extractHtmlText(html, { separateTags: true });
  }

  /** The text of the first paragraph of a rendered body, or ''. */
  function firstParagraphText(html) {
    return elementText(html, "p");
  }

  /** The `src` of the first image in a rendered body, or ''. */
  function firstImageSrc(html) {
    return (
      firstElement(html, "img")?.attrs.find(({ name }) => name === "src")
        ?.value ?? ""
    );
  }

  // Link texts that name a kind of resource, not which one: on a listing with
  // many talks, five "Slides (PDF)" links are indistinguishable out of context
  // (WCAG 2.4.9, Link Purpose (Link Only), AAA).
    /** The `tags` (Quarto `categories`) that say what kind of event an entry is. */
  const EVENT_KINDS = new Set(["Talk", "Poster", "Workshop"]);
  const RESOURCE_LINK_TEXT =
    /^\s*(slides|recording|video|poster|workshop material|seminar announcement)\b/i;

  /**
   * Give resource links in a listing's description the item they belong to:
   * aria-label "Slides (PDF) — Prior Knowledge as a Compass…". The visible text
   * stays the start of the name, so speech input still matches it (2.5.3). A
   * label, not hidden text: the description is also the item's RDFa
   * `description`, and hidden text would end up in that literal.
   */
  eleventyConfig.addFilter("linksInContext", (html, context) =>
    String(html ?? "").replace(
      /<a\b([^>]*)>([\s\S]*?)<\/a>/g,
      (match, attrs, inner) => {
        const text = stripTags(inner).replace(/\s+/g, " ").trim();
        if (!RESOURCE_LINK_TEXT.test(text) || /\baria-label=/i.test(attrs))
          return match;
        const label = escapeHtml(`${text} — ${context}`);
        return `<a${attrs} aria-label="${label}">${inner}</a>`;
      },
    ),
  );

  eleventyConfig.addFilter("inlineMarkdown", (value) => {
    if (!value) return "";
    const key = String(value);
    if (inlineMarkdownCache.has(key)) return inlineMarkdownCache.get(key);
    const rendered = markPdfLinks(
      inlineMd
        .renderInline(key)
        .replace(/<a href="([^"]+)">([^<]*)<\/a>/g, (match, href, text) =>
          GENERIC_LINK_TEXT.test(text)
            ? `<a href="${href}">${text}<span class="visually-hidden"> (${describeTarget(href)})</span></a>`
            : match,
        ),
    );
    inlineMarkdownCache.set(key, rendered);
    return rendered;
  });

  function renderBody(body, frontmatter = {}) {
    if (!body) return { html: "", references: [], firstParagraph: "", image: "" };
    const cacheKey = `${frontmatter.doi ?? frontmatter.title ?? ""}\0${body}`;
    if (renderedCache.has(cacheKey)) return renderedCache.get(cacheKey);
    const env = { frontmatter };
    let html = markPdfLinks(md.render(body, env));

    if (env.references) {
      const block = `<div class="references csl-bib-body hanging-indent" id="refs" role="list" property="citation">${env.references}</div>`;
      const refHeadingRe = /<h2\b[^>]*>\s*References\s*<\/h2>/i;
      html = refHeadingRe.test(html)
        ? html.replace(refHeadingRe, (m) => `${m}\n${block}`)
        : `${html}\n${block}`;
    }

    const bibliography = env.references || "";
    const references = extractReferencesList(bibliography, frontmatter.doi);

    const result = {
      html,
      references,
      // The first paragraph, tags out. The Quarto feed used the first paragraph
      // as the item summary; the truncated page meta description is a page
      // concern, not a feed one, so the feed gets the whole paragraph.
      firstParagraph: firstParagraphText(html),
      // The first figure's source, absolutized by the feed builder.
      image: firstImageSrc(html),
    };
    renderedCache.set(cacheKey, result);
    return result;
  }

  eleventyConfig.addFilter(
    "renderMarkdown",
    (body, frontmatter = {}) => renderBody(body, frontmatter).html,
  );
  /**
   * The newest date among a collection of posts, as a Date or null.
   *
   * A post's own modification date wins over its publication date, so the feed's
   * single build date moves when a post is edited rather than going stale.
   */
  const pickNewestDate = (items, pick) => {
    let newest = null;
    for (const item of items ?? []) {
      const value = pick(item);
      const date =
        value instanceof Date ? value : value ? new Date(value) : null;
      if (date && !Number.isNaN(date.valueOf()) && (!newest || date > newest))
        newest = date;
    }
    return newest;
  };

  eleventyConfig.addFilter("latestPostDate", (posts) =>
    pickNewestDate(posts, (post) => post.data.updatedDate || post.data.pubDate),
  );

  eleventyConfig.addFilter("latestDate", pickNewestDate);

  /**
   * A string, percent-encoded for use in a query string.
   *
   * Post titles carry spaces, colons and ampersands, all of which would
   * otherwise change the meaning of the URL they are interpolated into.
   */
  eleventyConfig.addFilter("urlencode", (value) =>
    encodeURIComponent(String(value ?? "")),
  );

  eleventyConfig.addFilter("cssAttrEscape", cssAttrEscape);

  /**
   * The first `count` items of an array.
   *
   * A missing count means "all of them", so feeds that have no cap do not have
   * to carry a `limit` just to be sliced.
   */
  eleventyConfig.addFilter("limitCount", (items, count) =>
    count ? items.slice(0, count) : items,
  );

  eleventyConfig.addFilter("readableDate", readableDate);
  /** `2026-02-11` -> `02-11`, for the timeline's date column. */
  eleventyConfig.addFilter("monthDay", monthDay);
  eleventyConfig.addFilter("year", formatYear);
  /**
   * `, poster, 2022-04-22`: hidden text that makes an event's link name
   * unique (2.4.9, AAA). The same title recurs at different events, and twice
   * at one (a talk and a poster), so the date alone is not enough.
   * build_talkmap.py's `link_context` says the same for the map's list.
   */
  eleventyConfig.addFilter("eventLinkContext", (data) => {
    const kinds = (data?.tags ?? [])
      .filter((c) => EVENT_KINDS.has(c))
      .map((c) => c.toLowerCase());
    return [...kinds, readableDate(data?.date)].filter(Boolean).map((p) => `, ${p}`).join("");
  });
  eleventyConfig.addFilter("isoDate", isoDate);
  eleventyConfig.addFilter("toRfc822", toRfc822);
  eleventyConfig.addFilter("stripTags", (html) => stripTags(html));

  // Nunjucks has no `map`, so the operations a component would do inline are
  // provided here instead.
  eleventyConfig.addFilter("joinNames", (items) =>
    (items ?? [])
      .map((item) => item?.name)
      .filter(Boolean)
      .join(", "),
  );
  eleventyConfig.addFilter("sliceYears", (items) =>
    [
      ...new Set(
        (items ?? []).map((i) => toDate(i.data?.date ?? i).getUTCFullYear()),
      ),
    ].sort((a, b) => b - a),
  );
  /** Varia cards grouped by their subdirectory, in the order defined by varia.qmd. */
  const VARIA_GROUPS = {
    adafede: { label: "Extras", order: 1 },
    lotus: { label: "LOTUS", order: 2 },
    taxonomicallyinformedannotation: {
      label: "Taxonomically Informed Metabolite Annotation",
      order: 3,
    },
    additional_contributions: { label: "Additional contributions", order: 4 },
  };
  eleventyConfig.addFilter("groupByVaria", (cards) => {
    const groups = new Map();
    for (const card of cards) {
      const key = card.data.group;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(card);
    }
    return [...groups.entries()]
      .sort(
        ([a], [b]) =>
          (VARIA_GROUPS[a]?.order ?? 99) - (VARIA_GROUPS[b]?.order ?? 99) ||
          a.localeCompare(b),
      )
      .map(([id, items]) => ({
        id: id.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
        label:
          VARIA_GROUPS[id]?.label ??
          id.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
        items: items.sort((a, b) => a.data.title.localeCompare(b.data.title)),
      }));
  });

  /**
   * Every distinct tag across a collection, most-used first, with counts.
   * Precomputed because Nunjucks cannot filter inside {% set %}.
   */
  eleventyConfig.addFilter("tagCounts", (items) => {
    const counts = new Map();
    for (const item of items ?? []) {
      for (const tag of item.data?.tags ?? [])
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  });

  /**
   * The tags on one item, lowercased, as a delimited list for `data-tags`.
   *
   * Pipe-delimited with a leading and trailing pipe so each tag is bracketed:
   * the no-JS filter matches with `[data-tags*="|tag name|"]`, and the brackets
   * stop one tag matching inside another ("sciences" must not hit "science").
   * `~=` is not an option because it only ever matches a single whitespace-
   * delimited token, and tags like "Open Science" are two words.
   */
  eleventyConfig.addFilter(
    "tagKey",
    (item) =>
      `|${(item.data?.tags ?? []).map((t) => String(t).toLowerCase()).join("|")}|`,
  );

  /**
   * A CV title is "Role, Organization[, Town]": cv.qmd writes them that way.
   * Split at the first comma so the structured data can name the role and the
   * organization separately; a title with no comma is all role.
   */
  const splitCvTitle = (title) => {
    const text = String(title ?? "");
    const comma = text.indexOf(", ");
    return comma === -1
      ? { role: text, organization: "" }
      : { role: text.slice(0, comma), organization: text.slice(comma + 2) };
  };

  /** The CV's four sections, newest first, for the section loop. */
  eleventyConfig.addFilter("cvSections", (data) =>
    [data.experience, data.education, data.awards, data.sports]
      .filter((section) => section?.entries?.length)
      .map((section) => ({
        ...section,
        id: section.label.toLowerCase().replace(/[^a-z]+/g, "-"),
        // Newest first: Quarto ordered by filename, which reads oldest-first.
        entries: [...section.entries]
          .sort((a, b) => (b.startYear ?? 0) - (a.startYear ?? 0))
          .map((entry) => ({ ...entry, ...splitCvTitle(entry.title) })),
      })),
  );

  /**
   * The schema.org property a CV header fact is, keyed off its label.
   *
   * "Status" and "Field" said almost nothing, so the labels in cv.qmd are the
   * ones a CV actually uses. That also means the label is a safe key for the
   * structured data: "Current position" is a jobTitle, "Areas of expertise" is
   * knowsAbout, "Languages" is knowsLanguage. Without this the facts are free
   * text, and a machine reading the page has to infer what they mean from where
   * they appear.
   *
   * Matching on the label rather than a position in a list, because the labels
   * are the part that has a meaning.
   */
  eleventyConfig.addFilter("schemaProperty", (label) => {
    const value = String(label ?? "").toLowerCase();
    if (/position|role|title/.test(value)) return "jobTitle";
    if (/language/.test(value)) return "knowsLanguage";
    if (/expertise|specials|interest|field/.test(value)) return "knowsAbout";
    return "";
  });

  /**
   * A string as HTML numeric character references, every character of it.
   *
   * The address is published to people who should be able to click it, and not
   * to the crawlers and scrapers that harvest addresses off the open web.
   * Encoding is what separates the two without making the page behave
   * differently for anyone: the browser decodes the entities before the link is
   * ever used, so a human clicking it gets a working mailto, while the bytes in
   * the file are not an address.
   *
   * This is obfuscation, not protection. A scraper that decodes entities — which
   * a competent one does — still recovers the address, and nothing here should
   * be relied on to keep a genuinely private address private. It raises the cost
   * of the naive harvesting that happens at scale, and that is the whole of it.
   *
   * Deliberately not conditional on user-agent. Serving crawlers different
   * content from humans is cloaking, and search engines treat it as a
   * manipulation technique and can act on the whole site. Every visitor gets
   * byte-identical markup.
   */
  /**
   * Encode a full `mailto:<email>` URI as HTML entities so the `mailto:` scheme
   * itself never appears in plaintext in the raw HTML.
   */
  eleventyConfig.addFilter("obfuscateMailto", obfuscateMailto);

  /**
   * Obfuscate a displayed email address using HTML entities, a CSS-hidden decoy
   * token (`.contact-decoy`), and an HTML comment.
   */
  eleventyConfig.addFilter("obfuscateEmailHtml", obfuscateEmailHtml);

  /**
   * An address spelled out for reading: "rutz [at] imsb [dot] …".
   *
   * For the visible text where the address itself has to be legible. The words
   * keep it copy-pasteable by hand and screen-reader legible, while the pattern a
   * harvester matches on — one run of characters, an @, a domain — does not
   * appear.
   */
  eleventyConfig.addFilter("spellEmail", spellEmail);

  /**
   * The first `count` words of some text, cut at a word boundary.
   *
   * For feed summaries. Cut on a word rather than a character so the last word
   * is not cut in half, and an ellipsis is added only when there was more to
   * come, so a short description is not given a full stop it did not have.
   */
  eleventyConfig.addFilter("truncateWords", (value, count) => {
    const words = String(value ?? "")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (words.length <= count) return words.join(" ");
    return `${words.slice(0, count).join(" ")}…`;
  });

  /**
   * Plain text for a meta description.
   *
   * A description ends up in a content attribute, and Nunjucks escapes it on
   * the way in. An abstract that carries Markdown autolinks (`<https://…>`)
   * arrives already escaped, so it would be escaped a second time and reach the
   * crawler as `&amp;lt;https://…`. Strip the markup here, before any
   * templating touches it.
   */
  eleventyConfig.addFilter("plainText", (value) => {
    const key = String(value ?? "");
    if (plainTextCache.has(key)) return plainTextCache.get(key);
    const out = plainText(key);
    plainTextCache.set(key, out);
    return out;
  });

  /**
   * Meta description for an article, derived when it has no abstract.
   *
   * A filter rather than a template expression because Nunjucks reads the `?`
   * of a ternary as part of its own syntax.
   */
  eleventyConfig.addFilter("orDescription", orDescription);

  /**
   * Resolve an author's affiliation id to its record, so templates can show the
   * name and link it to the ROR entry and Wikidata item Quarto linked to.
   */
  const affiliation = (id) => affiliationsMap.get(id) ?? {};
  /**
   * Marks for the registries this site links out to.
   *
   * All five are the publishers' own files, under static/logos/:
   *
   *   ORCID          ORCID/ORCID-Source, static/img/id-icon.svg
   *   ROR            ror-community/ror-logos
   *   Scholia        Wikimedia Commons, Scholia_Logo_Improved.svg. Note that
   *                   file's width/height attributes disagree with its
   *                   viewBox, so it must be sized by height alone.
   *   Google Scholar Wikimedia Commons
   *   DOI            DOI Foundation, doi.svg
   *
   * The remaining marks (email, GitHub, PDF) are drawn, because nothing
   * publishes one. They are paths rather than <text>: a checker treats text
   * inside an inline <svg> as real text and measures it, which is how an
   * earlier ORCID "iD" failed on contrast when the mark was correct.
   *
   * All of them are decorative: the link text already names the registry, so
   * they carry a null alt or aria-hidden.
   */
  const LOGO_FILES = {
    orcid: "orcid-id.svg",
    ror: "ror-icon-rgb-transparent.svg",
    scholia: "scholia.svg",
    scholar: "google-scholar.svg",
    doi: "doi.svg",
  };

  /** Drawn marks, for the places no registry publishes an icon. */
  const DRAWN = {
    // LinkedIn's own square badge is a solid blue tile that reads louder than
    // every other mark on the page. The "in" logotype on its own is the same
    // brand shape and takes the text colour, so it sits with the rest.
    linkedin:
      '<circle cx="4.4" cy="4.6" r="2.1"/>' +
      '<path d="M2.6 8.6h3.6v12.2H2.6zM9 8.6h3.45v1.67h.05a3.78 3.78 0 0 1 3.4-1.87c3.64 0 4.31 2.4 4.31 5.52v6.88h-3.6v-6.1c0-1.46-.03-3.34-2.03-3.34-2.04 0-2.35 1.59-2.35 3.23v6.21H9z"/>',
    email:
      '<path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="M3 6.5h18v11H3zM3 7l9 6.5L21 7"/>',
    github:
      '<path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.89 1.53 2.34 1.09 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.56-1.11-4.56-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.64 0 0 .84-.27 2.75 1.02a9.5 9.5 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.37.2 2.39.1 2.64.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.85v2.74c0 .27.18.58.69.48A10 10 0 0 0 12 2"/>',
  };

  /**
   * Intrinsic box for each cached logo, in the units the SVG declares.
   *
   * An <img> with no width and no height is a layout shift waiting to happen:
   * the browser has nothing to reserve, so the row jumps when the file lands.
   * These marks are all rendered at about 1em, so the exact numbers barely
   * matter — what matters is that both attributes are present and describe the
   * same box.
   */
  const LOGO_SIZES = {
    orcid: [256, 256],
    ror: [156, 111],
    scholia: [512, 512],
    scholar: [512, 512],
    doi: [512, 512],
  };

  const renderRegistryIcon = (name) => {
    if (LOGO_FILES[name]) {
      const [w, h] = LOGO_SIZES[name] ?? [512, 512];
      return `<img class="registry-icon registry-icon--${name}" src="/logos/${LOGO_FILES[name]}" alt="" width="${w}" height="${h}" loading="lazy" decoding="async">`;
    }
    switch (name) {
      case "email":
      case "linkedin":
      case "github":
        return `<svg class="registry-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${DRAWN[name]}</svg>`;
      case "pdf":
        return (
          '<svg class="registry-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
          '<path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" d="M6 2.8h8l4 4v14.4H6z"/>' +
          '<path d="M14 2.8v4h4zM8.4 16.2h7.2v1.5H8.4z"/>' +
          "</svg>"
        );
      default:
        return "";
    }
  };
  eleventyConfig.addShortcode("registryIcon", renderRegistryIcon);

  const ICON_ORCID = renderRegistryIcon("orcid");
  const ICON_SCHOLIA = renderRegistryIcon("scholia");
  const ICON_ROR = renderRegistryIcon("ror");

  const renderAffiliationSpan = (affId, linkClass = "") => {
    const aff = affiliation(affId);
    const about = aff.qid ? ` resource="wd:${escapeHtml(aff.qid)}"` : "";
    const cls = linkClass ? ` class="${linkClass}"` : "";
    const name = `<span${linkClass && !aff.ror && !aff.qid ? cls : ""} property="name">${escapeHtml(aff.name ?? "")}</span>`;
    let inner = name;
    if (aff.ror) {
      const ror = escapeHtml(aff.ror);
      inner = `<a${cls} href="${ror}" rel="sameAs" title="ROR ${ror}">${ICON_ROR}<span property="name">${escapeHtml(aff.name ?? "")}</span></a>`;
    } else if (aff.qid) {
      const qid = escapeHtml(aff.qid);
      inner = `<a${cls} href="https://www.wikidata.org/wiki/${qid}" rel="sameAs" title="Wikidata ${qid}"><span property="name">${escapeHtml(aff.name ?? "")}</span></a>`;
    }
    return `<span property="affiliation" typeof="Organization"${about}>${inner}</span>`;
  };

  const authorBadges = (author, leadSpace = " ") => {
    const about = author.qid ? ` resource="wd:${escapeHtml(author.qid)}"` : "";
    const orcid = author.orcid
      ? `${leadSpace}<a class="author__id" href="https://orcid.org/${escapeHtml(author.orcid)}" rel="sameAs" title="ORCID ${escapeHtml(author.orcid)}">${ICON_ORCID}<span class="visually-hidden">${escapeHtml(author.name)}, </span>ORCID</a>`
      : "";
    const scholia = author.qid
      ? `${leadSpace}<a class="author__id" href="https://qlever.scholia.wiki/author/${escapeHtml(author.qid)}" rel="sameAs" title="Scholia ${escapeHtml(author.qid)}">${ICON_SCHOLIA}<span class="visually-hidden">${escapeHtml(author.name)}, </span>Scholia</a>`
      : "";
    return { about, orcid, scholia };
  };

  eleventyConfig.addShortcode("authorList", (authors, mode = "article") => {
    if (!authors?.length) return "";
    if (mode === "article") {
      const items = authors
        .map((author, idx) => {
          const { about, orcid, scholia } = authorBadges(author);
          const corr = author.corresponding
            ? '<abbr class="mark" title="Corresponding author">†</abbr>'
            : "";
          const eq = author.equalContributor
            ? '<abbr class="mark" title="Equal contribution">*</abbr>'
            : "";
          const affs = author.affiliationIds?.length
            ? `<span class="author__affiliation">${author.affiliationIds.map((id) => renderAffiliationSpan(id)).join("; ")}</span>`
            : "";
          return `<li class="author" property="author" typeof="Person"${about}><span class="author__name"><span aria-hidden="true">${idx + 1}. </span><span property="name">${escapeHtml(author.name)}</span>${corr}${eq}${orcid}${scholia}</span>${affs}</li>`;
        })
        .join("");
      return `<div class="article__authors"><h2 class="article__subheading">Authors</h2><ol class="author-list">${items}</ol></div>`;
    }
    if (mode === "post") {
      const items = authors
        .map((author) => {
          const { about, orcid, scholia } = authorBadges(author);
          const affs = author.affiliationIds?.length
            ? ` ${author.affiliationIds.map((id) => renderAffiliationSpan(id, "author__affiliation")).join("; ")}`
            : "";
          return `<span property="author" typeof="Person"${about}><span class="author__name" property="name">${escapeHtml(author.name)}</span>${orcid}${scholia}${affs}</span>`;
        })
        .join(", ");
      return `<span class="post-header__authors">${items}</span>`;
    }
    const items = authors
      .map((author) => {
        const { about, orcid, scholia } = authorBadges(author, "");
        const affs = author.affiliationIds?.length
          ? `<span class="event-detail__affiliations">${author.affiliationIds.map((id) => renderAffiliationSpan(id)).join("; ")}</span>`
          : "";
        return `<p class="event-detail__author" property="${escapeHtml(mode)}" typeof="Person"${about}><span property="name">${escapeHtml(author.name)}</span>${orcid}${scholia}${affs}</p>`;
      })
      .join("");
    return `<div class="event-detail__authors">${items}</div>`;
  });

  eleventyConfig.addFilter("artwork", (url) =>
    url ? (artworkManifest[url] ?? url) : "",
  );
  /**
   * `srcset` for a card preview: the 256px sibling and the preview itself, each
   * with its real width. Empty for a vector or a preview with no sibling, and
   * then the plain `src` is all there is to choose from.
   */
  eleventyConfig.addFilter("artworkSrcset", (preview) => {
    const small = artworkSrcsets[preview];
    if (!small) return "";
    const width = (path) =>
      artworkSizes[String(path).replace(/^\/images\/artwork\//, "")]?.width;
    const [smallWidth, largeWidth] = [width(small), width(preview)];
    if (!smallWidth || !largeWidth) return "";
    return `${small} ${smallWidth}w, ${preview} ${largeWidth}w`;
  });

  /**
   * `sizes` for artwork drawn `heightRem` tall at its own ratio, never wider
   * than `maxRem`: the width the browser will actually lay it out at, so it
   * picks the smallest candidate that is still sharp on the screen it has.
   */
  eleventyConfig.addFilter("artworkSizesAttr", (preview, heightRem, maxRem) => {
    const size =
      artworkSizes[String(preview).replace(/^\/images\/artwork\//, "")];
    if (!size?.width || !size?.height) return `${maxRem}rem`;
    const rem = Math.min(maxRem, (heightRem * size.width) / size.height);
    return `${Number(rem.toFixed(2))}rem`;
  });

  eleventyConfig.addFilter("artworkThumb", (url) =>
    url ? (artworkThumbnails[url] ?? artworkManifest[url] ?? url) : "",
  );
  eleventyConfig.addFilter("artworkSize", (url) => {
    const resolved =
      artworkManifest[url] ?? artworkThumbnails[url] ?? String(url ?? "");
    const name = resolved.split("/").pop();
    return artworkSizes[name] ?? { width: 576, height: 576 };
  });

  return {
    dir: {
      input: "src/eleventy",
      output: "_eleventy_site",
      includes: "_includes",
      data: "_data",
    },
    templateFormats: ["njk", "md", "11ty.js"],
    markdownTemplateEngine: "njk",
    htmlTemplateEngine: "njk",
    pathPrefix: "/",
  };
}
