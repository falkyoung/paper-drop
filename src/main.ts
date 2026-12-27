import {
  type App, debounce, getFrontMatterInfo, loadPdfJs, Modal, normalizePath, Notice, parseYaml, Platform, Plugin,
  requestUrl, Setting, stringifyYaml, type TAbstractFile, TFile, Vault,
} from "obsidian";
import {
  abstractFromPdf, bibIds, bibKeys, bibtexFor, citekeyFor, embeddedTitle, fileNameFor, identify, lookUp, norm,
  type Paper, paperProperties, putBibEntry, safeFileName,
} from "./paper.ts";
import { type PdfJs, readPdf } from "./pdf.ts";
import { DEFAULT_SETTINGS, type PaperDropSettings, PaperDropSettingTab } from "./settings.ts";

const RETRY_MINUTES = 5;
const AUTO_IMPORT = "paper-drop-auto-import";

interface Library {
  pdfNames: Set<string>;
  byTitle: Map<string, TFile>;
  byDoi: Map<string, TFile>;
  keys: Set<string>;
  /** DOIs and arXiv IDs in the bibliography. */
  bibIds: Set<string>;
}

export default class PaperDropPlugin extends Plugin {
  settings: PaperDropSettings = DEFAULT_SETTINGS;
  /** Per device (not synced), so that two devices don't import the same PDF. */
  autoImport = true;
  private queue: Promise<unknown> = Promise.resolve();
  private retryTimer: number | null = null;
  private failedBefore = false;
  /** PDFs whose paper is in the bibliography but has no note. */
  private withoutNote = new Set<string>();
  private lastArxivRequest = 0;
  private importSoon = debounce(() => void this.importAll(false), 2000, true);

  async onload(): Promise<void> {
    this.settings = { ...DEFAULT_SETTINGS, ...(await this.loadData()) as Partial<PaperDropSettings> | null };
    const auto: unknown = this.app.loadLocalStorage(AUTO_IMPORT);
    this.autoImport = auto ? auto !== "off" : !Platform.isMobile; // true: saved by 1.0.1 or earlier
    this.addSettingTab(new PaperDropSettingTab(this.app, this));

    this.addCommand({
      id: "import-new-pdfs", name: "Import new PDFs now", callback: () => void this.importAll(true),
    });
    this.addCommand({
      id: "set-metadata", name: "Look up metadata for this note by DOI or arXiv ID",
      checkCallback: (checking) => {
        const note = this.app.workspace.getActiveFile();
        const root = note?.extension === "md" ? this.libraryOf(note.path) : undefined;
        if (!note || root === undefined || !this.pdfOf(note)) return false;
        if (!checking) new IdentifierModal(this.app, (id) => this.run(() => this.setMetadata(root, note, id))).open();
        return true;
      },
    });

    this.app.workspace.onLayoutReady(() => {
      const onChange = (file: TAbstractFile) => {
        if (this.autoImport && this.isWatched(file)) this.importSoon();
      };
      this.registerEvent(this.app.vault.on("create", onChange));
      this.registerEvent(this.app.vault.on("modify", onChange)); // a download that has just finished
      this.registerEvent(this.app.vault.on("rename", onChange));
      if (this.autoImport) this.importSoon();
    });
  }

  onunload(): void {
    this.importSoon.cancel();
    this.clearRetry();
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  setAutoImport(on: boolean): void {
    this.autoImport = on;
    this.app.saveLocalStorage(AUTO_IMPORT, on ? "on" : "off"); // Obsidian doesn't store false
    if (on) {
      this.importSoon();
    } else {
      this.importSoon.cancel();
      this.clearRetry();
    }
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  // ---------- where things are ----------

  private path(root: string, name: string): string {
    return normalizePath(`${root}/${name}`);
  }

  private libraryOf(path: string): string | undefined {
    return this.settings.libraries.find((root) => path.startsWith(normalizePath(root) + "/"));
  }

  private isWatched(file: TAbstractFile): file is TFile {
    return file instanceof TFile && file.extension.toLowerCase() === "pdf"
      && this.settings.libraries.some((root) => file.parent?.path === this.path(root, this.settings.pdfFolder));
  }

  private pdfOf(note: TFile): TFile | null {
    const value: unknown = this.app.metadataCache.getFileCache(note)?.frontmatter?.pdf;
    const link = String(Array.isArray(value) ? value[0] ?? "" : value ?? "").match(/\[\[([^\]|#]+)/)?.[1];
    return link ? this.app.metadataCache.getFirstLinkpathDest(link, note.path) : null;
  }

  /** Is the PDF linked from anywhere, apart from the "pdf" property of its own note? */
  private isLinked(pdf: TFile, own?: TFile): boolean {
    return Object.entries(this.app.metadataCache.resolvedLinks)
      .some(([source, links]) => (links[pdf.path] ?? 0) > (source === own?.path ? 1 : 0));
  }

  private freePath(folder: string, stem: string, extension: string, own = ""): string {
    // ignore case, as Windows and macOS do
    const taken = new Set(this.app.vault.getFolderByPath(folder)?.children.map((f) => f.path.toLowerCase()));
    taken.delete(own.toLowerCase());
    let path = this.path(folder, `${stem}.${extension}`);
    for (let n = 2; taken.has(path.toLowerCase()); n++) {
      path = this.path(folder, `${stem} ${n}.${extension}`);
    }
    return path;
  }

  private async ensureFolder(path: string): Promise<void> {
    if (!this.app.vault.getFolderByPath(path)) await this.app.vault.createFolder(path);
  }

  private async readLibrary(root: string): Promise<Library> {
    const library: Library = { pdfNames: new Set(), byTitle: new Map(), byDoi: new Map(), keys: new Set(), bibIds: new Set() };
    const notes: TFile[] = [];
    const folder = this.app.vault.getFolderByPath(normalizePath(root));
    if (folder) {
      Vault.recurseChildren(folder, (file) => {
        if (file instanceof TFile && file.extension === "md") notes.push(file);
      });
    }
    for (const note of notes) {
      // read the files themselves: the metadata cache may still be incomplete at startup
      const text = await this.app.vault.cachedRead(note);
      const properties = readProperties(text);
      if (!properties || !("pdf" in properties)) continue;
      // also PDFs linked in the text, e.g. an annotated second copy
      for (const m of text.matchAll(/\[\[(?:[^\]|#]*\/)?([^\]|#/]+\.pdf)/gi)) library.pdfNames.add(m[1] ?? "");
      const title = norm(asText(properties.title));
      const doi = norm(asText(properties.doi));
      if (title) library.byTitle.set(title, note);
      if (doi) library.byDoi.set(doi, note);
      const key = asText(properties.citekey);
      if (key) library.keys.add(key);
    }
    const bib = this.app.vault.getFileByPath(this.path(root, this.settings.bibFile));
    if (bib) {
      const text = await this.app.vault.read(bib);
      for (const key of bibKeys(text)) library.keys.add(key);
      library.bibIds = bibIds(text);
    }
    return library;
  }

  // ---------- network ----------

  private get = async (url: string): Promise<string | null> => {
    for (const wait of [5, 20, 0]) {
      if (url.includes("//export.arxiv.org/")) {
        // arXiv asks for at most one request every 3 seconds
        await sleep(Math.max(0, this.lastArxivRequest + 3000 - Date.now()));
        this.lastArxivRequest = Date.now();
      }
      const response = await requestUrl({ url, throw: false });
      if (response.status < 300) return response.text;
      if (response.status === 400 || response.status === 404) return null;
      if (!wait || (response.status !== 429 && response.status < 500)) {
        throw new Error(`${new URL(url).hostname} answered with status ${response.status}`);
      }
      await sleep(wait * 1000);
    }
    return null;
  };

  // ---------- import ----------

  /** One job at a time, so that two never write the same files. */
  private run<T>(job: () => Promise<T>): Promise<T> {
    const result = this.queue.then(job);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private importAll(byHand: boolean): Promise<void> {
    return this.run(async () => {
      this.clearRetry();
      let found = 0;
      let failure: unknown = null;
      for (const root of this.settings.libraries) {
        try {
          found += await this.importLibrary(root, byHand);
        } catch (error) {
          console.error("Paper Drop:", error);
          failure = error;
        }
      }
      if (failure) {
        const later = this.autoImport ? ` Trying again in ${RETRY_MINUTES} minutes.` : "";
        if (byHand || !this.failedBefore) new Notice(`Paper import stopped: ${messageOf(failure)}.${later}`);
        if (this.autoImport) this.retryTimer = window.setTimeout(() => void this.importAll(false), RETRY_MINUTES * 60_000);
      } else if (byHand) {
        const missing = this.settings.libraries.map((root) => this.path(root, this.settings.pdfFolder))
          .filter((path) => !this.app.vault.getFolderByPath(path));
        if (missing.length) new Notice(`Folder not found: ${missing.join(", ")}\nCreate it and put your PDFs there.`, 8000);
        else if (!found) new Notice("No new PDFs.");
      }
      this.failedBefore = failure !== null;
    });
  }

  private async importLibrary(root: string, byHand: boolean): Promise<number> {
    const folder = this.app.vault.getFolderByPath(this.path(root, this.settings.pdfFolder));
    const pdfs = folder?.children.filter((f): f is TFile => this.isWatched(f)) ?? [];
    if (!pdfs.length) return 0;
    const library = await this.readLibrary(root);
    const ownProperties = parseOwnProperties(this.settings.ownProperties);
    let found = 0;
    for (const pdf of pdfs) {
      if (library.pdfNames.has(pdf.name) || (!byHand && this.withoutNote.has(pdf.path))) continue;
      found++;
      await this.importPdf(root, library, pdf, ownProperties, byHand);
    }
    return found;
  }

  private async importPdf(
    root: string, library: Library, pdf: TFile, ownProperties: Record<string, unknown> | null, byHand: boolean,
  ): Promise<void> {
    let content;
    try {
      content = await readPdf(await loadPdfJs() as PdfJs, await this.app.vault.readBinary(pdf));
    } catch (error) {
      // still being written (then another change follows), or damaged
      console.warn(`Paper Drop: cannot read ${pdf.path}`, error);
      if (byHand) new Notice(`Cannot read ${pdf.name}`);
      return;
    }

    const paper = await identify(this.get, content, pdf.name);
    if (paper) {
      const twin = (paper.doi && library.byDoi.get(norm(paper.doi))) || library.byTitle.get(norm(paper.title));
      if (twin) {
        if (this.isLinked(pdf)) return; // in use somewhere, e.g. annotated: hands off
        const duplicates = this.path(root, `${this.settings.pdfFolder}/_duplicates`);
        await this.ensureFolder(duplicates);
        await this.app.fileManager.renameFile(pdf, this.freePath(duplicates, pdf.basename, "pdf"));
        new Notice(`Already in your library: ${twin.basename}`);
        return;
      }
      // imported before, but the note is missing: probably it has not been synced to this device yet
      if ([paper.doi, paper.arxiv].some((id) => id && library.bibIds.has(norm(id)))) {
        this.withoutNote.add(pdf.path);
        new Notice(`Not imported: ${paper.title}\nIt is in ${this.settings.bibFile}, but has no note here. `
          + "If your vault is still syncing, wait for it to finish. If you deleted the note, "
          + "delete the BibTeX entry too and import again.", 12000);
        return;
      }
      paper.abstract ||= abstractFromPdf(content.text);
    }

    const title = paper?.title ?? (embeddedTitle(content) || pdf.basename);
    const key = paper ? citekeyFor(paper, library.keys) : "";
    if (paper) await this.renamePdf(pdf, paper);

    const properties = {
      title,
      ...ownProperties,
      aliases: key ? [key] : [],
      added: window.moment().format("YYYY-MM-DD"),
      ...(paper ? paperProperties(paper, key)
        : { authors: [], year: "", citekey: "", abstract: abstractFromPdf(content.text), needs_metadata: true }),
      pdf: [`[[${pdf.name}]]`],
    };
    const noteFolder = this.path(root, this.settings.noteFolder);
    await this.ensureFolder(noteFolder);
    const note = await this.app.vault.create(
      this.freePath(noteFolder, safeFileName(title), "md"), `---\n${stringifyYaml(properties)}---\n`);
    if (paper) await this.writeBib(root, paper, key);

    library.pdfNames.add(pdf.name);
    library.byTitle.set(norm(title), note);
    if (paper?.doi) library.byDoi.set(norm(paper.doi), note);
    if (key) library.keys.add(key);

    const notice = new Notice(paper ? `Paper added: ${title}`
      : `Paper added, but no metadata found: ${title}\nOpen the note and run "Look up metadata for this note".`, 8000);
    notice.messageEl.addEventListener("click", () => void this.app.workspace.getLeaf(false).openFile(note));
  }

  /**
   * A PDF that is linked elsewhere, e.g. because it is annotated, keeps its name: renaming it may open
   * Obsidian's "update links?" dialog, and the import would wait for it.
   */
  private async renamePdf(pdf: TFile, paper: Paper, note?: TFile): Promise<void> {
    if (this.isLinked(pdf, note)) return;
    const stem = fileNameFor(paper, this.settings.pdfName, this.settings.and);
    const path = this.freePath(pdf.parent?.path ?? "", stem, "pdf", pdf.path);
    if (path === pdf.path) return;
    await this.app.vault.rename(pdf, path);
    if (note) {
      await this.app.fileManager.processFrontMatter(note, (properties: Record<string, unknown>) => {
        properties.pdf = [`[[${pdf.name}]]`];
      });
    }
  }

  private async writeBib(root: string, paper: Paper, key: string, oldKey = ""): Promise<void> {
    const path = this.path(root, this.settings.bibFile);
    const entry = bibtexFor(paper, key);
    const file = this.app.vault.getFileByPath(path);
    if (file) await this.app.vault.process(file, (bib) => putBibEntry(bib, entry, oldKey));
    else await this.app.vault.create(path, entry);
  }

  /** Fill in or correct a note's metadata. Returns an error message for the user, or null. */
  private async setMetadata(root: string, note: TFile, identifier: string): Promise<string | null> {
    const paper = await lookUp(this.get, identifier);
    if (!paper) return "Nothing found for this DOI or arXiv ID.";
    const pdf = this.pdfOf(note);
    const library = await this.readLibrary(root);
    const old = readProperties(await this.app.vault.read(note));
    const oldKey = asText(old?.citekey);
    library.keys.delete(oldKey);
    const twin = (paper.doi && library.byDoi.get(norm(paper.doi))) || library.byTitle.get(norm(paper.title));
    if (twin && twin.path !== note.path) return `Already in your library: ${twin.basename}`;

    const key = citekeyFor(paper, library.keys);
    await this.app.fileManager.processFrontMatter(note, (properties: Record<string, unknown>) => {
      const { abstract, ...rest } = paperProperties(paper, key);
      Object.assign(properties, { title: paper.title }, rest);
      if (abstract) properties.abstract = abstract;
      const aliases = Array.isArray(properties.aliases) ? properties.aliases as unknown[] : [];
      if (!aliases.includes(key)) properties.aliases = [key, ...aliases];
      delete properties.needs_metadata;
    });
    await this.writeBib(root, paper, key, oldKey);
    if (pdf) await this.renamePdf(pdf, paper, note);
    const path = this.freePath(note.parent?.path ?? "", safeFileName(paper.title), "md", note.path);
    if (path !== note.path) await this.app.fileManager.renameFile(note, path);
    new Notice(`Metadata updated: ${paper.title}`);
    return null;
  }
}

/** Property values can be anything the user typed. */
function asText(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}

function parseOwnProperties(text: string): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = parseYaml(text);
  } catch {
    value = text;
  }
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error('"Your own properties" in the settings needs lines like "status: unread"');
  }
  return value as Record<string, unknown>;
}

function readProperties(text: string): Record<string, unknown> | null {
  const info = getFrontMatterInfo(text);
  if (!info.exists) return null;
  try {
    return parseYaml(info.frontmatter) as Record<string, unknown> | null;
  } catch {
    return null;
  }
}

class IdentifierModal extends Modal {
  private submit: (identifier: string) => Promise<string | null>;

  constructor(app: App, submit: (identifier: string) => Promise<string | null>) {
    super(app);
    this.submit = submit;
  }

  onOpen(): void {
    this.setTitle("Look up metadata");
    let value = "";
    const message = createEl("p");
    const go = async () => {
      if (!value.trim()) return;
      message.setText("Looking up…");
      try {
        const problem = await this.submit(value);
        if (problem) message.setText(problem);
        else this.close();
      } catch (error) {
        console.error("Paper Drop:", error);
        message.setText(`Lookup failed: ${messageOf(error)}`);
      }
    };
    new Setting(this.contentEl).setName("DOI, arXiv ID or link").addText((input) => {
      input.onChange((text) => { value = text; });
      input.inputEl.addEventListener("keydown", (event) => { if (event.key === "Enter") void go(); });
    });
    new Setting(this.contentEl).addButton((button) => button.setButtonText("Look up").setCta().onClick(() => void go()));
    this.contentEl.append(message);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
