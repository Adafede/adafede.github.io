import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  copyFileSync,
  rmSync,
  readdirSync,
  cpSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import test from "node:test";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");

test("site data loads when the generated profiles.json is absent", async () => {
  const sandbox = mkdtempSync(join(tmpdir(), "site-data-"));
  try {
    const dataDir = join(sandbox, "src", "site", "_data");
    mkdirSync(dataDir, { recursive: true });
    cpSync(join(repo, "src", "lib"), join(sandbox, "src", "lib"), {
      recursive: true,
    });

    copyFileSync(
      join(repo, "src", "site", "_data", "site.js"),
      join(dataDir, "site.js"),
    );

    assert.equal(readdirSync(sandbox).includes("build"), false);

    const { default: site } = await import(
      pathToFileURL(join(dataDir, "site.js")).href
    );
    assert.equal(typeof site, "object", "site data must export an object");
    assert.ok(
      site.scholarUrl.startsWith("https://scholar.google.com/citations"),
      `unexpected scholarUrl: ${site.scholarUrl}`,
    );
    assert.ok(
      !site.scholarUrl.includes("?user="),
      `unexpected scholar query: ${site.scholarUrl}`,
    );
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("site data rejects a profiles.json that does not parse", async () => {
  const sandbox = mkdtempSync(join(tmpdir(), "site-data-bad-"));
  try {
    const dataDir = join(sandbox, "src", "site", "_data");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(join(sandbox, "build", "content"), { recursive: true });
    cpSync(join(repo, "src", "lib"), join(sandbox, "src", "lib"), {
      recursive: true,
    });
    copyFileSync(
      join(repo, "src", "site", "_data", "site.js"),
      join(dataDir, "site.js"),
    );
    writeFileSync(join(sandbox, "build", "content", "profiles.json"), "{bad");

    const { default: site } = await import(
      pathToFileURL(join(dataDir, "site.js")).href
    );
    assert.throws(() => site.scholarUrl, /unreadable profiles file/);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
