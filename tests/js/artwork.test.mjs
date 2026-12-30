import assert from "node:assert/strict";
import test from "node:test";

import {
  applyArtworkResults,
  fetchArtworkBuffer,
  planArtwork,
} from "../../scripts/build/fetch-artwork.mjs";

test("fetchArtworkBuffer retries transient 503 responses and returns the image buffer when upstream recovers", async () => {
  const payload = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  let calls = 0;

  const fetchImpl = async () => {
    calls++;
    if (calls === 1) {
      return new Response("Service Unavailable", {
        status: 503,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    return new Response(payload, {
      status: 200,
      headers: { "content-type": "image/png" },
    });
  };

  const result = await fetchArtworkBuffer("https://example.org/fig.png", {
    fetchImpl,
    retryDelaysMs: [1, 1],
  });

  assert.equal(calls, 2);
  assert.deepEqual(result, payload);
});

test("fetchArtworkBuffer does not retry connect timeouts and rejects text/html responses", async () => {
  let timeoutCalls = 0;
  const timeoutFetch = async () => {
    timeoutCalls++;
    throw Object.assign(new TypeError("fetch failed"), {
      cause: { code: "UND_ERR_CONNECT_TIMEOUT" },
    });
  };

  await assert.rejects(
    () =>
      fetchArtworkBuffer("https://example.org/timeout.png", {
        fetchImpl: timeoutFetch,
        retryDelaysMs: [1, 1],
      }),
    /fetch failed/,
  );
  assert.equal(timeoutCalls, 1);

  let htmlCalls = 0;
  const htmlFetch = async () => {
    htmlCalls++;
    return new Response("<html><body>challenge</body></html>", {
      status: 200,
      headers: new Headers({ "content-type": "text/html; charset=utf-8" }),
    });
  };

  await assert.rejects(
    () =>
      fetchArtworkBuffer("https://example.org/page.png", {
        fetchImpl: htmlFetch,
        retryDelaysMs: [1, 1],
      }),
    /text\/html/,
  );
  assert.equal(htmlCalls, 1);
});

test("planArtwork and applyArtworkResults clear stale manifest and thumbnail entries on remote fallback while counting unparsable URLs", () => {
  const url = "https://example.org/fig.png";
  const manifest = { [url]: "/images/artwork/deadbeefdeadbeef.png" };
  const thumbnails = { [url]: "/images/artwork/deadbeefdeadbeef-thumb-512-fit.webp" };

  const { toProcess, toFetch, failed: parseFailed } = planArtwork(
    ["not a url", url],
    manifest,
    thumbnails,
  );

  assert.equal(parseFailed, 1);
  assert.equal(toFetch.length, 1);
  assert.equal(toFetch[0].url, url);

  const fetched = applyArtworkResults(toProcess, new Map(), manifest, thumbnails);

  assert.equal(fetched, 0);
  assert.equal(url in manifest, false);
  assert.equal(url in thumbnails, false);
});

test("planArtwork marks JPEG artwork URLs for raster thumbnail generation", () => {
  const url = "https://cdn.elifesciences.org/articles/113476/elife-113476-fig3-v1.jpg";
  const { toProcess, toFetch, failed } = planArtwork([url], {}, {});

  assert.equal(failed, 0);
  assert.equal(toProcess.length, 1);
  assert.equal(toFetch.length, 1);
  assert.equal(toProcess[0].extension, ".jpg");
  assert.equal(toProcess[0].needsRasterThumb, true);
});
