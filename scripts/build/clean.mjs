/**
 * Removes every generated build output (`build/` and `dist/`).
 *
 * Run: bun run clean   (then `bun run build:all` to rebuild)
 */
import { existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUTPUTS = ["build", "dist"];

let removed = 0;
for (const dir of OUTPUTS) {
  const target = join(ROOT, dir);
  if (!existsSync(target)) continue;
  try {
    rmSync(target, { recursive: true, force: true });
    removed++;
    console.log(`  - removed ${dir}/`);
  } catch (error) {
    console.error(`  ! could not remove ${dir}/: ${error.message}`);
    process.exitCode = 1;
  }
}

if (removed) {
  console.log(
    `  + cleaned ${removed} output director${removed === 1 ? "y" : "ies"}`,
  );
}
