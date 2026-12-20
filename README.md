# adafede.github.io

Personal website of Adriano Rutz. The HTML site is built with
[Eleventy](https://www.11ty.dev/); the PDFs (CV and selected posts) are built
with [Quarto](https://quarto.org/) and LaTeX (`content/_quarto.yml`), so Quarto
stays scoped strictly to PDF rendering.

- **Content source of truth**: `.qmd` sources and
  `content/entities/{authors,affiliations}/*.yml`.
- **HTML site**: [Eleventy](https://www.11ty.dev/) reads Markdown and JSON
  migrated from `content/` into `build/content/` by `scripts/build/content/`.
- **PDFs**: `scripts/build/render-pdfs.mjs` runs `uv run quarto render --to pdf`
  inside `content/` for opted-in documents (`content/cv/cv.qmd`,
  `content/cv/cv-academic.qmd`, and posts with `format-links: [pdf]`). Quarto is
  optional for local HTML development.

## Install

```sh
# 1. Clone the repository
git clone https://github.com/adafede/adafede.github.io.git
cd adafede.github.io

# 2. Install JavaScript dependencies (requires Bun 1.4+ and Node.js 26+)
bun install --frozen-lockfile

# 3. Install Python dependencies (requires Python 3.14+ and uv)
uv sync
```

## Development

Run the Eleventy development server with hot reload:

```sh
bun run dev
```

Validate the built site (links, RDFa, document structure, contrast):

```sh
bun run check
```

Run the test suites (both run in CI):

```sh
bun run test            # both, in order

uv run pytest -q        # Python: the content pipeline and validators
node --test tests/js/   # JavaScript: helpers, data loaders, feeds, and validators
```

A few JavaScript tests read the generated `build/content/` and `dist/` outputs
rather than fixtures. When that output is missing, or older than the sources
it's built from, they skip with a note naming the command to run
(`bun run sync:content`, then `bun run build:eleventy`). With `CI` set they
always run.

## Build the whole website

One command builds everything (PDFs, content, and the Eleventy site) and is the
same command used locally and in CI/deploy:

```sh
bun run build:all
```

That runs, in order:

  | Step | Script                   | Produces                                                                                                                               |
  | ---- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
  | 1    | `bun run render-pdfs`    | `build/pdfs/*.pdf` staged to `build/assets/` (Quarto + LuaTeX; skipped if missing locally)                                             |
  | 2    | `bun run sync:content`   | `build/content/**`, `build/includes/**`, `build/assets/**`, and `build/styles.css`                                                     |
  | 3    | `bun run build:eleventy` | `dist/` (Eleventy + pruned inline CSS)                                                                                                 |

The PDF step runs **before** content sync on purpose: `scripts/build/content/`
only writes a `pdf:` link into a post's frontmatter when the staged PDF already
exists in `build/assets/posts/`, so reversing the order would drop every PDF
button.

### Other commands

  | Command                     | Purpose                                                            |
  | ----------------------      | -------------------------------------------------------------      |
  | `bun run dev`               | Serve Eleventy locally with hot reload.                            |
  | `bun run test`              | Run the Python and JavaScript test suites.                         |
  | `bun run build`             | Build only the Eleventy HTML site (no PDFs, no sync).              |
  | `bun run sync:content`      | Re-sync `build/content/` and generated assets only.                |
  | `bun run render-pdfs`       | Render only the Quarto PDFs.                                       |
  | `bun run refresh:data`      | Refresh `data/expertise.json` and `data/geocache.json`.            |
  | `bun run refresh:expertise` | Re-query Wikidata (via `QLever`) and update `data/expertise.json`. |
  | `bun run refresh:geocache`  | Look up missing talk locations into `data/geocache.json`.          |
  | `bun run check:geocache`    | Verify every talk location exists in `data/geocache.json`.         |
  | `bun run check`             | Validate links, RDFa, document structure, and color contrast.      |
  | `bun run check:a11y`        | Run pa11y (axe + HTMLCS, WCAG 2 AAA) over every built page.        |

`check:a11y` tests every `*.html` under `dist/` (discovered from the build
output) with the settings in `config/pa11yci.json`, on a site already served on
port 8080 (`bun run dev -- --port=8080`).

### Deploy

Both `.github/workflows/publish.yml` (GitHub Pages) and
`.forgejo/workflows/publish.yml` (Codeberg Pages) run `bun run build:all` with
`REQUIRE_PDFS=1` and deploy `dist/`.

`.github/workflows/site.yml` runs lint, tests, build, validators (including
`check:rdfa-graph`), and pa11y on pushes and pull requests without deploying.

`.github/workflows/refresh-data.yml` runs weekly (and on manual dispatch) to
refresh `data/expertise.json` and `data/geocache.json`, commit updates to
`main`, and trigger `.github/workflows/publish.yml`.

## CiTO annotations

`content/_extensions/cito/cito.lua` injects CiTO citation relations into the
Quarto PDFs. The Eleventy HTML build asserts the same relations as RDFa
(`cito:usesMethodIn`, `cito:citesAsRecommendedReading`, etc.), so the published
HTML and the PDFs carry consistent citation metadata.

## License

This project is licensed under the GNU Affero General Public License version 3
(AGPL-3.0). See [LICENSE](LICENSE) for the full license text.
