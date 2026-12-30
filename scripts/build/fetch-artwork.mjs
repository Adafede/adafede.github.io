/**
 * Caches article and varia artwork locally into build/assets/images/artwork/.
 *
 * Writes manifest.json, thumbnails.json, and srcsets.json. Falls back to the
 * remote URL when a fetch fails so offline builds still produce working markup.
 *
 * Run: node scripts/build/fetch-artwork.mjs
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseFrontmatter } from "../../src/lib/frontmatter.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONTENT = join(ROOT, "build", "content");
const OUT = join(ROOT, "build", "assets", "images", "artwork");
const MANIFEST = join(OUT, "manifest.json");
const THUMBNAILS = join(OUT, "thumbnails.json");
const SRCSETS = join(OUT, "srcsets.json");

const ARTWORK_URL_PREFIX = "/images/artwork/";
const CACHEABLE =
  /^https:\/\/(upload\.wikimedia\.org|raw\.githubusercontent\.com|ars\.els-cdn\.com|media\.springernature\.com|pharma\.unibas\.ch|cdn\.elifesciences\.org)\//;
const FETCH_CONCURRENCY = 6;
const TRANSIENT_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;
const MAX_ARTWORK_BYTES = 16 * 1024 * 1024;
const DEFAULT_RETRY_DELAYS_MS = [500, 1500];
const ARTWORK_FILE_RE =
  /^[\da-f]{16}(-thumb(-\d+)?(-\w+)?(-256)?)?\.(svg|png|jpe?g|gif|webp)$/;

const stripArtworkPrefix = (path) =>
  typeof path === "string" ? path.replace(ARTWORK_URL_PREFIX, "") : "";

function collectArtworkUrls() {
  const urls = new Set();
  for (const section of ["articles", "varia"]) {
    const dir = join(CONTENT, section);
    if (!existsSync(dir)) continue;
    const walk = (current) => {
      const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      for (const entry of entries) {
        const path = join(current, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (path.endsWith(".md")) {
          const { data } = parseFrontmatter(readFileSync(path, "utf-8"));
          const image = typeof data.image === "string" ? data.image.trim() : "";
          if (image && CACHEABLE.test(image)) urls.add(image);
        }
      }
    };
    walk(dir);
  }
  return [...urls];
}

function readManifest(path) {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch (error) {
    throw new Error(`${path}: unreadable artwork manifest`, { cause: error });
  }
}

function runOptimizeBatch(jobs) {
  if (jobs.length === 0) return [];
  const tempDir = mkdtempSync(join(tmpdir(), "site-artwork-"));
  try {
    const payload = jobs.map((job, idx) => {
      const source = job.sourcePath ?? join(tempDir, `${idx}${job.sourceExt}`);
      if (!job.sourcePath) writeFileSync(source, job.buffer);
      return {
        source,
        target: job.targetPath,
        ...(job.maxSide ? { max_side: job.maxSide } : {}),
      };
    });
    const result = spawnSync(
      "uv",
      ["run", "python", "scripts/build/optimize_artwork.py", "--batch"],
      {
        cwd: ROOT,
        input: JSON.stringify(payload),
        encoding: "utf-8",
      },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(
        `Artwork batch optimization failed (${result.status}): ${result.stderr}`,
      );
    }
    return JSON.parse(result.stdout);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function isTimeoutError(error) {
  const code = error?.cause?.code ?? error?.code ?? "";
  return (
    error?.name === "TimeoutError" ||
    error?.name === "AbortError" ||
    code === "UND_ERR_CONNECT_TIMEOUT" ||
    code === "ETIMEDOUT"
  );
}

async function readBoundedBuffer(response, maxBytes) {
  if (!response.body?.getReader) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) {
      const err = new Error(`response exceeds ${maxBytes} bytes`);
      err.retryable = false;
      throw err;
    }
    return buffer;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        const err = new Error(`response exceeds ${maxBytes} bytes`);
        err.retryable = false;
        throw err;
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock?.();
  }
  return Buffer.concat(chunks, total);
}

export async function fetchArtworkBuffer(
  url,
  {
    fetchImpl = fetch,
    timeoutMs = 15_000,
    retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
    maxRedirects = MAX_REDIRECTS,
    maxBytes = MAX_ARTWORK_BYTES,
    isAllowedUrl = (candidate) => CACHEABLE.test(candidate),
  } = {},
) {
  let lastError;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
    try {
      let currentUrl = url;
      let redirects = 0;
      let response;
      while (true) {
        response = await fetchImpl(currentUrl, {
          headers: {
            "User-Agent": "adafede.github.io-build (+https://adafede.github.io)",
            Accept: "image/*,*/*;q=0.8",
          },
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!REDIRECT_STATUSES.has(response.status)) break;
        await response.body?.cancel?.().catch(() => {});
        const location = response.headers?.get?.("location");
        if (!location) {
          const err = new Error("redirect without location");
          err.retryable = false;
          throw err;
        }
        if (redirects >= maxRedirects) {
          const err = new Error("too many redirects");
          err.retryable = false;
          throw err;
        }
        const nextUrl = new URL(location, currentUrl).toString();
        if (!isAllowedUrl(nextUrl)) {
          const err = new Error(`disallowed redirect target: ${nextUrl}`);
          err.retryable = false;
          throw err;
        }
        currentUrl = nextUrl;
        redirects++;
      }
      if (!response.ok) {
        await response.body?.cancel?.().catch(() => {});
        const err = new Error(`HTTP ${response.status}`);
        err.retryable = TRANSIENT_STATUSES.has(response.status);
        throw err;
      }
      const contentType = response.headers?.get?.("content-type") ?? "";
      if (/^\s*text\/html\b/i.test(contentType)) {
        await response.body?.cancel?.().catch(() => {});
        const err = new Error("unexpected text/html response");
        err.retryable = false;
        throw err;
      }
      const contentLength = Number(response.headers?.get?.("content-length"));
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        await response.body?.cancel?.().catch(() => {});
        const err = new Error(`response exceeds ${maxBytes} bytes`);
        err.retryable = false;
        throw err;
      }
      return await readBoundedBuffer(response, maxBytes);
    } catch (error) {
      lastError = error;
      const retryable =
        typeof error?.retryable === "boolean"
          ? error.retryable
          : !isTimeoutError(error);
      if (!retryable || attempt === retryDelaysMs.length) break;
      await new Promise((r) => setTimeout(r, retryDelaysMs[attempt]));
    }
  }
  throw lastError;
}

export async function fetchMissingBuffers(entries, options = {}) {
  const { concurrency = FETCH_CONCURRENCY, ...fetchOptions } =
    typeof options === "number" ? { concurrency: options } : options;
  const buffers = new Map();
  let failed = 0;
  let next = 0;

  const worker = async () => {
    while (next < entries.length) {
      const item = entries[next++];
      try {
        buffers.set(item.url, await fetchArtworkBuffer(item.url, fetchOptions));
      } catch (error) {
        failed++;
        console.log(`  ! could not cache ${item.url}: ${error.message}`);
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, entries.length) }, worker),
  );
  return { buffers, failed };
}

export function planArtwork(urls, manifest, thumbnails) {
  const toProcess = [];
  const toFetch = [];
  let failed = 0;

  for (const url of urls) {
    const stem = createHash("sha256").update(url).digest("hex").slice(0, 16);
    let extension;
    try {
      extension = (extname(new URL(url).pathname) || ".img").toLowerCase();
    } catch {
      failed++;
      console.log(`  ! skipping unparsable artwork URL: ${url}`);
      continue;
    }

    const cachedName = stripArtworkPrefix(manifest[url]);
    const cached = cachedName ? join(OUT, cachedName) : null;
    const needsRasterThumb =
      extension === ".png" || extension === ".jpg" || extension === ".jpeg";
    const thumbnailName = `${stem}-thumb-512-fit.webp`;
    const hasThumbnail =
      stripArtworkPrefix(thumbnails[url]) === thumbnailName &&
      existsSync(join(OUT, thumbnailName));

    if (!needsRasterThumb && thumbnails[url]) {
      const stale = join(OUT, stripArtworkPrefix(thumbnails[url]));
      if (existsSync(stale)) unlinkSync(stale);
      delete thumbnails[url];
    }

    const upToDate =
      cached &&
      existsSync(cached) &&
      (extension !== ".gif" || cachedName === `${stem}-thumb.webp`) &&
      (!needsRasterThumb || hasThumbnail);
    if (upToDate) continue;

    if (needsRasterThumb && !hasThumbnail) delete thumbnails[url];

    const item = { url, stem, extension, cached, needsRasterThumb, thumbnailName };
    if (
      cached &&
      existsSync(cached) &&
      (extname(cached) === ".gif" || needsRasterThumb)
    ) {
      item.buffer = readFileSync(cached);
    } else {
      toFetch.push(item);
    }
    toProcess.push(item);
  }

  return { toProcess, toFetch, failed };
}

export function applyArtworkResults(toProcess, buffers, manifest, thumbnails) {
  const ready = [];
  const jobs = [];

  for (const item of toProcess) {
    const buffer = item.buffer ?? buffers.get(item.url);
    if (!buffer) {
      delete manifest[item.url];
      delete thumbnails[item.url];
      continue;
    }
    item.buffer = buffer;
    ready.push(item);

    // SVGs pass through untouched: rounding path coordinates perturbs traced glyphs
    // and causes self-intersections under nonzero fill rules.
    if (item.extension === ".svg") continue;
    if (item.needsRasterThumb) {
      item.jobIndex = jobs.length;
      jobs.push({
        sourceExt: item.extension,
        buffer,
        targetPath: join(OUT, item.thumbnailName),
      });
    } else if (item.extension === ".gif") {
      item.jobIndex = jobs.length;
      item.optimizedName = `${item.stem}-thumb.webp`;
      jobs.push({
        sourceExt: ".gif",
        buffer,
        targetPath: join(OUT, item.optimizedName),
      });
    }
  }

  const statuses = runOptimizeBatch(jobs);
  let fetched = 0;

  for (const item of ready) {
    let name = `${item.stem}${item.extension}`;
    let wroteTarget = false;
    try {
      if (item.needsRasterThumb) {
        const status = statuses[item.jobIndex];
        if (status === 0) {
          thumbnails[item.url] = `${ARTWORK_URL_PREFIX}${item.thumbnailName}`;
        } else if (status === 2) {
          console.log(
            `  = kept original ${item.extension.slice(1).toUpperCase()} (no smaller WebP preview): ${item.url}`,
          );
        } else {
          throw new Error(`Artwork thumbnail generation failed: ${status}`);
        }
      } else if (item.extension === ".gif") {
        const status = statuses[item.jobIndex];
        if (status === 0) {
          name = item.optimizedName;
          wroteTarget = true;
        } else if (status === 2) {
          console.log(
            `  = kept original GIF (animated or cwebp unavailable): ${item.url}`,
          );
        } else {
          throw new Error(`GIF optimization failed: ${status}`);
        }
        if (item.cached && item.cached !== join(OUT, name) && existsSync(item.cached)) {
          unlinkSync(item.cached);
        }
      }

      if (!wroteTarget) writeFileSync(join(OUT, name), item.buffer);
      manifest[item.url] = `${ARTWORK_URL_PREFIX}${name}`;
      fetched++;
      console.log(
        `  + ${name} (${Math.round(statSync(join(OUT, name)).size / 1024)} KB) <- ${item.url}`,
      );
    } catch (error) {
      throw new Error(`Could not store artwork ${item.url}: ${error.message}`, {
        cause: error,
      });
    }
  }
  return fetched;
}

function buildSrcsets(manifest, thumbnails) {
  const srcsets = {};
  const previews = [
    ...new Set(
      [...Object.values(thumbnails), ...Object.values(manifest)].filter((path) =>
        /-thumb(-512-fit)?\.webp$/.test(path),
      ),
    ),
  ];

  const pending = [];
  for (const preview of previews) {
    const previewFile = stripArtworkPrefix(preview);
    const smallFile = previewFile.replace(/\.webp$/, "-256.webp");
    const smallPath = join(OUT, smallFile);
    if (existsSync(smallPath)) {
      srcsets[preview] = `${ARTWORK_URL_PREFIX}${smallFile}`;
    } else {
      pending.push({
        preview,
        smallFile,
        sourcePath: join(OUT, previewFile),
        targetPath: smallPath,
        maxSide: 256,
      });
    }
  }

  const statuses = runOptimizeBatch(pending);
  pending.forEach((item, idx) => {
    if (statuses[idx] === 0) {
      srcsets[item.preview] = `${ARTWORK_URL_PREFIX}${item.smallFile}`;
    } else if (statuses[idx] !== 2) {
      throw new Error(
        `Small artwork preview failed for ${item.preview}: ${statuses[idx]}`,
      );
    }
  });
  return srcsets;
}

function pruneUnreferenced(manifest, thumbnails, srcsets) {
  const referenced = new Set(
    [
      ...Object.values(manifest),
      ...Object.values(thumbnails),
      ...Object.values(srcsets),
    ].map(stripArtworkPrefix),
  );
  let removed = 0;
  for (const file of readdirSync(OUT)) {
    if (referenced.has(file) || !ARTWORK_FILE_RE.test(file)) continue;
    unlinkSync(join(OUT, file));
    removed++;
  }
  if (removed) console.log(`  artwork: removed ${removed} unreferenced file(s)`);
}

async function main() {
  const urls = collectArtworkUrls();
  const urlSet = new Set(urls);
  mkdirSync(OUT, { recursive: true });

  const manifest = readManifest(MANIFEST);
  const thumbnails = readManifest(THUMBNAILS);
  for (const store of [manifest, thumbnails]) {
    for (const key of Object.keys(store)) {
      if (!urlSet.has(key)) delete store[key];
    }
  }

  const { toProcess, toFetch, failed: parseFailed } = planArtwork(
    urls,
    manifest,
    thumbnails,
  );
  const { buffers, failed: fetchFailed } = await fetchMissingBuffers(toFetch);
  const fetched = applyArtworkResults(toProcess, buffers, manifest, thumbnails);
  const srcsets = buildSrcsets(manifest, thumbnails);
  pruneUnreferenced(manifest, thumbnails, srcsets);

  writeFileSync(SRCSETS, `${JSON.stringify(srcsets, null, 2)}\n`);
  writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`, "utf-8");
  writeFileSync(THUMBNAILS, `${JSON.stringify(thumbnails, null, 2)}\n`, "utf-8");

  const details = [`${fetched} new`];
  if (fetchFailed > 0) details.push(`${fetchFailed} remote fallback`);
  if (parseFailed > 0) details.push(`${parseFailed} invalid`);
  console.log(
    `  artwork: ${Object.keys(manifest).length} cached (${details.join(", ")})`,
  );
  if (parseFailed > 0) process.exitCode = 1;
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  await main();
}
