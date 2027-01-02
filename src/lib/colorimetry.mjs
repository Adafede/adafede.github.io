/**
 * Pure IEC 61966-2-1 sRGB colorimetry and WCAG 2.1 contrast kernel.
 *
 * Precomputes a 256-entry IEEE-754 `Float64Array` linearization lookup table
 * (LUT) for 8-bit sRGB channels so luminance and contrast evaluations avoid
 * repeated `Math.pow` calls with zero precision loss relative to direct EOTF
 * evaluation.
 *
 * Uses ES built-ins only (no npm dependencies) so sandboxed tests importing
 * `src/lib/` outside the repository keep running cleanly.
 */

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * Exact IEEE-754 `float64` IEC 61966-2-1 EOTF lookup table for 8-bit sRGB
 * channel integers `0..255`.
 *
 * $$f(s) = \begin{cases}
 *   s / 12.92, & s \le 0.04045, \\
 *   ((s + 0.055) / 1.055)^{2.4}, & s > 0.04045.
 * \end{cases}$$
 */
export const SRGB8_LINEAR_LUT = new Float64Array(256);
for (let c = 0; c < 256; c++) {
  const s = c / 255;
  SRGB8_LINEAR_LUT[c] =
    s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/**
 * Parse a `#rgb` or `#rrggbb` hex color into a packed 24-bit integer
 * `(r << 16) | (g << 8) | b`. Throws `RangeError` for malformed input.
 */
export function parseHexRgb8(hex) {
  const raw = typeof hex === "string" ? hex : String(hex ?? "");
  const trimmed = raw.trim();
  const len = trimmed.length;
  if ((len !== 4 && len !== 7) || trimmed.charCodeAt(0) !== 0x23) {
    throw new RangeError(`Invalid hex color: ${hex}`);
  }
  if (!HEX_COLOR_RE.test(trimmed)) {
    throw new RangeError(`Invalid hex color: ${hex}`);
  }
  if (len === 4) {
    const r = Number.parseInt(trimmed[1], 16);
    const g = Number.parseInt(trimmed[2], 16);
    const b = Number.parseInt(trimmed[3], 16);
    return ((r * 17) << 16) | ((g * 17) << 8) | (b * 17);
  }
  return Number.parseInt(trimmed.slice(1), 16);
}

/**
 * Compute WCAG 2.1 relative luminance $Y \in [0, 1]$ from a packed 24-bit
 * sRGB integer `(r << 16) | (g << 8) | b`.
 */
export function luminanceFromPackedRgb8(rgb24) {
  return (
    0.2126 * SRGB8_LINEAR_LUT[(rgb24 >>> 16) & 255] +
    0.7152 * SRGB8_LINEAR_LUT[(rgb24 >>> 8) & 255] +
    0.0722 * SRGB8_LINEAR_LUT[rgb24 & 255]
  );
}

/** Compute WCAG 2.1 relative luminance $Y \in [0, 1]$ for a `#rgb` or `#rrggbb` hex color. */
export function luminance(hex) {
  return luminanceFromPackedRgb8(parseHexRgb8(hex));
}

/** Compute WCAG 2.1 contrast ratio in `[1, 21]` from two relative luminances. */
export function contrastFromLuminance(l1, l2) {
  return l1 >= l2 ? (l1 + 0.05) / (l2 + 0.05) : (l2 + 0.05) / (l1 + 0.05);
}

/** Compute WCAG 2.1 contrast ratio in `[1, 21]` between two hex colors. */
export function contrast(a, b) {
  return contrastFromLuminance(luminance(a), luminance(b));
}
