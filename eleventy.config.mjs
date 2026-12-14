/**
 * Eleventy configuration entry point.
 *
 * Modules under `src/eleventy/` register Markdown rendering, HTML transforms,
 * collections/global data, Nunjucks filters, and shortcodes.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { registerCollections } from "./src/eleventy/collections.mjs";
import { registerFilters } from "./src/eleventy/filters.mjs";
import {
  md,
  refreshMarkdown,
  renderBody,
} from "./src/eleventy/markdown.mjs";
import { registerShortcodes } from "./src/eleventy/shortcodes.mjs";
import { registerTransforms } from "./src/eleventy/transforms.mjs";
import siteContent, {
  resetSiteContent,
} from "./src/site/_data/sitecontent.js";

const ROOT = dirname(fileURLToPath(import.meta.url));

function readArtworkManifest(name) {
  const path = join(ROOT, "build", "assets", "images", "artwork", name);
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch (error) {
    throw new Error(`${path}: unreadable artwork manifest`, { cause: error });
  }
}

export default function (eleventyConfig) {
  eleventyConfig.setQuietMode(true);

  const state = {
    affiliationsMap: new Map(),
    artworkManifest: {},
    artworkThumbnails: {},
    artworkSizes: {},
    artworkSrcsets: {},
    rawIncludeCache: new Map(),
    plainTextCache: new Map(),
  };

  const refreshState = () => {
    resetSiteContent();
    refreshMarkdown();
    state.rawIncludeCache.clear();
    state.plainTextCache.clear();
    state.affiliationsMap = new Map(
      siteContent()
        .affiliations()
        .map((a) => [a.id, a]),
    );
    state.artworkManifest = readArtworkManifest("manifest.json");
    state.artworkThumbnails = readArtworkManifest("thumbnails.json");
    state.artworkSizes = readArtworkManifest("sizes.json");
    state.artworkSrcsets = readArtworkManifest("srcsets.json");
  };

  refreshState();
  eleventyConfig.on("eleventy.before", refreshState);

  eleventyConfig.addPassthroughCopy({ "build/styles.css": "styles.css" });
  eleventyConfig.addPassthroughCopy({ static: "." });
  eleventyConfig.addPassthroughCopy({ "static/.well-known": ".well-known" });
  eleventyConfig.addPassthroughCopy({ "build/assets": "." });

  eleventyConfig.addWatchTarget("build/content/");
  eleventyConfig.addWatchTarget("content/posts/references.bib");

  eleventyConfig.setLibrary("md", md);
  registerTransforms(eleventyConfig);
  registerCollections(eleventyConfig, { renderBody });
  registerFilters(eleventyConfig, state);
  registerShortcodes(eleventyConfig, state);

  return {
    dir: {
      input: "src/site",
      output: "dist",
      includes: "_includes",
      data: "_data",
    },
    templateFormats: ["njk", "md", "11ty.js"],
    markdownTemplateEngine: "njk",
    htmlTemplateEngine: "njk",
    pathPrefix: "/",
  };
}
