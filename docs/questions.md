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
- **Affected code paths**: `scripts/build/content/` (`build_frontmatter`,
  `migrate_articles`), `src/eleventy/shortcodes.mjs` (`authorList`,
  `renderAffiliationSpan`), `src/site/pages/article.njk`.

### Affiliations missing `ror` / `qid` (2 files)

  | File                                        | Missing fields |
  | ------------------------------------------- | -------------- |
  | `content/entities/affiliations/mzio.yml`    | `ror`, `qid`   |
  | `content/entities/affiliations/tradall.yml` | `ror`          |

### Authors missing `orcid` / `qid` (30 files)

  | File                                                                     | Missing fields |
  | ---                                                                      | ---            |
  | `content/entities/authors/AdrienJagora_parissaclay_biocis.yml`           | `orcid`        |
  | `content/entities/authors/AleksandraKorenskaia_tuebingen_imit_ibmi.yml`  | `qid`          |
  | `content/entities/authors/AnnaMMoehler_hannover_orgchem.yml`             | `qid`          |
  | `content/entities/authors/ByungTaeLee_kaist_ias.yml`                     | `qid`          |
  | `content/entities/authors/CesarAguilar_monterrey_igl.yml`                | `qid`          |
  | `content/entities/authors/DanielAkiyama_unicamp_chem.yml`                | `qid`          |
  | `content/entities/authors/EstebanCharriaGiron_MULTI.yml`                 | `qid`          |
  | `content/entities/authors/HannahAugustijn_MULTI.yml`                     | `qid`          |
  | `content/entities/authors/HeinerWeddeling_basel_pharmbio_hamburger.yml`  | `qid`          |
  | `content/entities/authors/HellenBertolettiBarbieri_unicamp_chem.yml`     | `qid`          |
  | `content/entities/authors/IvanoTonutti_tradall.yml`                      | `orcid`        |
  | `content/entities/authors/JenniferGerke_hannover_orgchem.yml`            | `qid`          |
  | `content/entities/authors/JiYeonHwang_frederick_mtp.yml`                 | `qid`          |
  | `content/entities/authors/JinNoh_ikiam.yml`                              | `orcid`, `qid` |
  | `content/entities/authors/JingweiYu_sustech_plantfood.yml`               | `qid`          |
  | `content/entities/authors/JudithSzenei_dtu_biosustain.yml`               | `qid`          |
  | `content/entities/authors/JulioCesarJeronimoBarbosa_unicamp_chem.yml`    | `qid`          |
  | `content/entities/authors/KyunghaLee_sookmyung_seoul.yml`                | `orcid`, `qid` |
  | `content/entities/authors/LatikaRao_nabi_complab.yml`                    | `qid`          |
  | `content/entities/authors/MohitPanghal_nabi_complab.yml`                 | `qid`          |
  | `content/entities/authors/MohsenBagheri_MULTI.yml`                       | `orcid`        |
  | `content/entities/authors/NavneetKaur_nabi_complab.yml`                  | `qid`          |
  | `content/entities/authors/NikaSokolova_groningen_chempharm.yml`          | `qid`          |
  | `content/entities/authors/RiccardoIacovelli_vtt_biotech.yml`             | `qid`          |
  | `content/entities/authors/ShrikantMantri_nabi_complab.yml`               | `qid`          |
  | `content/entities/authors/SimranNarula_nabi_complab.yml`                 | `qid`          |
  | `content/entities/authors/SunainaPaliyal_nabi_complab.yml`               | `qid`          |
  | `content/entities/authors/SvenSowa_basel_pharmbio_hamburger.yml`         | `qid`          |
  | `content/entities/authors/TongchaiSaesong_naresuan_pharm_ingkaninan.yml` | `orcid`        |
  | `content/entities/authors/YassineMejri_MULTI.yml`                        | `orcid`, `qid` |

### Articles missing `qid` (2 files)

  | File                                              | Missing fields |
  | ------------------------------------------------- | -------------- |
  | `content/articles/co/2025-07-29_eps.qmd`          | `qid`          |
  | `content/articles/shared/2026-06-10-multims2.qmd` | `qid`          |

## H-02: Retirement of the legacy Quarto HTML site on Codeberg

**Resolved (2026-12-14)**: Retired in [ADR
0003](decisions/0003-single-eleventy-architecture.md).
`.forgejo/workflows/publish.yml` now runs `bun run build:all` and deploys
`dist/` to Codeberg Pages, and the legacy Quarto HTML pipeline has been deleted.
