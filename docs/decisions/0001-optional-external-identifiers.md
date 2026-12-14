# 0001: Optional external identifiers on entities and articles

Date: 2026-12-06 Status: Accepted

## Context

Thirty-two files under `content/entities/` (30 authors, 2 affiliations) and two
article sources (`content/articles/co/2025-07-29_eps.qmd` and
`content/articles/shared/2026-06-10-multims2.qmd`) carried `# orcid: TODO`,
`# qid: TODO`, or `# ror: TODO` comments (added in `e86ddbd`), plus
commented-out Scholia `<iframe>` blocks. Leaving `TODO` markers scattered across
YAML and Markdown files creates persistent audit residue without adding
validation.

## Decision

External registry identifiers (`orcid`, `qid`, `ror`) remain optional in YAML
schemas when a person, organization, or article lacks a verified record or
hasn't yet been curated. Present identifiers are validated strictly at test time
(syntax, ISO 7064 mod 11-2 checksum for ORCIDs, and uniqueness across distinct
authors). Missing identifiers are tracked in one centralized list in
[docs/questions.md](../questions.md) (`H-01`) rather than inline comments.

## Consequences

- Templates and `scripts/build/content/` continue to omit missing identifier
  links cleanly (`authorBadges`, `renderAffiliationSpan`, article Scholia
  embeds).
- Scattered `# ...: TODO` comments and commented-out `<iframe>` blocks are
  deleted from entity and article files.
- Future curators or humans consult `H-01` in `QUESTIONS.md` when adding
  verified ORCID, Wikidata QID, or ROR records.

## Alternatives rejected

- **Guessing or scraping unverified identifiers**: rejected because attributing
  wrong ORCID/QID/ROR values corrupts published RDFa graphs and scholarly
  metadata.
- **Requiring every entity to carry all identifiers**: rejected because some
  co-authors or industry entities don't have an ORCID, ROR record, or Wikidata
  item.
