import assert from "node:assert/strict";
import test from "node:test";

import { contentSkip } from "./build-state.mjs";

test(
  "sitemap contains every content page exactly once",
  { skip: contentSkip() },
  async () => {
    const { default: buildSitemap } =
      await import("../src/eleventy/_data/sitemap.js");
    const { default: buildContent } =
      await import("../src/eleventy/_data/sitecontent.js");
    const content = buildContent();
    const sitemap = buildSitemap();

    const posts = content.posts();
    const articles = content.articles();
    const talks = content.talks();
    assert.ok(posts.length >= 2, "expected migrated posts");
    assert.ok(articles.length >= 20, "expected migrated articles");
    assert.ok(talks.length >= 20, "expected migrated talks");

    const locs = sitemap.map((u) => u.loc);
    const dupes = locs.filter((loc, i) => locs.indexOf(loc) !== i);
    assert.equal(dupes.length, 0, `duplicate locs: ${dupes.join(", ")}`);

    const expected = [
      "/",
      "/posts.html",
      "/articles.html",
      "/talks.html",
      "/teaching.html",
      "/varia.html",
      "/cv.html",
      "/privacy.html",
      "/posts/2026-01-20_chem_flow.html",
      "/articles/thesis.html",
      ...posts.map((p) => p.url),
      ...articles.map((a) => a.url),
      ...talks.map((t) => t.url),
      ...content.teaching().map((t) => t.url),
      ...content.varia().map((v) => v.url),
    ];

    for (const url of expected) {
      assert.ok(locs.includes(url), `missing ${url} from sitemap`);
    }
    for (const entry of sitemap) {
      if (entry.lastmod !== undefined) {
        assert.match(entry.lastmod, /^\d{4}-\d{2}-\d{2}$/);
      }
    }

    assert.ok(!locs.includes("/404.html"), "404 must not be in sitemap");
    assert.ok(!locs.includes("/blog.html"), "redirect page must not be in sitemap");
    assert.ok(!locs.includes("/rss.html"), "redirect page must not be in sitemap");
  },
);
