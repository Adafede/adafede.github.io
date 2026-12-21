import {
  obfuscateEmailHtml,
  obfuscateMailto,
  spellEmail,
} from "../lib/email.mjs";
import {
  cssAttrEscape,
  formatYear,
  isoDate,
  monthDay,
  orDescription,
  plainText,
  readableDate,
  toDate,
  toRfc822,
} from "../lib/markdown.mjs";
import {
  inlineMarkdown,
  linksInContext,
  renderBody,
  stripTags,
} from "./markdown.mjs";

const EVENT_KINDS = new Set(["Talk", "Poster", "Workshop"]);

const VARIA_GROUPS = {
  adafede: { label: "Extras", order: 1 },
  lotus: { label: "LOTUS", order: 2 },
  taxonomicallyinformedannotation: {
    label: "Taxonomically Informed Metabolite Annotation",
    order: 3,
  },
  additional_contributions: { label: "Additional contributions", order: 4 },
};

const pickNewestDate = (items, pick) => {
  let newest = null;
  for (const item of items ?? []) {
    const value = pick(item);
    const date = value instanceof Date ? value : value ? new Date(value) : null;
    if (date && !Number.isNaN(date.valueOf()) && (!newest || date > newest))
      newest = date;
  }
  return newest;
};

const splitCvTitle = (title) => {
  const text = String(title ?? "");
  const comma = text.indexOf(", ");
  return comma === -1
    ? { role: text, organization: "" }
    : { role: text.slice(0, comma), organization: text.slice(comma + 2) };
};

/** Register all Nunjucks template filters. */
export function registerFilters(eleventyConfig, state) {
  eleventyConfig.addFilter("linksInContext", linksInContext);
  eleventyConfig.addFilter("inlineMarkdown", inlineMarkdown);
  eleventyConfig.addFilter(
    "renderMarkdown",
    (body, frontmatter = {}) => renderBody(body, frontmatter).html,
  );

  eleventyConfig.addFilter("latestPostDate", (posts) =>
    pickNewestDate(posts, (post) => post.data.updatedDate || post.data.pubDate),
  );
  eleventyConfig.addFilter("latestDate", pickNewestDate);

  eleventyConfig.addFilter("urlencode", (value) =>
    encodeURIComponent(String(value ?? "")),
  );
  eleventyConfig.addFilter("cssAttrEscape", cssAttrEscape);
  eleventyConfig.addFilter("limitCount", (items, count) =>
    count ? items.slice(0, count) : items,
  );

  eleventyConfig.addFilter("readableDate", readableDate);
  eleventyConfig.addFilter("monthDay", monthDay);
  eleventyConfig.addFilter("year", formatYear);
  eleventyConfig.addFilter("eventLinkContext", (data) => {
    const kinds = (data?.tags ?? [])
      .filter((c) => EVENT_KINDS.has(c))
      .map((c) => c.toLowerCase());
    return [...kinds, readableDate(data?.date)]
      .filter(Boolean)
      .map((p) => `, ${p}`)
      .join("");
  });
  eleventyConfig.addFilter("isoDate", isoDate);
  eleventyConfig.addFilter("toRfc822", toRfc822);
  eleventyConfig.addFilter("stripTags", (html) => stripTags(html));

  eleventyConfig.addFilter("joinNames", (items) =>
    (items ?? [])
      .map((item) => item?.name)
      .filter(Boolean)
      .join(", "),
  );
  eleventyConfig.addFilter("sliceYears", (items) =>
    [
      ...new Set(
        (items ?? [])
          .map((i) => toDate(i.data?.date ?? i).getUTCFullYear())
          .filter((y) => !Number.isNaN(y)),
      ),
    ].sort((a, b) => b - a),
  );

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

  eleventyConfig.addFilter(
    "tagKey",
    (item) =>
      `|${(item.data?.tags ?? []).map((t) => String(t).toLowerCase()).join("|")}|`,
  );

  eleventyConfig.addFilter("cvSections", (data) =>
    [data.experience, data.education, data.awards, data.sports]
      .filter((section) => section?.entries?.length)
      .map((section) => ({
        ...section,
        id: section.label.toLowerCase().replace(/[^a-z]+/g, "-"),
        entries: [...section.entries]
          .sort((a, b) => (b.startYear ?? 0) - (a.startYear ?? 0))
          .map((entry) => ({ ...entry, ...splitCvTitle(entry.title) })),
      })),
  );

  eleventyConfig.addFilter("schemaProperty", (label) => {
    const value = String(label ?? "").toLowerCase();
    if (/position|role|title/.test(value)) return "jobTitle";
    if (/language/.test(value)) return "knowsLanguage";
    if (/expertise|specials|interest|field/.test(value)) return "knowsAbout";
    return "";
  });

  eleventyConfig.addFilter("obfuscateMailto", obfuscateMailto);
  eleventyConfig.addFilter("obfuscateEmailHtml", obfuscateEmailHtml);
  eleventyConfig.addFilter("spellEmail", spellEmail);

  eleventyConfig.addFilter("truncateWords", (value, count) => {
    const words = String(value ?? "")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (words.length <= count) return words.join(" ");
    return `${words.slice(0, count).join(" ")}…`;
  });

  eleventyConfig.addFilter("plainText", (value) => {
    const key = String(value ?? "");
    if (state.plainTextCache.has(key)) return state.plainTextCache.get(key);
    const out = plainText(key);
    state.plainTextCache.set(key, out);
    return out;
  });

  eleventyConfig.addFilter("orDescription", orDescription);

  eleventyConfig.addFilter("artwork", (url) =>
    url ? (state.artworkManifest[url] ?? url) : "",
  );
  eleventyConfig.addFilter("artworkSrcset", (preview) => {
    const small = state.artworkSrcsets[preview];
    if (!small) return "";
    const width = (path) =>
      state.artworkSizes[String(path).replace(/^\/images\/artwork\//, "")]?.width;
    const [smallWidth, largeWidth] = [width(small), width(preview)];
    if (!smallWidth || !largeWidth) return "";
    return `${small} ${smallWidth}w, ${preview} ${largeWidth}w`;
  });
  eleventyConfig.addFilter("artworkSizesAttr", (preview, heightRem, maxRem) => {
    const size =
      state.artworkSizes[String(preview).replace(/^\/images\/artwork\//, "")];
    if (!size?.width || !size?.height) return `${maxRem}rem`;
    const rem = Math.min(maxRem, (heightRem * size.width) / size.height);
    return `${Number(rem.toFixed(2))}rem`;
  });
  eleventyConfig.addFilter("artworkThumb", (url) =>
    url
      ? (state.artworkThumbnails[url] ?? state.artworkManifest[url] ?? url)
      : "",
  );
  eleventyConfig.addFilter("artworkSize", (url) => {
    const resolved =
      state.artworkManifest[url] ??
      state.artworkThumbnails[url] ??
      String(url ?? "");
    const name = resolved.split("/").pop();
    return state.artworkSizes[name] ?? { width: 576, height: 576 };
  });
}
