import { buildJsonFeed } from "../lib/jsonFeed.mjs";
import siteContent from "../site/_data/sitecontent.js";

const ARTICLE_GROUPS = [
  { key: "first", label: "Articles as single first author", table: false },
  { key: "shared", label: "Articles as shared first author", table: false },
  { key: "co", label: "Articles as co-author", table: true },
  { key: "thesis", label: "Doctoral thesis", table: true },
];

/** Register Eleventy collections and global data derived from build/content/. */
export function registerCollections(eleventyConfig, { renderBody }) {
  eleventyConfig.addCollection("posts", () => siteContent().posts());
  eleventyConfig.addCollection("articles", () => siteContent().articles());
  eleventyConfig.addCollection("talks", () => siteContent().talks());
  eleventyConfig.addCollection("teaching", () => siteContent().teaching());
  eleventyConfig.addCollection("variaItems", () => siteContent().varia());

  eleventyConfig.addCollection("articleGroups", () => {
    const articles = siteContent().articles();
    return ARTICLE_GROUPS.map((group) => ({
      ...group,
      items: articles.filter((a) => a.data.group === group.key),
    }));
  });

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
}
