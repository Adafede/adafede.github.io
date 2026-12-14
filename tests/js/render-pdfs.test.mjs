import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { stagePdfs } from "../../scripts/build/render-pdfs.mjs";

test("stagePdfs copies CV and post PDFs and prunes stale post PDFs", () => {
  const dir = mkdtempSync(join(tmpdir(), "stage-pdfs-"));
  const pdfDir = join(dir, "pdfs");
  const assetsDir = join(dir, "assets");
  try {
    mkdirSync(join(pdfDir, "cv"), { recursive: true });
    mkdirSync(join(pdfDir, "posts"), { recursive: true });
    mkdirSync(join(assetsDir, "posts"), { recursive: true });

    writeFileSync(join(pdfDir, "cv", "cv.pdf"), "%PDF");
    writeFileSync(join(pdfDir, "cv", "cv-academic.pdf"), "%PDF");
    writeFileSync(join(pdfDir, "posts", "keep.pdf"), "%PDF");
    writeFileSync(join(pdfDir, "posts", "ignore.html"), "<html/>");
    writeFileSync(join(assetsDir, "posts", "stale.pdf"), "%PDF");

    const count = stagePdfs(pdfDir, assetsDir);

    assert.equal(count, 3);
    assert.equal(existsSync(join(assetsDir, "cv.pdf")), true);
    assert.equal(existsSync(join(assetsDir, "cv-academic.pdf")), true);
    assert.deepEqual(readdirSync(join(assetsDir, "posts")).sort(), ["keep.pdf"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stagePdfs is a no-op when pdfDir is absent", () => {
  const dir = mkdtempSync(join(tmpdir(), "stage-pdfs-missing-"));
  try {
    assert.equal(stagePdfs(join(dir, "missing"), join(dir, "assets")), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
