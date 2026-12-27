import { type App, PluginSettingTab, Setting } from "obsidian";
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

export class PaperDropSettingTab extends PluginSettingTab {
  private plugin: PaperDropPlugin;

  constructor(app: App, plugin: PaperDropPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl, plugin } = this;
    const { settings } = plugin;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Import automatically on this device")
      .setDesc("If you sync your vault, turn this on for one device only. Off by default on phones and tablets.")
      .addToggle((toggle) => toggle.setValue(plugin.autoImport).onChange((on) => plugin.setAutoImport(on)));

    new Setting(containerEl)
      .setName("Paper folders")
      .setDesc("One per line. Each is its own library, with its own PDFs, notes and bibliography.")
      .addTextArea((area) => {
        area.inputEl.rows = 4;
        area.setValue(settings.libraries.join("\n")).onChange(async (value) => {
          settings.libraries = value.split("\n").map((line) => line.trim()).filter(Boolean);
          await plugin.saveSettings();
        });
      });

    const text = (key: "pdfFolder" | "noteFolder" | "bibFile" | "pdfName" | "and", name: string, desc: string) =>
      new Setting(containerEl).setName(name).setDesc(desc).addText((input) => input
        .setPlaceholder(DEFAULT_SETTINGS[key]).setValue(settings[key]).onChange(async (value) => {
          settings[key] = value.trim() || DEFAULT_SETTINGS[key];
          await plugin.saveSettings();
        }));
    text("pdfFolder", "PDF folder", "Inside each paper folder. Drop new PDFs here.");
    text("noteFolder", "Folder for new notes", "Inside each paper folder. You can move notes anywhere within the paper folder later.");
    text("bibFile", "Bibliography file", "Inside each paper folder.");
    text("pdfName", "PDF file name", "Fields: {{author}}, {{year}}, {{title}}.");
    text("and", "Word between two authors", "For example: Smith and Jones.");

    new Setting(containerEl)
      .setName("Your own properties")
      .setDesc("YAML added to every new note. Never changed afterwards.")
      .addTextArea((area) => {
        area.inputEl.rows = 5;
        area.setValue(settings.ownProperties).onChange(async (value) => {
          settings.ownProperties = value;
          await plugin.saveSettings();
        });
      });
  }
}
