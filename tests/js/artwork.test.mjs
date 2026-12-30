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

test("fetchArtworkBuffer rejects redirects to disallowed hosts and follows allowlisted redirects", async () => {
  let disallowedCalls = 0;
  const disallowedFetch = async (_url, init) => {
    disallowedCalls++;
    assert.equal(init.redirect, "manual");
    return new Response(null, {
      status: 302,
      headers: { location: "http://127.0.0.1/secret" },
    });
  };

  await assert.rejects(
    () =>
      fetchArtworkBuffer("https://cdn.elifesciences.org/articles/113476/fig.jpg", {
        fetchImpl: disallowedFetch,
        retryDelaysMs: [1, 1],
      }),
    /disallowed redirect target/,
  );
  assert.equal(disallowedCalls, 1);

  const payload = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  const seenUrls = [];
  const allowedFetch = async (url, init) => {
    seenUrls.push(url);
    assert.equal(init.redirect, "manual");
    if (seenUrls.length === 1) {
      return new Response(null, {
        status: 302,
        headers: {
          location: "https://cdn.elifesciences.org/articles/113476/fig-redirected.jpg",
        },
      });
    }
    return new Response(payload, {
      status: 200,
      headers: { "content-type": "image/jpeg" },
    });
  };

  const result = await fetchArtworkBuffer(
    "https://cdn.elifesciences.org/articles/113476/fig.jpg",
    { fetchImpl: allowedFetch, retryDelaysMs: [1, 1] },
  );
  assert.deepEqual(seenUrls, [
    "https://cdn.elifesciences.org/articles/113476/fig.jpg",
    "https://cdn.elifesciences.org/articles/113476/fig-redirected.jpg",
  ]);
  assert.deepEqual(result, payload);
});

test("fetchArtworkBuffer rejects responses exceeding maxBytes", async () => {
  let headerCalls = 0;
  const headerFetch = async () => {
    headerCalls++;
    return new Response(Buffer.alloc(4), {
      status: 200,
      headers: {
        "content-type": "image/jpeg",
        "content-length": "1024",
      },
    });
  };

  await assert.rejects(
    () =>
      fetchArtworkBuffer("https://cdn.elifesciences.org/articles/113476/fig.jpg", {
        fetchImpl: headerFetch,
        maxBytes: 128,
        retryDelaysMs: [1, 1],
      }),
    /exceeds/,
  );
  assert.equal(headerCalls, 1);

  let streamCalls = 0;
  const streamFetch = async () => {
    streamCalls++;
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(100));
        controller.enqueue(new Uint8Array(100));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "content-type": "image/jpeg" },
    });
  };

  await assert.rejects(
    () =>
      fetchArtworkBuffer("https://cdn.elifesciences.org/articles/113476/fig.jpg", {
        fetchImpl: streamFetch,
        maxBytes: 128,
        retryDelaysMs: [1, 1],
      }),
    /exceeds/,
  );
  assert.equal(streamCalls, 1);
});
