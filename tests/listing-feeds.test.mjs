import assert from "node:assert/strict";
import test from "node:test";

import { contentSkip } from "./build-state.mjs";

async function rssFeed() {
  const { default: listingFeeds } =
    await import("../src/eleventy/_data/listingFeeds.js");
  return listingFeeds().find((feed) => feed.slug === "rss");
}

test(
  "rss feed is capped to the 20 most recent items across multiple listings",
  { skip: contentSkip() },
  async () => {
    const rss = await rssFeed();
    assert.ok(rss, "expected combined rss feed descriptor");
    assert.equal(rss.limit, 20);
    const capped = rss.items().slice(0, rss.limit);

    assert.equal(capped.length, 20);

    const byListing = new Map();
    for (const item of capped) {
      const listing = item.url.split("/")[1] || "(root)";
      byListing.set(listing, (byListing.get(listing) || 0) + 1);
    }

    assert.ok(
      byListing.size >= 3,
      `expected items from at least 3 listings, got ${[...byListing].join(", ")}`,
    );
    assert.ok(byListing.has("posts"), "expected posts in the capped feed");
    assert.ok(byListing.has("talks"), "expected talks in the capped feed");

    for (const item of capped) {
      const rawDate = item.data.pubDate ?? item.data.date;
      assert.ok(rawDate, `item ${item.url} missing concrete frontmatter date`);
    }
  },
);

test(
  "rss feed is ordered newest-first with undated items last",
  { skip: contentSkip() },
  async () => {
    const rss = await rssFeed();
    const items = rss.items();
    assert.ok(items.length > 20, "expected full combined feed to exceed 20 items");

    const stamps = items.map((item) => {
      const raw = item.data.pubDate ?? item.data.date;
      if (!raw) return 0;
      const time = Date.parse(String(raw));
      return Number.isNaN(time) ? 0 : time;
    });

    for (let i = 1; i < stamps.length; i++) {
      assert.ok(
        stamps[i] <= stamps[i - 1],
        `item ${i} is newer than item ${i - 1} (${items[i].url})`,
      );
    }

    const firstUndated = stamps.findIndex((s) => s === 0);
    if (firstUndated !== -1) {
      assert.ok(
        stamps.slice(firstUndated).every((s) => s === 0),
        "undated items must sort last",
      );
    }
  },
);
