import { strict as assert } from "node:assert";
import test from "node:test";

import {
  contrast,
  extractTokens,
  luminance,
} from "../../scripts/checks/contrast.mjs";

test("luminance and contrast match independent WCAG 2.1 oracle values", () => {
  // Exact endpoints
  assert.equal(luminance("#000000"), 0);
  assert.equal(luminance("#ffffff"), 1);
  assert.equal(contrast("#000000", "#ffffff"), 21);

  // sRGB piecewise linear branch (10/255 <= 0.04045)
  const expectedTen = (10 / 255) / 12.92;
  assert.ok(Math.abs(luminance("#0a0a0a") - expectedTen) < 1e-12);

  // First 8-bit integer step above 0.04045 switches to the gamma branch (11/255 > 0.04045)
  const expectedEleven = ((11 / 255 + 0.055) / 1.055) ** 2.4;
  assert.ok(Math.abs(luminance("#0b0b0b") - expectedEleven) < 1e-12);

  // sRGB gamma branch (118/255 > 0.04045)
  const expectedGray = ((118 / 255 + 0.055) / 1.055) ** 2.4;
  assert.ok(Math.abs(luminance("#767676") - expectedGray) < 1e-12);
  const expectedGrayContrast = 1.05 / (expectedGray + 0.05);
  assert.ok(Math.abs(contrast("#767676", "#ffffff") - expectedGrayContrast) < 1e-10);
});

test("extractTokens ignores commented-out declarations and merges multiple :root blocks", () => {
  const css = `
:root {
  /* --bg: #000000; */
  --bg: #faf8f5;
  --text: #1b1a17;
}
:root {
  --link: #095275;
}
@media (prefers-color-scheme: dark) {
  :root {
    /* --text: #000000; */
    --bg: #100f12;
    --text: #ecebe7;
    --link: #8ccbef;
  }
}
`;
  const themes = extractTokens(css);
  assert.equal(themes.light.bg, "#faf8f5");
  assert.equal(themes.light.link, "#095275");
  assert.equal(themes.dark.bg, "#100f12");
  assert.equal(themes.dark.text, "#ecebe7");
  assert.equal(themes.dark.link, "#8ccbef");
});

test("luminance rejects malformed hex colors instead of coercing to black", () => {
  assert.throws(() => luminance("not-hex"), RangeError);
  assert.throws(() => luminance("#12345"), RangeError);
  assert.throws(() => luminance("#ggg"), RangeError);
});
