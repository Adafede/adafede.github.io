# AGENTS.md

## Stack
Eleventy 3 (HTML site) + Quarto/LaTeX (PDFs only) + Python 3.14 build scripts.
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

`bun run check` reads `dist/`, so **build first or you validate stale HTML**.
With no build output the validators exit 2 with "Build first"; they never pass on an empty dir.

Fast subsets:
```sh
uv run pytest tests/python/test_entities.py -q
node --test tests/js/bib.test.mjs

bun run lint -- check-agent-docs
uv run --with ruff ruff check .
uv run --with ruff ruff format --check .
uv run deptry .
uv run --with typos typos --config config/typos.toml

bun run check:links                                 # dist is passed in package.json
node scripts/checks/links.mjs dist                  # …or pass another dir directly
node scripts/checks/rdfa.mjs dist
bun run check:rdfa-graph                            # parse the RDFa, check the triples
node scripts/checks/document.mjs dist
node scripts/build/render-pdfs.mjs --dry-run         # list the PDFs that would render
bun run check:agent-docs                            # AGENTS.md & README.md still resolve
bun run check:agent-endpoints                       # published agent URLs still resolve
```
Only `links.mjs`, `rdfa.mjs`, `document.mjs`, and `agent-endpoints.mjs` accept an
output directory (`process.argv.slice(2)`); `agent-endpoints.mjs` also accepts
`--if-built`. `render-pdfs.mjs` takes `--dry-run` / `--require-quarto` and
`agent-docs.mjs` takes doc filenames; the remaining validators take no arguments.

Build:
```sh
bun run build:all        # PDFs -> sync:content -> eleventy (CI + deploy)
bun run clean            # drop build/, dist/
bun run dev              # eleventy --serve
```

`bun run clean` matters because Eleventy does not empty `dist/` between builds.
The CI build starts from a clean checkout, so stale output never reaches Pages —
but locally it can mislead `bun run check`.

## Definition of done
1. `bun run test` passes.
2. `bun run build:eleventy && bun run check` passes against a **fresh** build.
3. `bun run check:agent-endpoints` passes — it needs the build from step 2.
4. `bun run lint` passes. CI runs it too, so a local skip is a CI failure.
5. Never patch `build/` or `dist/` directly; edit `content/`, `src/`, or `static/`.
6. Commit messages are Conventional Commits (`feat:`, `fix:`, `chore(scope):`).

## Repo map
- `eleventy.config.mjs` (~80 lines) — slim Eleventy entry point wiring
  `src/eleventy/{markdown,transforms,collections,filters,shortcodes}.mjs`.
- `src/site/` — Nunjucks templates (`src/site/pages/`, `src/site/_includes/`) and `_data/*.js`.
- `src/lib/` — pure JS helpers (`bib`, `citations`, `email`, `frontmatter`, `html`, `jsonFeed`, `markdown`, `prefixes`, `rdfaRel`).
- `src/styles/` — modular CSS (`src/styles/main.css`, `src/styles/tokens.css`,
  `src/styles/base.css`, `src/styles/layout.css`, `src/styles/listings.css`,
  `src/styles/pages.css`, `src/styles/responsive.css`).
- `content/` — single source of truth for authored `.qmd` pages, `content/entities/{authors,affiliations}/*.yml`, `content/_quarto.yml` (PDF-only), and `content/_extensions/`.
- `static/` — single source of truth for static web-root assets (`.well-known/`, `images/`, `logos/`, `llm*.txt`, `robots.txt`, `humans.txt`, `_headers`, `site.webmanifest`).
- `data/` — committed datasets and caches (`expertise.json`, `geocache.json`, `world-land.json`).
- `config/` — explicit tool configs (`pa11yci.json`, `typos.toml`, `vale.ini`); autodiscovered dotfiles (`.panache.toml`, `.tombi.toml`) stay at root.
- `docs/` — single current-state architecture guide (`docs/architecture.md`).
- `scripts/build/` — shared `paths.py`, content sync (`scripts/build/content/`), `academic_cv.py`, `build_talkmap.py`, `build_expertise.py`, `optimize_images.py`, `optimize_artwork.py`, `fetch-artwork.mjs`, `artwork-size.mjs`, `build-css.mjs`, `inline-css.mjs`, `render-pdfs.mjs`, `clean.mjs`.
- `scripts/checks/` — 9 validators (`a11y`, `agent-docs`, `agent-endpoints`, `contrast`, `document`, `links`, `no-local-paths`, `rdfa`, `rdfa_graph.py`).
- `tests/python/` and `tests/js/` — `pytest` and `node --test` suites.
- `build/` and `dist/` — GENERATED, gitignored. Never edit.

## Conventions that differ from defaults
- Accessibility target is WCAG 2 **AAA** on every page: `bun run check:a11y`
  (needs the site served on port 8080) runs pa11y over every built page.
- Links never open a new tab: no `target` attribute anywhere (WCAG 3.2.5, G200).
  The build marks external links `rel="external"`, which carries the ↗ cue.
  `scripts/checks/document.mjs` fails on any `target`, and on two links with the same
  accessible name and different destinations (2.4.9): give such links an
  `aria-label` or hidden text that names which one they are.
- Python: full type hints, `from __future__ import annotations`, `logging` not print,
  docstrings on every public function. `ruff` target is pinned to py313 on purpose
  (do not "fix" it, see `pyproject.toml`).
- Tests: `pytest` with `tests/python/conftest.py`; behaviour-named test functions.
  Python tests are `tests/python/test_*.py`, JS tests are `tests/js/*.test.mjs`.
- Eleventy HTML CSS lives in `src/styles/`; the PDFs use LaTeX styling in
  `content/cv/template.tex` and `content/posts/latex-header.tex`.
- Authors and affiliations referenced by `.qmd` posts have records in `content/entities/{authors,affiliations}/*.yml`.

## Pitfalls
- Run `bun run sync:content` whole, never `python -m scripts.build.content` alone:
  `optimize_images.py` rewrites screenshot refs to `.webp` with sizes; skipping it fails `check:document`.
- `tests/js/{sitemap,listing-feeds,rendered-content}.test.mjs` read `build/content/` and
  `dist/`. Locally they skip (with the reason) when that output is missing or older
  than its sources (`tests/js/build-state.mjs`); with `CI` set they always run.
  Skipped tests in `bun run test` mean rebuild, not pass.
- `tests/js/site_data.test.mjs` sandboxes only `src/lib/` and `src/site/_data/site.js`,
  so `src/lib/` must never import from `scripts/`.
- Do not strip `'`/`"` to dodge escaping. Nunjucks escapes once; `scripts/checks/document.mjs`
  fails on double-escaped text.
- Prefer failing loudly to `catch { return {} }`: a swallowed parse error ships a
  green build with wrong output.
- `README.md` is checked by `bun run check:agent-docs` too: every bun script named there
  must exist in `package.json`.
- Commits: Conventional Commits, no AI attribution trailers.

## Do not touch
- `build/`, `dist/` — generated and ignored by git.
- `data/expertise.json`, `data/geocache.json` — committed caches; update via `bun run refresh:data` (or `.github/workflows/refresh-data.yml`), never hand-edit.
- `.venv/`, `node_modules/`, `.quarto/`, `_freeze/`.

## Navigation
1. `rg` with tight globs first: get filenames and counts, then drill into a line range.
   Never read a whole large file; never read generated output.
2. When available, use the global `codebase-memory-mcp` MCP tools (`search_graph`,
   `trace_path`, `get_architecture`) for symbol, call-chain, and template/code
   structure queries before grepping raw files.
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
| `bun run check:agent-endpoints` | the URLs published under `static/.well-known/` and `static/llm*.txt` still exist; `llm.txt` still matches `llms.txt` |
| `bun run check:geocache` | every talk location in `content/talks/` is present in `data/geocache.json` |
| `bun run lint` | ruff, ruff-format, deptry, ty, typos, vale, zizmor, panache, check-geocache |

If one of these fails, fix the file it names — do not weaken the check.
