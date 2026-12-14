/**
 * Caches article and varia artwork locally.
 *
 * Those images are declared in the Quarto sources as absolute URLs on
 * Wikimedia, GitHub raw, arXiv's CDN and publisher sites. Hotlinking them means
 * page loads trigger requests to unrelated third parties, including one source
 * serving a 690 KB GIF, and Lighthouse rightly dings the pages for third-party
 * cookies.
 *
 * So the files are fetched once at build time into build/assets/images/artwork/ and
 * the templates prefer the local copy. Falls back to the remote URL when the
 * fetch failed or has not run, so an offline build still produces a working
 * page rather than a broken image.
 *
 * Writes manifest.json, thumbnails.json, srcsets.json under build/assets/images/artwork/.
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
import { dirname, extname, join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseFrontmatter } from "../../src/lib/frontmatter.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONTENT = join(ROOT, "build", "content");
const OUT = join(ROOT, "build", "assets", "images", "artwork");
const MANIFEST = join(OUT, "manifest.json");
const THUMBNAILS = join(OUT, "thumbnails.json");

/** Only these are cached; anything else is not ours to mirror. */
const CACHEABLE =
  /^https:\/\/(upload\.wikimedia\.org|raw\.githubusercontent\.com|ars\.els-cdn\.com|media\.springernature\.com|pharma\.unibas\.ch)\//;

const contentFiles = [];
for (const section of ["articles", "varia"]) {
  const dir = join(CONTENT, section);
  if (!existsSync(dir)) continue;
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const path = join(d, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (path.endsWith(".md")) contentFiles.push(path);
    }
  };
  walk(dir);
}

const urls = new Set();
for (const file of contentFiles) {
  const { data } = parseFrontmatter(readFileSync(file, "utf-8"));
  const image = typeof data.image === "string" ? data.image.trim() : "";
  if (image && CACHEABLE.test(image)) {
    urls.add(image);
  }
}

mkdirSync(OUT, { recursive: true });

/** Reuse a previous run's manifest so a failed fetch does not lose a good copy. */
const readManifest = (path) => {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch (error) {
    throw new Error(`${path}: unreadable artwork manifest`, { cause: error });
  }
};
const manifest = readManifest(MANIFEST);
const thumbnails = readManifest(THUMBNAILS);

for (const store of [manifest, thumbnails]) {
  for (const key of Object.keys(store)) {
    if (!urls.has(key)) delete store[key];
  }
}

function runOptimizeArtwork(sourceExt, stem, buffer, targetPath, maxSide) {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "site-artwork-"));
  const source = join(temporaryDirectory, `${stem}${sourceExt}`);
  try {
    writeFileSync(source, buffer);
    const result = spawnSync(
      "uv",
      [
        "run",
        "python",
        "scripts/build/optimize_artwork.py",
        source,
        targetPath,
        ...(maxSide ? [String(maxSide)] : []),
      ],
      { cwd: ROOT, encoding: "utf-8" },
    );
    if (result.error) throw result.error;
    return result;
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

let fetched = 0;
let failed = 0;

for (const url of urls) {
  const stem = createHash("sha256").update(url).digest("hex").slice(0, 16);
  let extension;
  try {
    extension = (extname(new URL(url).pathname) || ".img").toLowerCase();
  } catch {
    // The CACHEABLE test already requires an absolute https URL, so this is a
    // malformed one. Skip it and say so rather than aborting the fetch loop.
    failed++;
    console.log(`  ! skipping unparsable artwork URL: ${url}`);
    continue;
  }
  const cachedName = manifest[url]?.replace(/^\/images\/artwork\//, "");
  const cached = cachedName ? join(OUT, cachedName) : null;
  // Vectors are never rasterized. A size threshold does not make that safe, it
  // just makes it inconsistent: the same logo is a vector in one article and a
  // 320px blur in another, the blur is soft on a 2x screen, and it cannot be
  // enlarged or reused. So the only previews here are for artwork that arrived
  // as raster to begin with.
  const needsRasterThumb = extension === ".png";
  const thumbnailName = `${stem}-thumb-512-fit.webp`;
  const cachedThumbnailName = thumbnails[url]?.replace(
    /^\/images\/artwork\//,
    "",
  );
  const hasThumbnail =
    cachedThumbnailName === thumbnailName &&
    existsSync(join(OUT, thumbnailName));

  let buffer;
  if (!needsRasterThumb && thumbnails[url]) {
    // The vector is cheap enough to send as it is, so the raster preview is no
    // longer wanted: drop the mapping and the file. Without this the entry
    // survives from a run when the threshold was different, and the card keeps
    // serving a 320px raster of artwork that was never heavy.
    const stale = join(
      OUT,
      thumbnails[url].replace(/^\/images\/artwork\//, ""),
    );
    if (existsSync(stale)) unlinkSync(stale);
    delete thumbnails[url];
  }
  if (
    cached &&
    existsSync(cached) &&
    (extension !== ".gif" || cachedName === `${stem}-thumb.webp`) &&
    (!needsRasterThumb || hasThumbnail)
  ) {
    continue;
  }
  if (needsRasterThumb && !hasThumbnail) delete thumbnails[url];
  if (
    cached &&
    existsSync(cached) &&
    (extname(cached) === ".gif" || needsRasterThumb)
  ) {
    buffer = readFileSync(cached);
  } else {
    try {
      const response = await fetch(url, {
        // Wikimedia (and others) throttle the generic Node user agent with
        // 503s; their policy asks clients to name themselves.
        headers: { "User-Agent": "adafede.github.io-build (+https://adafede.github.io)" },
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      buffer = Buffer.from(await response.arrayBuffer());
    } catch (error) {
      failed++;
      console.log(`  ! could not cache ${url}: ${error.message}`);
      delete manifest[url];
      continue;
    }
  }

  let name = `${stem}${extension}`;
  let wroteTarget = false;
  try {
    // SVGs are written through byte for byte: no path-data rewriting, because
    // anything that rewrites it corrupts this artwork (see below).
    if (name.endsWith(".svg")) {
      // Nothing to do; `buffer` is already what was downloaded.
    } else if (needsRasterThumb) {
      const result = runOptimizeArtwork(
        ".png",
        stem,
        buffer,
        join(OUT, thumbnailName),
      );
      if (result.status === 0) {
        thumbnails[url] = `/images/artwork/${thumbnailName}`;
      } else if (result.status !== 2) {
        throw new Error(
          `Artwork thumbnail generation failed: ${result.stderr || result.status}`,
        );
      } else {
        console.log(`  = kept original PNG (no smaller WebP preview): ${url}`);
      }
    } else if (extension === ".gif") {
      const optimizedName = `${stem}-thumb.webp`;
      const result = runOptimizeArtwork(
        ".gif",
        stem,
        buffer,
        join(OUT, optimizedName),
      );
      if (result.status === 0) {
        name = optimizedName;
        wroteTarget = true;
      } else if (result.status !== 2) {
        throw new Error(
          `GIF optimization failed: ${result.stderr || result.status}`,
        );
      } else {
        console.log(
          `  = kept original GIF (animated or cwebp unavailable): ${url}`,
        );
      }
      if (cached && cached !== join(OUT, name) && existsSync(cached))
        unlinkSync(cached);
    }

    if (!wroteTarget) writeFileSync(join(OUT, name), buffer);

    manifest[url] = `/images/artwork/${name}`;
    fetched++;
    console.log(
      `  + ${name} (${Math.round(statSync(join(OUT, name)).size / 1024)} KB) <- ${url}`,
    );
  } catch (error) {
    throw new Error(`Could not store artwork ${url}: ${error.message}`, {
      cause: error,
    });
  }
}

// A 256px sibling for every raster preview, offered next to it in `srcset`: a
// 1x screen needs half the 512px preview for the same 11rem box. Made from the
// preview itself, which is always on disk, so cached entries get one too.
// Vectors have no preview and need none.
const SRCSETS = join(OUT, "srcsets.json");
const srcsets = {};
const previews = new Set(
  [...Object.values(thumbnails), ...Object.values(manifest)].filter((path) =>
    /-thumb(-512-fit)?\.webp$/.test(path),
  ),
);
for (const preview of previews) {
  const previewFile = preview.replace(/^\/images\/artwork\//, "");
  const smallFile = previewFile.replace(/\.webp$/, "-256.webp");
  const small = join(OUT, smallFile);
  if (!existsSync(small)) {
    const result = runOptimizeArtwork(
      ".webp",
      previewFile.slice(0, 16),
      readFileSync(join(OUT, previewFile)),
      small,
      256,
    );
    if (result.status === 2) continue; // already that small: one size is enough
    if (result.status !== 0) {
      throw new Error(
        `Small artwork preview failed for ${previewFile}: ${result.stderr || result.status}`,
      );
    }
  }
  srcsets[preview] = `/images/artwork/${smallFile}`;
}
writeFileSync(SRCSETS, `${JSON.stringify(srcsets, null, 2)}\n`);

// Previews from an earlier naming scheme, matched by no mapping above. They are
// never referenced and never will be; OUT is a build artifact, so removing them
// here is enough.
const referenced = new Set(
  [
    ...Object.values(manifest),
    ...Object.values(thumbnails),
    ...Object.values(srcsets),
  ].map((url) =>
    url.replace(/^\/images\/artwork\//, ""),
  ),
);
let removed = 0;
for (const file of readdirSync(OUT)) {
  if (referenced.has(file)) continue;
  if (!/^[\da-f]{16}(-thumb(-\d+)?(-\w+)?(-256)?)?\.(svg|png|gif|webp)$/.test(file))
    continue;
  unlinkSync(join(OUT, file));
  removed++;
}
if (removed) console.log(`  artwork: removed ${removed} unreferenced file(s)`);

writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`, "utf-8");
writeFileSync(THUMBNAILS, `${JSON.stringify(thumbnails, null, 2)}\n`, "utf-8");
console.log(
  `  artwork: ${Object.keys(manifest).length} cached (${fetched} new, ${failed} failed)`,
);
if (failed > 0) {
  process.exitCode = 1;
}

/*
 * Why the SVG branch above writes the download through untouched.
 *
 * It used to round every number in a <path d> to a fixed number of decimals,
 * which is a real saving and quietly corrupts artwork. Rounding perturbs each
 * vertex independently, and the outlines here are traced glyphs and text-as-
 * paths: a perturbed outline self-intersects, and the default nonzero fill rule
 * then paints the interior solid. The TIMA logo lost its lettering to black
 * blobs, and the LOTUS and Wikidata marks went with it.
 *
 * Making the precision depend on the viewBox did not rescue it either — it only
 * moved the damage. Anything that rewrites path data has this failure mode, so
 * the coordinates are left exactly as authored.
 *
 * There is little left to reclaim: these files are already minified, and their
 * comments are worth well under 1% of their size. The honest trade is a larger
 * file, not a mangled logo. Rasterising would shrink them further but needs a
 * native dependency, and would lose the scaling these are used at.
 */
