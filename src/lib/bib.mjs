/**
 * Minimal BibTeX reader, just enough to render author/year/title/venue/DOI
 * so the Eleventy build stays dependency-light.
 */
import { decodeEntities, escapeHtml } from "./html.mjs";

const FIELD_NAME_RE = /[A-Za-z_][\w-]*/y;
const BARE_VALUE_RE = /(?:\d+|[A-Za-z][\w.-]*)/y;

function isEscaped(text, index) {
  let backslashes = 0;
  for (let k = index - 1; k >= 0 && text[k] === "\\"; k--) backslashes++;
  return backslashes % 2 === 1;
}

/** `@article{Rutz2022,` -> key `Rutz2022`, type `article`. */
function* iterateEntries(bib) {
  const entryRe = /@(\w+)\s*\{\s*([^,]+),/g;
  let match;
  while ((match = entryRe.exec(bib))) {
    const type = match[1].toLowerCase();
    const key = match[2].trim();
    const fields = {};
    // Scan forward balancing braces so nested values survive.
    let depth = 1;
    let i = match.index + match[0].length;
    let inQuote = false;
    const start = i;
    while (i < bib.length && depth > 0) {
      const ch = bib[i];
      if (!isEscaped(bib, i)) {
        if (depth === 1 && ch === '"') inQuote = !inQuote;
        if (!inQuote) {
          if (ch === "{") depth++;
          else if (ch === "}") depth--;
        }
      }
      i++;
    }
    entryRe.lastIndex = i;
    const body = bib.slice(start, depth === 0 ? i - 1 : i);
    for (const [name, value] of parseFields(body)) fields[name] = value;
    yield { key, type, fields };
  }
}
function parseFields(body) {
  const out = [];
  let i = 0;
  const n = body.length;
  while (i < n) {
    while (i < n && /[\s,]/.test(body[i])) i++;
    FIELD_NAME_RE.lastIndex = i;
    const nameMatch = FIELD_NAME_RE.exec(body);
    if (!nameMatch) {
      i++;
      continue;
    }
    const name = nameMatch[0].toLowerCase();
    i += nameMatch[0].length;
    while (i < n && /\s/.test(body[i])) i++;
    if (body[i] !== "=") continue;
    i++;
    while (i < n && /\s/.test(body[i])) i++;
    if (i >= n) break;
    let raw = "";
    if (body[i] === "{") {
      let depth = 1;
      const vStart = i;
      i++;
      while (i < n && depth > 0) {
        if (!isEscaped(body, i)) {
          if (body[i] === "{") depth++;
          else if (body[i] === "}") depth--;
        }
        i++;
      }
      raw = body.slice(vStart, i);
    } else if (body[i] === '"') {
      const vStart = i;
      i++;
      while (i < n && !(body[i] === '"' && !isEscaped(body, i))) i++;
      if (i < n) i++;
      raw = body.slice(vStart, i);
    } else {
      BARE_VALUE_RE.lastIndex = i;
      const bareMatch = BARE_VALUE_RE.exec(body);
      if (!bareMatch) continue;
      raw = bareMatch[0];
      i += raw.length;
    }
    out.push([name, unwrap(raw)]);
  }
  return out;
}
function unwrap(value) {
  const trimmed = value.trim();
  if (trimmed.startsWith("{"))
    return trimmed.endsWith("}") && trimmed.length > 1
      ? trimmed.slice(1, -1)
      : trimmed.slice(1);
  if (trimmed.startsWith('"'))
    return trimmed.endsWith('"') && trimmed.length > 1
      ? trimmed.slice(1, -1)
      : trimmed.slice(1);
  return trimmed;
}
const ACCENTS = {
  '"': "diaeresis",
  "'": "acute",
  "`": "grave",
  "^": "circumflex",
  "~": "tilde",
  "=": "macron",
  ".": "dotaccent",
  c: "cedilla",
  v: "caron",
  u: "breve",
  H: "doubleacute",
  k: "ogonek",
  r: "ring",
  d: "dotbelow",
};
const TEX_LETTERS = {
  o: "ø",
  O: "Ø",
  l: "ł",
  L: "Ł",
  aa: "å",
  AA: "Å",
  ae: "æ",
  AE: "Æ",
  oe: "œ",
  OE: "Œ",
  ss: "ß",
};
const DETEX_META_RE = /[\\{}]/;

/** `{\"o}` -> `ö`, `{\v r}` -> `ř`, drop the remaining TeX braces. */
export function detex(input) {
  const str = String(input ?? "");
  if (!DETEX_META_RE.test(str)) {
    return str.replace(/\s+/g, " ").trim();
  }
  return str
    // braced accent: \", \', \v{...}, or the { \"o } / {\v r} form
    .replace(
      /\\(["'`^~=.])\s*\{?\\?([A-Za-z])\}?/g,
      (m, acc, ch) => compose(ACCENTS[acc], ch) ?? m,
    )
    .replace(
      /\\([cvurHkd])(?:\s+([A-Za-z])|\s*\{([A-Za-z])\})/g,
      (m, acc, ch1, ch2) => compose(ACCENTS[acc], ch1 || ch2) ?? m,
    )
    .replace(
      /\\(aa|AA|ae|AE|oe|OE|ss|[oOlL])(?![a-zA-Z])\s*/g,
      (_, cmd) => TEX_LETTERS[cmd] ?? "",
    )
    .replace(/\\([&_%#$"])/g, "$1")
    .replace(/\\([{}])/g, (_, ch) =>
      ch === "{" ? "\x00LB\x00" : "\x00RB\x00",
    )
    .replace(/\\[a-zA-Z]+\s*/g, "")
    .replace(/[{}]/g, "")
    .replace(/\x00LB\x00/g, "{")
    .replace(/\x00RB\x00/g, "}")
    .replace(/\s+/g, " ")
    .trim();
}
const COMBINING = {
  diaeresis: "\u0308",
  acute: "\u0301",
  grave: "\u0300",
  circumflex: "\u0302",
  tilde: "\u0303",
  macron: "\u0304",
  dotaccent: "\u0307",
  cedilla: "\u0327",
  caron: "\u030c",
  breve: "\u0306",
  doubleacute: "\u030b",
  ogonek: "\u0328",
  ring: "\u030a",
  dotbelow: "\u0323",
};
function compose(kind, ch) {
  const mark = kind ? COMBINING[kind] : undefined;
  // Compose the base + mark and then normalise to NFC, so "o" + U+0308 becomes
  // the single precomposed "ö" (U+00F6). Without this the rendered text differs
  // from Quarto's by code point even though it looks identical.
  return mark ? (ch + mark).normalize("NFC") : null;
}
export function parseAuthors(value) {
  if (!value) return [];
  return value
    .split(/\s+and\s+/i)
    .map((name) => detex(name))
    .filter(Boolean);
}
/** Family name only — enough for CSL-ish "Rutz et al. 2022". */
function familyName(author) {
  if (author.includes(",")) return author.split(",")[0].trim();
  const parts = author.split(" ");
  return parts.length > 1 ? `${parts[parts.length - 1]}` : author;
}
export function inlineCitation(entry, yearSuffix = "") {
  if (!entry) return "???";
  const authors = parseAuthors(entry.fields.author ?? "");
  const baseYear = detex(entry.fields.year ?? "").slice(0, 4);
  const year = baseYear ? `${baseYear}${yearSuffix}` : "n.d.";
  if (!authors.length) return year;
  const [first, second] = authors.map(familyName);
  if (authors.length === 1) return `${first} ${year}`;
  if (authors.length === 2) return `${first} and ${second} ${year}`;
  return `${first} et al. ${year}`;
}
/**
 * Author list, following Springer Basic Brackets CSL style:
 * first author family-first and the rest
 * given-first, Oxford comma (`delimiter-precedes-last="always"`).
 *
 * The numeric CSLs truncate at five; Quarto's output lists three then "et al."
 * for Rutz2022 and lists all five for Willighagen2025b.
 */
// Calibrated against Quarto's actual output: fifteen authors rendered as
// "first, second, third, et al.", five authors rendered in full.
const ET_AL_MIN = 6;
const ET_AL_USE_FIRST = 3;
function formatAuthors(authors) {
  if (!authors.length) return "";
  const [first, ...rest] = authors;
  /** "Csefalvay, Chris" -> "Chris Csefalvay". */
  const givenFirst = (name) => {
    const [family, given] = name.includes(",")
      ? name.split(",").map((p) => p.trim())
      : [name, ""];
    return given ? `${given} ${family}` : family;
  };
  /**
   * Nobility particles read as a suffix in an English-language reference:
   * "von Csefalvay" is rendered "Csefalvay, Chris von". The .bib stores this
   * author given-first ("von Csefalvay, Chris") while every other entry stores
   * family-first, so the particle is moved to keep the lead consistent.
   */
  const demoteParticle = (name) => {
    const [family = "", given = ""] = name.split(",").map((p) => p.trim());
    const particleMatch = family.match(
      /^((?:(?:van|von|de|del|della|der|den|het|te|ten|ter|di|da|le|la)\s+)+)(?=\S)/i,
    );
    const particle = particleMatch?.[1].trim();
    if (!particle || !given) return name;
    return `${family.slice(particleMatch[1].length).trim()}, ${given} ${particle}`;
  };
  // The first author stays family-first; the rest flip to given-first.
  // A lone author keeps the bare family-first form Quarto emits
  // ("Csefalvay, Chris von"); with co-authors it reads
  // "Csefalvay, Chris von, and X".
  const lead = demoteParticle(first);
  const parts =
    rest.length > 0
      ? [lead, ...rest.map(givenFirst)]
      : [lead];
  if (parts.length >= ET_AL_MIN) {
    return `${parts.slice(0, ET_AL_USE_FIRST).join(", ")}, et al.`;
  }
  if (parts.length === 1) return parts[0];
  return `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
}
export const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
/**
 * BibTeX months are three-letter abbreviations (`month = nov`) or bare numbers;
 * these files also carry full names. Map any of them to the full name, which
 * is what the CSL renders.
 */
const MONTH_ABBREVIATIONS = {
  jan: "january",
  feb: "february",
  mar: "march",
  apr: "april",
  may: "may",
  jun: "june",
  jul: "july",
  aug: "august",
  sep: "september",
  oct: "october",
  nov: "november",
  dec: "december",
};
/**
 * `may` -> `May`, `January 20` -> `January 20`, numeric months pass through.
 *
 * Both spellings occur: the shared .bib uses lowercase or numeric months, while
 * the synthesised self-citation uses "January 20".
 */
/** "january" -> "January". */
const capitalise = (word) => word[0].toUpperCase() + word.slice(1);
export const MONTH_NAMES = MONTHS.map(capitalise);
function monthName(raw) {
  const value = detex(raw);
  if (!value) return null;
  const named = value.toLowerCase().match(/^([a-z]+)/)?.[1] ?? "";
  // An abbreviation and a bare full name both resolve to the canonical
  // full name; the three-letter BibTeX abbreviation is never rendered.
  const index = MONTHS.indexOf(MONTH_ABBREVIATIONS[named] ?? named);
  if (index >= 0) {
    const month = capitalise(MONTHS[index]);
    const day = value.match(/\b(\d{1,2})\b/)?.[1];
    return day ? `${month} ${day}` : month;
  }
  // A bare number is a one-based month index.
  if (/^\d{1,2}$/.test(value)) {
    const numeric = Number(value) - 1;
    return numeric >= 0 && numeric < MONTHS.length
      ? capitalise(MONTHS[numeric])
      : value;
  }
  return null;
}
/**
 * CSL title casing: capitalise each significant word, but leave acronyms
 * (all-caps) and their neighbours alone.
 *
 * Quarto's output title-cased the .bib values: "SPARQL+Text Search" became
 * "SPARQL+text Search" and "a lot is happening" became "A lot is happening".
 */
const SMALL_TITLE_WORDS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "but",
  "by",
  "for",
  "from",
  "in",
  "into",
  "nor",
  "of",
  "on",
  "or",
  "over",
  "per",
  "the",
  "to",
  "up",
  "via",
  "with",
  "yet",
]);

function titleCaseWord(word, isFirst, isLast, afterColon) {
  if (!isLast && !isFirst && !afterColon && SMALL_TITLE_WORDS.has(word.toLowerCase())) {
    return word.toLowerCase();
  }
  const cap = (chunk) => chunk.replace(/^([a-z])/, (c) => c.toUpperCase());
  // Hyphens capitalize both halves (except small inner words); + / / keep the tail lowercase.
  return word
    .split("-")
    .map((part, i) =>
      part
        .split(/([+/])/)
        .map((chunk, j) => {
          if (j % 2 === 1 || !chunk) return chunk;
          if (/^[A-Z0-9]{2,}$/.test(chunk)) return chunk;
          if (j > 0) return chunk.toLowerCase();
          if (i > 0 && SMALL_TITLE_WORDS.has(chunk.toLowerCase())) {
            return chunk.toLowerCase();
          }
          return cap(chunk);
        })
        .join(""),
    )
    .join("-");
}

function titleCase(raw) {
  const tokens = raw.split(/(\s+)/);
  const wordIndices = [];
  for (let idx = 0; idx < tokens.length; idx++) {
    if (tokens[idx] && !/^\s+$/.test(tokens[idx])) wordIndices.push(idx);
  }
  let afterColon = true;
  for (let ord = 0; ord < wordIndices.length; ord++) {
    const idx = wordIndices[ord];
    const word = tokens[idx];
    tokens[idx] = titleCaseWord(word, ord === 0, ord === wordIndices.length - 1, afterColon);
    afterColon = /[:?+!]$/.test(word);
  }
  return tokens.join("");
}
/**
 * Normalise a page range and apply CSL page-range elision:
 * `647--656` and `647–656` both become `647–56`.
 */
function pageRange(raw) {
  // Normalise every dash variant to an en dash, then elide.
  const text = detex(raw)
    .replace(/--+/g, "\u2013")
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015]/g, "\u2013");
  return text.replace(/(\d+)\u2013(\d+)/g, (match, from, to) => {
    if (from.length !== to.length) return match;
    let shared = 0;
    while (shared < from.length && from[shared] === to[shared]) shared++;
    // Elide whenever the two share a leading digit: 647-656 -> 647-56.
    return shared >= 1 && shared < from.length
      ? `${from}\u2013${to.slice(shared)}`
      : match;
  });
}
/**
 * The DOI a rendered reference links to, or null.
 *
 * Read from the href rather than the visible text: the attribute ends at its
 * quote, so DOIs containing ")" or "<" (SICI-style, e.g.
 * 10.1002/(SICI)1097-0258(...)) come out whole, and the escaping that
 * renderReference applied is undone so the JSON carries "<", not "&lt;".
 */
export function referenceDoi(entryHtml) {
  const match = String(entryHtml ?? "").match(
    /href="https?:\/\/(?:dx\.)?doi\.org\/([^"]+)"/i,
  );
  if (!match) return null;
  return decodeEntities(match[1]);
}

function formatTitle(title, containerless, bare) {
  if (!title) return "";
  const punct = /[.?!]$/.test(title) ? "" : ".";
  if (containerless) return `<em class="csl-title">${escapeHtml(title)}${punct}</em>`;
  if (bare) return `${escapeHtml(title)}${punct}`;
  return `“${escapeHtml(title)}${punct}”`;
}

function formatContainer(entry, { journal, volume, issue, month, booktitle, series, pages, publisher }, bare) {
  if (journal) {
    const head = `<em class="csl-journal">${escapeHtml(journal)}</em>`;
    if (volume) {
      const parenthetical = issue || month;
      return parenthetical
        ? [`${head} ${escapeHtml(volume)} (${escapeHtml(parenthetical)}).`]
        : [`${head} ${escapeHtml(volume)}.`];
    }
    return [issue ? `${head} (${escapeHtml(issue)}).` : `${head}.`];
  }
  if (booktitle) {
    const container = `<em class="csl-booktitle">${escapeHtml(booktitle)}</em>`;
    if (entry.type === "inbook" || entry.type === "incollection") {
      return publisher ? [`In ${container}.`, `${escapeHtml(publisher)}.`] : [`In ${container}.`];
    }
    const tail = [series, month, pageRange(pages)].filter(Boolean).join(", ");
    if (tail) return [`${container},`, `${escapeHtml(tail)}.`];
    if (publisher) return [`${container},`, `${escapeHtml(publisher)}.`];
    return [`${container}.`];
  }
  if (month && !bare) return [`${escapeHtml(month)}.`];
  if (publisher) return [`${escapeHtml(publisher)}.`];
  return [];
}

function formatLocator(doi, url) {
  if (doi) {
    const safe = escapeHtml(doi);
    return `<a href="https://doi.org/${safe}">https://doi.org/${safe}</a>.`;
  }
  if (url) {
    const safe = escapeHtml(url);
    return `<a href="${safe}">${safe}</a>.`;
  }
  return "";
}

/**
 * Render a reference following Springer Basic Brackets CSL author-year
 * conventions for the fields present in this repository's `.bib` files.
 */
export function renderReference(entry, yearSuffix = "") {
  const f = (name) => detex(entry.fields[name] ?? "");
  const authors = parseAuthors(entry.fields.author ?? "");
  const year = f("year");
  const title = titleCase(f("title"));
  const doi = f("doi");
  const url = f("url");
  const fields = {
    journal: f("journal"),
    volume: f("volume"),
    issue: f("number") || f("issue"),
    pages: f("pages"),
    booktitle: f("booktitle"),
    publisher: f("publisher"),
    series: f("series"),
    month: monthName(entry.fields.month ?? ""),
  };
  const containerless = !fields.journal && !fields.booktitle && Boolean(fields.publisher);
  const bare = entry.type === "misc" && !fields.journal && !fields.booktitle && !fields.publisher;

  const pieces = [];
  const authorText = formatAuthors(authors);
  const yearText = escapeHtml(year ? `${year}${yearSuffix}` : "n.d.");
  pieces.push(
    authorText
      ? `${escapeHtml(authorText.replace(/\.$/, ""))}. ${yearText}.`
      : fields.month
        ? `${escapeHtml(fields.month)}. ${yearText}.`
        : `${yearText}.`,
  );
  const titleHtml = formatTitle(title, containerless, bare);
  if (titleHtml) pieces.push(titleHtml);
  pieces.push(...formatContainer(entry, fields, bare));
  const locator = formatLocator(doi, url);
  if (locator) pieces.push(locator);
  return pieces.join(" ");
}
export function parseBib(bib) {
  const map = new Map();
  for (const entry of iterateEntries(bib)) map.set(entry.key, entry);
  return map;
}
