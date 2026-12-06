# Open Human / Domain Questions

Unresolved items that require human verification against external registries or
a product ownership decision. Code omits optional fields or keeps documented
pipelines explicit rather than guessing or silencing failures.

## H-01: Missing external registry identifiers (ORCID, Wikidata QID, ROR)

- **Question**: What are the verified `orcid`, `qid`, or `ror` identifiers for
  the 32 entities and 2 articles listed below?
- **Options**:
  1. Supply verified identifiers in the listed YAML or `.qmd` frontmatter files.
  2. Confirm that an entity or article intentionally has no external record and
     remove it from this table.
- **Consequence of each**: Adding verified identifiers enables ORCID/Scholia/ROR
  links and RDFa `sameAs` / `resource` IRIs on generated pages; omitting them
  leaves those entries as plain names without external registry links.
- **Recommendation**: Curate verified IDs incrementally from ORCID, Wikidata,
  and ROR registries before removing entries from this list.
- **Affected code paths**: `scripts/site/migrate_posts.py` (`build_frontmatter`,
  `migrate_articles`), `eleventy.config.mjs` (`authorList`,
  `renderAffiliationSpan`), `src/eleventy/pages/article.njk`.

### Affiliations missing `ror` / `qid` (2 files)

  | File                                          | Missing fields |
  | --------------------------------------------- | -------------- |
  | `_includes/entities/affiliations/mzio.yml`    | `ror`, `qid`   |
  | `_includes/entities/affiliations/tradall.yml` | `ror`          |

### Authors missing `orcid` / `qid` (30 files)

  | File                                                                       | Missing fields |
  | ---                                                                        | ---            |
  | `_includes/entities/authors/AdrienJagora_parissaclay_biocis.yml`           | `orcid`        |
  | `_includes/entities/authors/AleksandraKorenskaia_tuebingen_imit_ibmi.yml`  | `qid`          |
  | `_includes/entities/authors/AnnaMMoehler_hannover_orgchem.yml`             | `qid`          |
  | `_includes/entities/authors/ByungTaeLee_kaist_ias.yml`                     | `qid`          |
  | `_includes/entities/authors/CesarAguilar_monterrey_igl.yml`                | `qid`          |
  | `_includes/entities/authors/DanielAkiyama_unicamp_chem.yml`                | `qid`          |
  | `_includes/entities/authors/EstebanCharriaGiron_MULTI.yml`                 | `qid`          |
  | `_includes/entities/authors/HannahAugustijn_MULTI.yml`                     | `qid`          |
  | `_includes/entities/authors/HeinerWeddeling_basel_pharmbio_hamburger.yml`  | `qid`          |
  | `_includes/entities/authors/HellenBertolettiBarbieri_unicamp_chem.yml`     | `qid`          |
  | `_includes/entities/authors/IvanoTonutti_tradall.yml`                      | `orcid`        |
  | `_includes/entities/authors/JenniferGerke_hannover_orgchem.yml`            | `qid`          |
  | `_includes/entities/authors/JiYeonHwang_frederick_mtp.yml`                 | `qid`          |
  | `_includes/entities/authors/JinNoh_ikiam.yml`                              | `orcid`, `qid` |
  | `_includes/entities/authors/JingweiYu_sustech_plantfood.yml`               | `qid`          |
  | `_includes/entities/authors/JudithSzenei_dtu_biosustain.yml`               | `qid`          |
  | `_includes/entities/authors/JulioCesarJeronimoBarbosa_unicamp_chem.yml`    | `qid`          |
  | `_includes/entities/authors/KyunghaLee_sookmyung_seoul.yml`                | `orcid`, `qid` |
  | `_includes/entities/authors/LatikaRao_nabi_complab.yml`                    | `qid`          |
  | `_includes/entities/authors/MohitPanghal_nabi_complab.yml`                 | `qid`          |
  | `_includes/entities/authors/MohsenBagheri_MULTI.yml`                       | `orcid`        |
  | `_includes/entities/authors/NavneetKaur_nabi_complab.yml`                  | `qid`          |
  | `_includes/entities/authors/NikaSokolova_groningen_chempharm.yml`          | `qid`          |
  | `_includes/entities/authors/RiccardoIacovelli_vtt_biotech.yml`             | `qid`          |
  | `_includes/entities/authors/ShrikantMantri_nabi_complab.yml`               | `qid`          |
  | `_includes/entities/authors/SimranNarula_nabi_complab.yml`                 | `qid`          |
  | `_includes/entities/authors/SunainaPaliyal_nabi_complab.yml`               | `qid`          |
  | `_includes/entities/authors/SvenSowa_basel_pharmbio_hamburger.yml`         | `qid`          |
  | `_includes/entities/authors/TongchaiSaesong_naresuan_pharm_ingkaninan.yml` | `orcid`        |
  | `_includes/entities/authors/YassineMejri_MULTI.yml`                        | `orcid`, `qid` |

### Articles missing `qid` (2 files)

  | File                                      | Missing fields |
  | ----------------------------------------- | -------------- |
  | `articles/co/2025-07-29_eps.qmd`          | `qid`          |
  | `articles/shared/2026-06-10-multims2.qmd` | `qid`          |

## H-02: Retirement of the legacy Quarto HTML site on Codeberg

- **Question**: Should `.forgejo/workflows/publish.yml` and the Quarto-only HTML
  post-processing modules (`scripts/prerender.py`, `scripts/postrender.py`,
  `scripts/services/*`, `scripts/infrastructure/*`, `scripts/utilities/*`,
  `filters/extract-cito.lua`, `filters/insert-cito-in-ref.lua`) be retired in
  favor of publishing the Eleventy build to Codeberg Pages as well?
- **Options**:
  1. Switch `.forgejo/workflows/publish.yml` to `bun run build:all` and delete
     the legacy Quarto HTML pipeline.
  2. Keep both pipelines maintained side by side for reference comparison.
- **Consequence of each**: Option 1 removes ~4,000 lines of legacy Python/Lua
  code and eliminates duplicated RSS/JSON Feed/talkmap/circle-packing logic.
  Option 2 retains the Quarto HTML build for regression comparison at the cost
  of maintaining both codebases.
- **Recommendation**: Switch `.forgejo/workflows/publish.yml` to
  `bun run build:all` once side-by-side validation is complete, keeping only
  Quarto PDF support (`_quarto.yml`, `cv/*`, `_extensions/cito/*`,
  `filters/expand-prefixes.lua`, `posts/latex-header.tex`).
- **Affected code paths**: `.forgejo/workflows/publish.yml`,
  `scripts/prerender.py`, `scripts/postrender.py`, `scripts/services/`,
  `scripts/infrastructure/`, `scripts/utilities/`.
