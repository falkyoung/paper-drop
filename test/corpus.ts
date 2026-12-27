// Compare with an existing library: npm run corpus -- "<folder with paper notes and _pdfs>" ...
// Reads only. API answers are cached in test/.build/.cache.
import { createHash } from "node:crypto";
import { existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DOMParser } from "@xmldom/xmldom";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { citekeyFor, identify, norm, type PdfContent } from "../src/paper.ts";
import { readPdf } from "../src/pdf.ts";

Object.assign(globalThis, { DOMParser });
const cache = join(import.meta.dirname, ".cache");
mkdirSync(cache, { recursive: true });
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const cacheFile = (url: string) => join(cache, createHash("sha256").update(url).digest("hex"));
const queues = { arxiv: Promise.resolve(), crossref: Promise.resolve() };
async function get(url: string): Promise<string | null> {
  const file = cacheFile(url);
  if (existsSync(file)) return readFileSync(file, "utf8") || null;
  const [host, ms] = url.includes("export.arxiv.org") ? ["arxiv", 3000] as const : ["crossref", 1000] as const;
  await (queues[host] = queues[host].then(() => pause(ms)));
  const response = await fetch(url, { headers: { "User-Agent": "paper-drop" } });
  if (response.status === 429) { console.log("throttled:", host); await pause(10_000); return get(url); }
  if (!response.ok && response.status !== 404 && response.status !== 400) throw new Error(`${response.status} ${url}`);
  const body = response.ok ? await response.text() : "";
  writeFileSync(file, body);
  return body || null;
}

let count = 0;
const tally: Record<string, number> = { ok: 0, unidentified: 0, different: 0 };
const jobs: { note: string; pdf: PdfContent }[] = [];
for (const dir of process.argv.slice(2)) {
  for (const name of globSync("**/*.md", { cwd: dir })) {
    const note = readFileSync(join(dir, name), "utf8");
    const file = note.match(/\[\[([^\]|#]+\.pdf)/)?.[1];
    if (!file || !/^citekey: *\S/m.test(note)) continue;
    const buffer = new Uint8Array(readFileSync(join(dir, "_pdfs", file))).buffer;
    jobs.push({ note, pdf: await readPdf(pdfjs, buffer) });
  }
}

// one request for all arXiv records, stored as if they had been fetched one by one
const single = (id: string) => "https://export.arxiv.org/api/query?" + new URLSearchParams({ id_list: id });
const ids = [...new Set(jobs.flatMap(({ pdf }) => [...pdf.text.matchAll(/arXiv:\s?(\d{4}\.\d{4,5})(?:v\d+)?\s*\[/g)].map((m) => m[1]!)))]
  .filter((id) => !existsSync(cacheFile(single(id))));
if (ids.length) {
  const feed = await get(`https://export.arxiv.org/api/query?max_results=${ids.length}&id_list=${ids.join(",")}`) ?? "";
  for (const entry of feed.match(/<entry>[\s\S]*?<\/entry>/g) ?? []) {
    const id = entry.match(/\/abs\/([\d.]+)/)?.[1];
    const plain = entry.replace(/<arxiv:[^>]*\/>|<arxiv:(\w+)[^>]*>[\s\S]*?<\/arxiv:\1>/g, "");
    if (id) writeFileSync(cacheFile(single(id)), `<feed xmlns="http://www.w3.org/2005/Atom">${plain}</feed>`);
  }
}

async function worker() {
  for (let job = jobs.pop(); job; job = jobs.pop()) {
    const { note, pdf } = job;
    const field = (key: string) => note.match(new RegExp(`^${key}: *"?(.*?)"?$`, "m"))?.[1] ?? "";
    count++;
    const paper = await identify(get, pdf, "file.pdf");
    const title = field("title");
    if (!paper) { tally.unidentified!++; console.log("UNIDENTIFIED", title); continue; }
    const same = norm(paper.title) === norm(title);
    tally[same ? "ok" : "different"]!++;
    if (!same) console.log(`TITLE ${title}\n   -> ${paper.title} ${paper.doi || paper.arxiv}`);
    const strip = (k: string) => k.replace(/(\d{4})?[a-z]?$/, "");
    const key = citekeyFor(paper, new Set());
    if (same && strip(key) !== strip(field("citekey"))) console.log("KEY", field("citekey"), "->", key);
  }
}
await Promise.all(Array.from({ length: 4 }, worker));
console.log(count, tally);
