import { type App, PluginSettingTab, Setting, type SettingDefinitionControl } from "obsidian";
import type PaperDropPlugin from "./main.ts";

export interface PaperDropSettings {
  libraries: string[];
  pdfFolder: string;
  noteFolder: string;
  bibFile: string;
  pdfName: string;
  and: string;
  ownProperties: string;
}

export const DEFAULT_SETTINGS: PaperDropSettings = {
  libraries: ["Papers"],
  pdfFolder: "_pdfs",
  noteFolder: "Inbox",
  bibFile: "references.bib",
  pdfName: "{{author}} - {{year}} - {{title}}",
  and: "and",
  ownProperties: "status: unread",
};

type TextKey = "pdfFolder" | "noteFolder" | "bibFile" | "pdfName" | "and";

const text = (key: TextKey, name: string, desc: string): SettingDefinitionControl => (
  { name, desc, control: { type: "text", key, placeholder: DEFAULT_SETTINGS[key] } });

const DEFINITIONS: SettingDefinitionControl[] = [
  {
    name: "Import automatically on this device",
    desc: "If you sync your vault, turn this on for one device only. Off by default on phones and tablets.",
    control: { type: "toggle", key: "autoImport" },
  },
  {
    name: "Paper folders",
    desc: "One per line. Each is its own library, with its own PDFs, notes and bibliography.",
    control: { type: "textarea", key: "libraries", rows: 4 },
  },
  text("pdfFolder", "PDF folder", "Inside each paper folder. Drop new PDFs here."),
  text("noteFolder", "Folder for new notes", "Inside each paper folder. You can move notes anywhere within the paper folder later."),
  text("bibFile", "Bibliography file", "Inside each paper folder."),
  text("pdfName", "PDF file name", "Fields: {{author}}, {{year}}, {{title}}."),
  text("and", "Word between two authors", "For example: Smith and Jones."),
  {
    name: "Your own properties",
    desc: "YAML added to every new note. Never changed afterwards.",
    control: { type: "textarea", key: "ownProperties", rows: 5 },
  },
];

export class PaperDropSettingTab extends PluginSettingTab {
  private plugin: PaperDropPlugin;

  constructor(app: App, plugin: PaperDropPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  /** Obsidian 1.13 and later builds the page, and its settings search, from this. */
  getSettingDefinitions(): SettingDefinitionControl[] {
    return DEFINITIONS;
  }

  getControlValue(key: string): unknown {
    if (key === "autoImport") return this.plugin.autoImport;
    if (key === "libraries") return this.plugin.settings.libraries.join("\n");
    return this.plugin.settings[key as TextKey | "ownProperties"];
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    const { plugin } = this;
    if (key === "autoImport") {
      plugin.setAutoImport(value === true);
      return;
    }
    const input = String(value);
    if (key === "libraries") plugin.settings.libraries = input.split("\n").map((line) => line.trim()).filter(Boolean);
    else if (key === "ownProperties") plugin.settings.ownProperties = input;
    else plugin.settings[key as TextKey] = input.trim() || DEFAULT_SETTINGS[key as TextKey];
    await plugin.saveSettings();
  }

  /** The same page for Obsidian before 1.13. */
  display(): void {
    this.containerEl.empty();
    for (const { name, desc, control } of DEFINITIONS) {
      const setting = new Setting(this.containerEl).setName(name).setDesc(desc ?? "");
      const value = this.getControlValue(control.key);
      const onChange = (changed: unknown) => this.setControlValue(control.key, changed);
      if (control.type === "toggle") {
        setting.addToggle((toggle) => toggle.setValue(value === true).onChange(onChange));
      } else if (control.type === "textarea") {
        setting.addTextArea((area) => {
          area.inputEl.rows = control.rows ?? 4;
          area.setValue(String(value)).onChange(onChange);
        });
      } else if (control.type === "text") {
        setting.addText((input) => input.setPlaceholder(control.placeholder ?? "").setValue(String(value)).onChange(onChange));
      }
    }
  }
}
