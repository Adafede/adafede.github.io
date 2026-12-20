/**
 * Records the intrinsic size of every cached artwork file.
 *
 * The varia cards render one artwork each, and the artwork is a mix of wide
 * logos, square app icons and tall diagrams. Every one of them was being given
 * the same 576x324 box, which is a shape none of them actually is: a square logo
 * in a 16:9 box is letterboxed into a wide band of empty background, and reads
 * as an image that failed to load rather than one that loaded correctly.
 *
 * So the size is measured here, from the file, and rendered onto the <img> as
 * the real width and height. That keeps the browser's layout reservation honest
 * and lets the card take the shape of the artwork instead of forcing the
 * artwork into a shape of the card's.
 *
 * Writes build/assets/images/artwork/sizes.json, read by the `artworkSize` filter.
 * Measured from the files on disk every run, never from a previous record, so
 * an edited or re-fetched image cannot keep a stale size.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUT = join(ROOT, "build", "assets", "images", "artwork");
const SIZES = join(OUT, "sizes.json");

/** Lengths inside an SVG can carry a unit; CSS absolute units all resolve against 96dpi. */
const UNITS = {
  "": 1,
  px: 1,
  pt: 96 / 72,
  pc: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
};

/**
 * The intrinsic size of an SVG.
 *
 * The viewBox is preferred over width/height: it is the coordinate system the
 * artwork is actually drawn in, so it is the ratio that survives resizing.
 * width/height are only consulted when there is no viewBox, and then only when
 * they are absolute lengths — a percentage width describes no fixed shape.
 */
function svgSize(buffer) {
  let root = /<svg\b[^>]*>/i.exec(buffer.toString("utf-8", 0, 4096));
  if (!root && buffer.length > 4096) {
    root = /<svg\b[^>]*>/i.exec(buffer.toString("utf-8"));
  }
  if (!root) return null;
  const tag = root[0];

  const attr = (name) => {
    const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
    const raw = m ? (m[1] ?? m[2]) : null;
    return raw !== null ? raw.trim() : null;
  };

  const viewBox = attr("viewBox");
  if (viewBox) {
    const parts = viewBox.split(/[\s,]+/).map(Number);
    if (
      parts.length === 4 &&
      parts.every(Number.isFinite) &&
      parts[2] > 0 &&
      parts[3] > 0
    ) {
      return {
        width: Math.max(1, Math.round(parts[2])),
        height: Math.max(1, Math.round(parts[3])),
      };
    }
  }

  const absolute = (value) => {
    if (!value) return null;
    const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*([a-z%]*)$/i.exec(value);
    if (!m) return null;
    const unit = m[2].toLowerCase();
    if (!(unit in UNITS)) return null; // percentages and keywords: no fixed size
    return Number(m[1]) * UNITS[unit];
  };

  const width = absolute(attr("width"));
  const height = absolute(attr("height"));
  if (width > 0 && height > 0) {
    return {
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(height)),
    };
  }
  return null;
}

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

/**
 * The intrinsic size of a PNG, from the IHDR chunk.
 *
 * IHDR is always the first chunk and always 13 bytes, so this needs no image
 * library and no decode — just the header. Width and height are big-endian
 * uint32 at offsets 16 and 20.
 */
function pngSize(buffer) {
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE))
    return null;
  if (buffer.toString("ascii", 12, 16) !== "IHDR") return null;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

function gifSize(buffer) {
  if (buffer.length < 10) return null;
  const header = buffer.toString("ascii", 0, 6);
  if (header !== "GIF87a" && header !== "GIF89a") return null;
  const width = buffer.readUInt16LE(6);
  const height = buffer.readUInt16LE(8);
  return width > 0 && height > 0 ? { width, height } : null;
}

function jpegSize(buffer) {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= buffer.length) {
    if (buffer[offset] !== 0xff) break;
    while (offset < buffer.length && buffer[offset] === 0xff) offset++;
    if (offset >= buffer.length) break;
    const marker = buffer[offset++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > buffer.length) break;
    const length = buffer.readUInt16BE(offset);
    if (length < 2 || offset + length > buffer.length) break;
    const isSof =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    if (isSof && length >= 7) {
      const height = buffer.readUInt16BE(offset + 3);
      const width = buffer.readUInt16BE(offset + 5);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    offset += length;
  }
  return null;
}

/** Intrinsic dimensions for VP8, VP8L and VP8X WebP files. */
function webpSize(buffer) {
  if (
    buffer.length < 12 ||
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WEBP"
  )
    return null;
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const type = buffer.toString("ascii", offset, offset + 4);
    const length = buffer.readUInt32LE(offset + 4);
    const data = offset + 8;
    if (data + length > buffer.length) break;
    if (
      type === "VP8 " &&
      length >= 10 &&
      buffer[data + 3] === 0x9d &&
      buffer[data + 4] === 0x01 &&
      buffer[data + 5] === 0x2a
    ) {
      const width = buffer.readUInt16LE(data + 6) & 0x3fff;
      const height = buffer.readUInt16LE(data + 8) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (type === "VP8L" && length >= 5 && buffer[data] === 0x2f) {
      const bits = buffer.readUInt32LE(data + 1);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >>> 14) & 0x3fff) + 1,
      };
    }
    if (type === "VP8X" && length >= 10) {
      return {
        width: buffer.readUIntLE(data + 4, 3) + 1,
        height: buffer.readUIntLE(data + 7, 3) + 1,
      };
    }
    offset = data + length + (length % 2);
  }
  return null;
}

const sizes = {};
let measured = 0;
let unmeasured = 0;

if (!existsSync(OUT)) {
  console.error(
    `  ! ${OUT} does not exist; run scripts/build/fetch-artwork.mjs first`,
  );
  process.exit(1);
}

// Sorted so sizes.json has a stable key order across machines: the readdir
// order it would otherwise inherit is filesystem-dependent.
for (const name of readdirSync(OUT).sort()) {
  const lower = name.toLowerCase();
  const path = join(OUT, name);
  if (lower.endsWith(".json")) continue;
  const buffer = readFileSync(path);
  const size = lower.endsWith(".svg")
    ? svgSize(buffer)
    : lower.endsWith(".png")
      ? pngSize(buffer)
      : lower.endsWith(".gif")
        ? gifSize(buffer)
        : lower.endsWith(".webp")
          ? webpSize(buffer)
          : lower.endsWith(".jpg") || lower.endsWith(".jpeg")
            ? jpegSize(buffer)
            : null;
  if (size) {
    sizes[name] = size;
    measured++;
  } else {
    unmeasured++;
    console.error(`  ! no intrinsic size measured for ${name}`);
    process.exitCode = 1;
  }
}

writeFileSync(SIZES, `${JSON.stringify(sizes, null, 2)}\n`, "utf-8");
console.log(
  `  artwork sizes: ${measured} measured${unmeasured ? `, ${unmeasured} unmeasured` : ""}`,
);
