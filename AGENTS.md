# AGENTS.md

## Stack
Eleventy 3 (JS site) + Quarto/LaTeX (PDFs only) + Python 3.14 build scripts.
Bun 1.4+ (package manager, script runner), Node 26+ (runtime for `node` calls),
`uv`, `quarto` optional for HTML work.

## Setup
```sh
bun install --frozen-lockfile && uv sync
```

## Verify — start here
```sh
bun run test                                # pytest, then node --test; ~3s
bun run build:eleventy && bun run check     # links + rdfa + rdfa graph + document + contrast, ~3s
bun run lint                                # the full prek hook set, ~17s
```

`bun run check` reads `_eleventy_site/`, so **build first or you validate stale HTML**.
With no build output the validators exit 2 with "Build first"; they never pass on an empty dir.

Fast subsets:
```sh
uv run pytest tests/test_url_utils.py -q            # one file
uv run pytest tests/test_url_utils.py -k test_url_has_host -q   # one test
node --test tests/bib.test.mjs                      # one JS file

bun run lint -- check-agent-docs                    # one hook
uv run --with ruff ruff check .                     # one linter
uv run --with ruff ruff format --check .
uv run deptry .
uv run --with typos typos

bun run check:links                                 # the dir is already in package.json
node scripts/site/check-links.mjs _eleventy_site    # …or pass it directly when you want a
node scripts/site/check-rdfa.mjs _eleventy_site    #   different output dir
bun run check:rdfa-graph                            # parse the RDFa, check the triples
node scripts/site/check-document.mjs _eleventy_site
node scripts/site/render-pdfs.mjs --dry-run         # list the PDFs that would render
bun run check:agent-docs                            # AGENTS.md still resolves
bun run check:agent-endpoints                       # published agent URLs still resolve
```
Only `check-links.mjs`, `check-rdfa.mjs`, `check-document.mjs`, and
`check-agent-endpoints.mjs` accept an output directory (`process.argv.slice(2)`);
`check-agent-endpoints.mjs` also accepts `--if-built`. `render-pdfs.mjs` takes
`--dry-run` and `check-agent-docs.mjs` takes doc filenames; the remaining
`scripts/site/*.mjs` validators take no arguments.

Build:
```sh
bun run build:all        # PDFs -> sync:content -> eleventy (CI + deploy)
bun run clean            # drop _site/, _eleventy_site/, public/, build/
bun run dev              # eleventy --serve
```

`bun run clean` matters because none of the build steps empty their output.
Eleventy's passthrough copy and `inline-css.mjs` overwrite the files they touch
and leave the rest, so a file that stops being generated (an inlined sheet, a
deleted script) lingers. The CI build starts from a clean checkout, so a stale
local output never reaches Pages — but it will mislead `bun run check`, which
reads `_eleventy_site/`.

## Definition of done
1. `bun run test` passes.
2. `bun run build:eleventy && bun run check` passes against a **fresh** build.
3. `bun run check:agent-endpoints` passes — it needs the build from step 2.
4. `bun run lint` passes. CI runs it too, so a local skip is a CI failure.
5. If you touched `_includes/entities/` or a `.qmd`, the change flows through
   `bun run sync:content` — never patch `src/content/` directly.
6. Commit messages are Conventional Commits (`feat:`, `fix:`, `chore(scope):`).

## Repo map
- `eleventy.config.mjs` (~800 lines) — filters, collections, transforms,
  and markdown-it wiring. Read it by line range, never whole.
- `src/eleventy/**` — Nunjucks templates (`src/eleventy/pages/`, `src/eleventy/_includes/`) and `_data/*.js`.
- `src/eleventy/static/` — passthrough assets, including the logo set.
- `src/lib/*.mjs` — pure JS helpers (`bib`, `citations`, `email`, `frontmatter`, `jsonFeed`, `markdown`, `prefixes`, `rdfaRel`).
- `src/styles/global.css` (~2500 lines) — the whole design system as CSS custom properties.
- `src/content/**` — GENERATED, gitignored. Never edit.
- `scripts/site/check_rdfa_graph.py` — the RDFa graph validator (pyRdfa); reads
  `_eleventy_site/`, takes no arguments.
- `scripts/site/*.py` — content pipeline: `migrate_posts`, `_frontmatter`, `optimize_images`,
  `build_talkmap`, `build_expertise`, `academic_cv` (runs in `cv-academic.qmd`'s python cell),
  `optimize_artwork` (runs from `fetch-artwork.mjs`).
- `scripts/site/*.mjs` — build steps + eight `check-*.mjs` validators (`check-a11y`,
  `check-agent-docs`, `check-agent-endpoints`, `check-contrast`, `check-document`,
  `check-links`, `check-no-local-paths`, `check-rdfa`).
- `filters/*.lua` + `_extensions/cito/` — live Pandoc/Quarto Lua filters used when
  rendering PDFs (with `cv/template.tex` and `cv/styles.lua`).
- `scripts/{services,infrastructure,utilities}/*.py`, `scripts/{prerender,postrender}.py` —
  legacy Quarto HTML pipeline (used only by `.forgejo/workflows/publish.yml`;
  skipped under `PDF_ONLY=1` on GitHub).
- `scripts/config.py`, `scripts/url_utils.py` — shared config and URL helpers.
- `_includes/entities/{authors,affiliations}/*.yml` — content source of truth for
  people and affiliations.
- `_cache/*.json` — committed caches (geocode, expertise).
- `.well-known/`, `llm.txt`, `llms.txt`, `llms-full.txt`, `humans.txt` — published
  as site resources (`_quarto.yml`), so their URLs are part of the published API.
- Output: `_eleventy_site/` (HTML), `_site/` (PDFs), `public/` (staging).
  `render-pdfs.mjs` prunes `_site/` back to the four PDFs it renders: Quarto is
  a *website* project, so a `--to pdf` render also copies the whole repo tree
  into `_site/` (~9 MB of `src/`, `public/`, `site_libs/`, stale HTML) that
  nothing reads.

## Conventions that differ from defaults
- Accessibility target is WCAG 2 **AAA** on every page: `bun run check:a11y`
  (needs the site served on port 8080) runs pa11y over every built page.
- Links never open a new tab: no `target` attribute anywhere (WCAG 3.2.5, G200).
  The build marks external links `rel="external"`, which carries the ↗ cue.
  `check-document.mjs` fails on any `target`, and on two links with the same
  accessible name and different destinations (2.4.9): give such links an
  `aria-label` or hidden text that names which one they are.
- Python: full type hints, `from __future__ import annotations`, `logging` not print,
  docstrings on every public function. `ruff` target is pinned to py313 on purpose
  (py313 target is deliberate — do not "fix" it, see `pyproject.toml`).
- Tests: `pytest` with `tests/conftest.py`; behaviour-named test functions.
  Python tests are `test_*.py`, JS tests are `*.test.mjs` (not `test_*.js`).
- Eleventy HTML CSS lives in `src/styles/global.css`; the PDFs use LaTeX styling in
  `cv/template.tex` and `posts/latex-header.tex`. `_freeze/` is unused by CSS.
- Authors and affiliations referenced by `.qmd` posts have records in `_includes/entities/{authors,affiliations}/*.yml`.
- Two build pipelines exist on purpose — `.github/workflows/publish.yml` runs
  `bun run build:all`, `.forgejo/workflows/publish.yml` still runs the legacy
  `uv run quarto render`. Read `README.md` "Deploy" before editing either.

## Pitfalls found in the 2026-11 audit
- Run `bun run sync:content` whole, never `migrate_posts.py` alone: `optimize_images.py`
  rewrites the `.png` refs to `.webp` with sizes; skipping it fails `check:document`.
- `tests/{sitemap,listing-feeds,rendered-content}.test.mjs` read `src/content/` and
  `_eleventy_site/`. Locally they skip (with the reason) when that output is
  missing or older than its sources (`tests/build-state.mjs`); with `CI` set they
  always run. Skipped tests (e.g., "skipped 7") in `bun run test` mean rebuild, not pass.
- `tests/site_data.test.mjs` sandboxes only `src/lib/` and `src/eleventy/_data/site.js`,
  so `src/lib/prefixes.mjs` (and any module `site.js` imports) must not import from
  `scripts/site/`.
- Do not strip `'`/`"` to dodge escaping. Nunjucks escapes once; `check-document.mjs`
  fails on double-escaped text. Stripping them corrupted published descriptions.
- Prefer failing loudly to `catch { return {} }`: a swallowed parse error ships a
  green build with wrong output.
- `README.md` is checked by `bun run check:agent-docs` too: every bun script named there
  must exist in `package.json`.
- Commits: Conventional Commits, no AI attribution trailers.

## Do not touch
- `src/content/`, `_eleventy_site/`, `public/`, `build/` — generated, and ignored
  by git. An edit there is silently overwritten by the next `bun run sync:content`.
- `_cache/*.json` — committed cache; delete deliberately, never hand-edit.
- `cv.tex`, `cv-academic.tex` — Quarto output, also gitignored.
- `.venv/`, `node_modules/`, `.quarto/`, `_freeze/`.

## Navigation
1. `rg` with tight globs first: get filenames and counts, then drill into a line range.
   Never read a whole large file; never read generated output.
2. When available, use the global `codebase-memory-mcp` MCP tools (`search_graph`,
   `trace_path`, `get_architecture`) for symbol, call-chain, and template/code
   structure queries before grepping raw files. The background daemon keeps the
   index current automatically.
3. Quiet flags, summarize output, report only failures. Target one test, not the
   suite, unless at a pass boundary.
4. Keep every command and path in this file runnable — `bun run check:agent-docs`
   enforces it, and runs in pre-commit and CI.

## Anti-drift gates
Every check below runs without arguments, and is wired into pre-commit or CI:

| Check | Guards |
| ----- | ------ |
| `bun run check:agent-docs` | every command and path named in this file resolves |
| `bun run check:local-paths` | no tracked file contains an absolute home-directory path (`/Users/…`, `C:\Users\…`, `/home/…`) |
| `bun run check:agent-endpoints` | the URLs published under `.well-known/` and `llm*.txt` still exist; `llm.txt` still matches `llms.txt` |
| `bun run lint` | ruff, ruff-format, deptry, ty, typos, vale, zizmor, panache |

If one of these fails, fix the file it names — do not weaken the check.
