// Identifying papers and formatting the results. No Obsidian API in here, so it can be tested in Node.

export interface Author { first: string; last: string }

export interface Paper {
  type: "article" | "inproceedings" | "incollection" | "book" | "misc";
  title: string;
  authors: Author[];
  year: string;
  abstract: string;
  venue: string;
  volume: string;
  number: string;
  pages: string;
  publisher: string;
  doi: string;
  arxiv: string;
  url: string;
}

export interface PdfContent { text: string; title: string }

/** GET a URL. null: the record does not exist. Throws on network problems. */
export type Get = (url: string) => Promise<string | null>;

const ARXIV_ID = String.raw`\d{4}\.\d{4,5}`;
const DOI = /10\.\d{4,9}\/[^\s"<>{}]+/g;
const SKIP_WORDS = new Set(("a an and as at but by for from in into is nor of on onto or over so the to "
  + "towards toward up via with yet").split(" "));

// ---------- text ----------

export function norm(text: string): string {
  return text.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function clean(text: string | null | undefined): string {
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return (text ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, name: string) => entities[name] ?? "")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/\s+/g, " ")
    .trim();
}

export function safeFileName(name: string): string {
  const safe = name.replace(/[\\/:*?"<>|#^[\]\r\n\t]/g, " ").replace(/ {2,}/g, " ")
    .replace(/^[ .]+|[ .]+$/g, "");
  return Array.from(safe).slice(0, 120).join("").trim() || "Untitled";
}

// ---------- metadata sources ----------

function splitName(full: string): Author {
  // "Silvan van Hamersveld" -> "Silvan" + "van Hamersveld"
  const parts = full.split(/\s+/);
  let i = Math.max(parts.length - 1, 0);
  while (i > 1 && /^\p{Ll}+$/u.test(parts[i - 1] ?? "")) i--;
  return { first: parts.slice(0, i).join(" "), last: parts.slice(i).join(" ") };
}

async function queryArxiv(get: Get, params: Record<string, string>): Promise<Paper[]> {
  const body = await get("https://export.arxiv.org/api/query?" + new URLSearchParams(params).toString());
  if (!body) return [];
  const xml = new DOMParser().parseFromString(body, "text/xml");
  const papers: Paper[] = [];
  for (const entry of Array.from(xml.getElementsByTagName("entry"))) {
    const field = (name: string) => clean(entry.getElementsByTagName(name)[0]?.textContent);
    const authors = Array.from(entry.getElementsByTagName("author"))
      .map((a) => splitName(clean(a.getElementsByTagName("name")[0]?.textContent)));
    if (!authors.length) continue;
    const id = field("id").replace(/^.*\/abs\//, "").replace(/v\d+$/, "");
    papers.push({
      type: "misc", title: field("title"), authors,
      year: field("published").slice(0, 4), // first version
      abstract: field("summary"), venue: "arXiv",
      volume: "", number: "", pages: "", publisher: "",
      doi: "", arxiv: id, url: `https://arxiv.org/abs/${id}`,
    });
  }
  return papers;
}

async function fromArxiv(get: Get, id: string): Promise<Paper | null> {
  return (await queryArxiv(get, { id_list: id }))[0] ?? null;
}

/** The fields used from https://api.crossref.org. Any of them can be missing, except the DOI. */
interface CrossrefRecord {
  DOI: string;
  type?: string;
  title?: string[];
  subtitle?: string[];
  author?: { given?: string; family?: string; name?: string }[];
  issued?: { "date-parts"?: (number | null)[][] };
  abstract?: string;
  "container-title"?: string[];
  volume?: string;
  issue?: string;
  page?: string;
  publisher?: string;
}

function fromCrossrefRecord(record: CrossrefRecord): Paper | null {
  let title = clean((record.title ?? []).join(" "));
  if (!title) return null;
  const subtitle = clean((record.subtitle ?? []).join(" "));
  if (subtitle && !norm(title).includes(norm(subtitle))) title += ": " + subtitle;
  const types: Record<string, Paper["type"]> = {
    "journal-article": "article", "proceedings-article": "inproceedings",
    "book-chapter": "incollection", "book": "book",
  };
  return {
    type: types[record.type ?? ""] ?? "misc", title,
    authors: (record.author ?? []).map((a) =>
      ({ first: clean(a.given), last: clean(a.family ?? a.name) })),
    year: String(record.issued?.["date-parts"]?.[0]?.[0] ?? ""),
    abstract: clean(record.abstract).replace(/^Abstract\s+/, ""),
    venue: clean(record["container-title"]?.[0]),
    volume: record.volume ?? "", number: record.issue ?? "", pages: record.page ?? "",
    publisher: clean(record.publisher),
    doi: record.DOI, arxiv: "", url: `https://doi.org/${record.DOI}`,
  };
}

async function fromDoi(get: Get, doi: string): Promise<Paper | null> {
  const arxiv = doi.match(new RegExp(String.raw`^10\.48550/arxiv\.(${ARXIV_ID})`, "i"));
  if (arxiv?.[1]) return fromArxiv(get, arxiv[1]);
  const body = await get("https://api.crossref.org/works/" + encodeURIComponent(doi));
  return body ? fromCrossrefRecord((JSON.parse(body) as { message: CrossrefRecord }).message) : null;
}

/** For identifiers typed in by the user: DOI, arXiv ID, or a link containing one. */
export async function lookUp(get: Get, input: string): Promise<Paper | null> {
  const doi = input.match(DOI)?.[0];
  if (doi) return fromDoi(get, doi.replace(/[.,;:)\]]+$/, ""));
  const arxiv = input.match(new RegExp(ARXIV_ID))?.[0];
  return arxiv ? fromArxiv(get, arxiv) : null;
}

// ---------- identification ----------

/** Does the ID belong to the paper itself, and not to one that it merely cites? */
function titleMatches(paper: Paper, text: string): boolean {
  const title = norm(paper.title);
  const head = text.slice(0, 4000);
  if (title.length >= 15 && norm(head).includes(title)) return true;
  const longWords = (s: string) => new Set((s.match(/[\p{L}\p{N}_]{4,}/gu) ?? []).map(norm));
  const wanted = [...longWords(paper.title)];
  const present = longWords(head);
  return wanted.length >= 2 && wanted.filter((w) => present.has(w)).length / wanted.length >= 0.8;
}

/**
 * For title searches: the page has this title, directly followed by the first author.
 * The title alone is not enough: "Geometric tracking control of a quadrotor UAV on SE(3)"
 * is a different paper than "... on SE(3) for Extreme Maneuverability".
 */
export function titleAndAuthorMatch(paper: Paper, text: string): boolean {
  const title = norm(paper.title);
  const page = norm(text.slice(0, 4000));
  const author = paper.authors[0];
  const at = page.indexOf(title);
  if (title.length < 15 || !author || !norm(author.last) || at < 0) return false;
  const position = page.slice(at + title.length).indexOf(norm(author.last));
  // at most the first name, middle initials and a footnote mark in between
  return position >= 0 && position <= norm(author.first.split(" ")[0] ?? "").length + 6;
}

export async function identify(get: Get, pdf: PdfContent, fileName: string): Promise<Paper | null> {
  const { text } = pdf;
  const all = (source: string, pattern: string, flags = "g") =>
    [...source.matchAll(new RegExp(pattern, flags))].map((m) => m[1] ?? "");
  const dois = (text.match(DOI) ?? []).map((d) => d.replace(/[.,;:)\]]+$/, ""));
  // the stamp on the left margin: "arXiv:2601.15222v2 [cs.RO] 3 Feb 2026"
  const stamps = all(text, String.raw`arXiv:\s?(${ARXIV_ID})(?:v\d+)?\s*\[`);
  const inName = all(fileName, String.raw`(?:^|\D)(${ARXIV_ID})(?!\d)`);
  const others = all(text, String.raw`arXiv[:.]\s?(${ARXIV_ID})`, "gi");

  // published version first, then the preprint
  for (const doi of new Set(dois.slice(0, 4))) {
    const paper = await fromDoi(get, doi);
    if (!paper || !titleMatches(paper, text)) continue;
    if (stamps[0] && !paper.arxiv) {
      const preprint = await fromArxiv(get, stamps[0]);
      if (preprint && titleMatches(preprint, text)) {
        paper.arxiv = preprint.arxiv;
        paper.abstract ||= preprint.abstract;
      }
    }
    return paper;
  }
  for (const id of new Set([...inName, ...stamps, ...others.slice(0, 3)])) {
    const paper = await fromArxiv(get, id);
    if (paper && titleMatches(paper, text)) return paper;
  }

  // no usable ID: search by title, on Crossref, then on arXiv
  const title = embeddedTitle(pdf);
  const query = title || text.trim().slice(0, 120).replace(/\s+/g, " ");
  if (!query) return null;
  const body = await get("https://api.crossref.org/works?rows=5&query.bibliographic=" + encodeURIComponent(query));
  const results = body ? (JSON.parse(body) as { message: { items: CrossrefRecord[] } }).message.items : [];
  for (const record of results) {
    const paper = fromCrossrefRecord(record);
    if (paper && titleAndAuthorMatch(paper, text)) return paper;
  }
  if (!title) return null;
  const words = (title.match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");
  const found = await queryArxiv(get, { search_query: `ti:"${words}"`, max_results: "5" });
  return found.find((paper) => titleAndAuthorMatch(paper, text)) ?? null;
}

/** Title from the PDF's own metadata, if it really is on the first pages. */
export function embeddedTitle(pdf: PdfContent): string {
  const title = norm(pdf.title);
  return title.length >= 15 && norm(pdf.text).includes(title) ? clean(pdf.title) : "";
}

export function abstractFromPdf(text: string): string {
  const m = text.match(new RegExp(String.raw`\babstract\b[\s:.—–-]*([\s\S]{200,3000}?)`
    + String.raw`\n\s*(?:(?:I|1)?\.?\s*introduction\b|index terms|keywords|key words)`, "i"));
  return m?.[1] ? m[1].replace(/-\n(?=[a-z])/g, "").replace(/\s+/g, " ").trim() : "";
}

// ---------- output ----------

/** Template fields: {{author}}, {{year}}, {{title}}. Empty fields take their " - " with them. */
export function fileNameFor(paper: Paper, template: string, and: string): string {
  const names = paper.authors.map((a) => a.last).filter(Boolean);
  const author = names.length > 2 ? `${names[0]} et al.` : names.join(` ${and} `);
  const values: Record<string, string> = { author, year: paper.year, title: paper.title };
  const parts = template.split(" - ")
    .map((part) => part.replace(/\{\{(\w+)\}\}/g, (_, name: string) => values[name] ?? "").trim());
  return safeFileName(parts.filter(Boolean).join(" - "));
}

/** Better BibTeX style: gavinInterceptingAgileTarget2026 */
export function citekeyFor(paper: Paper, taken: Set<string>): string {
  const ascii = (s: string) => s.replace(/ß/g, "ss").normalize("NFKD").replace(/[^A-Za-z0-9]/g, "");
  const words = paper.title.split(/[\s/]+/).filter((w) => !SKIP_WORDS.has(w.toLowerCase()))
    .map(ascii).filter(Boolean).slice(0, 3).map((w) => w.charAt(0).toUpperCase() + w.slice(1));
  const base = ascii(paper.authors[0]?.last ?? "").toLowerCase() + words.join("") + paper.year;
  let key = base;
  for (let n = 0; taken.has(key); n++) key = base + (n < 26 ? String.fromCharCode(97 + n) : `-${n}`);
  return key;
}

export function bibtexFor(paper: Paper, key: string): string {
  const esc = (s: string) => s.replace(/\\?([&%#_])/g, "\\$1");
  const venue = { article: "journal", inproceedings: "booktitle", incollection: "booktitle", book: "", misc: "" }[paper.type];
  const fields: [string, string][] = [
    ["title", `{${esc(paper.title)}}`],
    ["author", paper.authors.map((a) => (a.first ? `${a.last}, ${a.first}` : `{${a.last}}`)).join(" and ")],
    ["year", paper.year],
    ...(venue ? [[venue, esc(paper.venue)] as [string, string]] : []),
    ["volume", paper.volume], ["number", paper.number], ["pages", paper.pages.replace(/-+/g, "--")],
    ["publisher", esc(paper.publisher)], ["doi", paper.doi], ["url", paper.url],
    ["eprint", paper.arxiv], ["archiveprefix", paper.arxiv && "arXiv"],
  ];
  const lines = fields.filter(([, value]) => value).map(([name, value]) => `  ${name} = {${value}},`);
  return `@${paper.type}{${key},\n${lines.join("\n")}\n}\n`;
}

export function bibKeys(bib: string): string[] {
  return [...bib.matchAll(/^\s*@\w+\{([^,\s]+),/gm)].map((m) => m[1] ?? "");
}

/** DOIs and arXiv IDs of all entries, normalized. */
export function bibIds(bib: string): Set<string> {
  const values = [...bib.matchAll(/^\s*(?:doi|eprint)\s*=\s*["{]+([^"{}]+)/gim)].map((m) => m[1] ?? "");
  return new Set(values.map((id) => norm(id.replace(/^.*10\.48550\/arxiv\./i, "").replace(/^https?:\/\/(dx\.)?doi\.org\//i, ""))));
}

/** Add an entry, in place of the one with oldKey if there is one. */
export function putBibEntry(bib: string, entry: string, oldKey = ""): string {
  if (oldKey) {
    const escaped = oldKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const start = bib.search(new RegExp(String.raw`^[ \t]*@\w+\{${escaped},`, "m"));
    if (start >= 0) {
      let depth = 0;
      for (let i = bib.indexOf("{", start); i < bib.length; i++) {
        if (bib[i] === "\\") i++;
        else if (bib[i] === "{") depth++;
        else if (bib[i] === "}" && --depth === 0) {
          return bib.slice(0, start) + entry.trimEnd() + bib.slice(i + 1);
        }
      }
    }
  }
  return bib.trim() ? `${bib.trimEnd()}\n\n${entry}` : entry;
}

/** The note properties that come from the metadata. */
export function paperProperties(paper: Paper, key: string) {
  return {
    authors: paper.authors.map((a) => `${a.first} ${a.last}`.trim()),
    year: paper.year, citekey: key, venue: paper.venue, doi: paper.doi, arxiv: paper.arxiv,
    url: paper.url, abstract: paper.abstract,
  };
}
