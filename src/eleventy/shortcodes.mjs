import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { escapeHtml } from "../lib/html.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const LOGO_FILES = {
  orcid: "orcid-id.svg",
  ror: "ror-icon-rgb-transparent.svg",
  scholia: "scholia.svg",
  scholar: "google-scholar.svg",
  doi: "doi.svg",
};

const DRAWN = {
  linkedin:
    '<circle cx="4.4" cy="4.6" r="2.1"/>' +
    '<path d="M2.6 8.6h3.6v12.2H2.6zM9 8.6h3.45v1.67h.05a3.78 3.78 0 0 1 3.4-1.87c3.64 0 4.31 2.4 4.31 5.52v6.88h-3.6v-6.1c0-1.46-.03-3.34-2.03-3.34-2.04 0-2.35 1.59-2.35 3.23v6.21H9z"/>',
  email:
    '<path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="M3 6.5h18v11H3zM3 7l9 6.5L21 7"/>',
  github:
    '<path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.89 1.53 2.34 1.09 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.56-1.11-4.56-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.64 0 0 .84-.27 2.75 1.02a9.5 9.5 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.37.2 2.39.1 2.64.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.85v2.74c0 .27.18.58.69.48A10 10 0 0 0 12 2"/>',
};

const LOGO_SIZES = {
  orcid: [256, 256],
  ror: [156, 111],
  scholia: [512, 512],
  scholar: [512, 512],
  doi: [512, 512],
};

function renderRegistryIcon(name) {
  if (LOGO_FILES[name]) {
    const [w, h] = LOGO_SIZES[name] ?? [512, 512];
    return `<img class="registry-icon registry-icon--${name}" src="/logos/${LOGO_FILES[name]}" alt="" width="${w}" height="${h}" loading="lazy" decoding="async">`;
  }
  switch (name) {
    case "email":
    case "linkedin":
    case "github":
      return `<svg class="registry-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${DRAWN[name]}</svg>`;
    case "pdf":
      return (
        '<svg class="registry-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
        '<path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" d="M6 2.8h8l4 4v14.4H6z"/>' +
        '<path d="M14 2.8v4h4zM8.4 16.2h7.2v1.5H8.4z"/>' +
        "</svg>"
      );
    default:
      return "";
  }
}

const ICON_ORCID = renderRegistryIcon("orcid");
const ICON_SCHOLIA = renderRegistryIcon("scholia");
const ICON_ROR = renderRegistryIcon("ror");

function authorBadges(author, leadSpace = " ") {
  const about = author.qid ? ` resource="wd:${escapeHtml(author.qid)}"` : "";
  const orcid = author.orcid
    ? `${leadSpace}<a class="author__id" href="https://orcid.org/${escapeHtml(author.orcid)}" rel="sameAs" title="ORCID ${escapeHtml(author.orcid)}">${ICON_ORCID}<span class="visually-hidden">${escapeHtml(author.name)}, </span>ORCID</a>`
    : "";
  const scholia = author.qid
    ? `${leadSpace}<a class="author__id" href="https://qlever.scholia.wiki/author/${escapeHtml(author.qid)}" rel="sameAs" title="Scholia ${escapeHtml(author.qid)}">${ICON_SCHOLIA}<span class="visually-hidden">${escapeHtml(author.name)}, </span>Scholia</a>`
    : "";
  return { about, orcid, scholia };
}

/** Register Nunjucks shortcodes for generated includes, icons, and author lists. */
export function registerShortcodes(eleventyConfig, state) {
  eleventyConfig.addShortcode("rawInclude", (name) => {
    let html = state.rawIncludeCache.get(name);
    if (html === undefined) {
      html = readFileSync(join(ROOT, "build", "includes", name), "utf-8");
      state.rawIncludeCache.set(name, html);
    }
    return html;
  });

  eleventyConfig.addShortcode("registryIcon", renderRegistryIcon);

  const renderAffiliationSpan = (affId, linkClass = "") => {
    const aff = state.affiliationsMap.get(affId) ?? {};
    const about = aff.qid ? ` resource="wd:${escapeHtml(aff.qid)}"` : "";
    const cls = linkClass ? ` class="${linkClass}"` : "";
    const name = `<span${linkClass && !aff.ror && !aff.qid ? cls : ""} property="name">${escapeHtml(aff.name ?? "")}</span>`;
    let inner = name;
    if (aff.ror) {
      const ror = escapeHtml(aff.ror);
      inner = `<a${cls} href="${ror}" rel="sameAs" title="ROR ${ror}">${ICON_ROR}<span property="name">${escapeHtml(aff.name ?? "")}</span></a>`;
    } else if (aff.qid) {
      const qid = escapeHtml(aff.qid);
      inner = `<a${cls} href="https://www.wikidata.org/wiki/${qid}" rel="sameAs" title="Wikidata ${qid}"><span property="name">${escapeHtml(aff.name ?? "")}</span></a>`;
    }
    return `<span property="affiliation" typeof="Organization"${about}>${inner}</span>`;
  };

  eleventyConfig.addShortcode("authorList", (authors, mode = "article") => {
    if (!authors?.length) return "";
    if (mode === "article") {
      const items = authors
        .map((author, idx) => {
          const { about, orcid, scholia } = authorBadges(author);
          const corr = author.corresponding
            ? '<abbr class="mark" title="Corresponding author">†</abbr>'
            : "";
          const eq = author.equalContributor
            ? '<abbr class="mark" title="Equal contribution">*</abbr>'
            : "";
          const affs = author.affiliationIds?.length
            ? `<span class="author__affiliation">${author.affiliationIds.map((id) => renderAffiliationSpan(id)).join("; ")}</span>`
            : "";
          return `<li class="author" property="author" typeof="Person"${about}><span class="author__name"><span aria-hidden="true">${idx + 1}. </span><span property="name">${escapeHtml(author.name)}</span>${corr}${eq}${orcid}${scholia}</span>${affs}</li>`;
        })
        .join("");
      return `<div class="article__authors"><h2 class="article__subheading">Authors</h2><ol class="author-list">${items}</ol></div>`;
    }
    if (mode === "post") {
      const items = authors
        .map((author) => {
          const { about, orcid, scholia } = authorBadges(author);
          const affs = author.affiliationIds?.length
            ? ` ${author.affiliationIds.map((id) => renderAffiliationSpan(id, "author__affiliation")).join("; ")}`
            : "";
          return `<span property="author" typeof="Person"${about}><span class="author__name" property="name">${escapeHtml(author.name)}</span>${orcid}${scholia}${affs}</span>`;
        })
        .join(", ");
      return `<span class="post-header__authors">${items}</span>`;
    }
    const items = authors
      .map((author) => {
        const { about, orcid, scholia } = authorBadges(author, "");
        const affs = author.affiliationIds?.length
          ? `<span class="event-detail__affiliations">${author.affiliationIds.map((id) => renderAffiliationSpan(id)).join("; ")}</span>`
          : "";
        return `<p class="event-detail__author" property="${escapeHtml(mode)}" typeof="Person"${about}><span property="name">${escapeHtml(author.name)}</span>${orcid}${scholia}${affs}</p>`;
      })
      .join("");
    return `<div class="event-detail__authors">${items}</div>`;
  });
}
