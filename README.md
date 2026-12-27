# Paper Drop

Drop a paper's PDF into a folder in your [Obsidian](https://obsidian.md) vault and get:

- the PDF, renamed to `Author - Year - Title.pdf`
- a note with title, authors, year, abstract, DOI or arXiv ID, and citekey
- an entry in a `references.bib`

I built this for my own workflow. I read and annotate papers in Obsidian and only used a reference manager to get the
metadata. I wanted that part to happen inside the vault, on whichever device I'm using, without a background service
or a script to run.

![Dropping a PDF into the vault, opening its note, and quoting from the paper](images/demo.gif)

It works on desktop and iPad. I haven't tried it on a phone yet.

## How to use it

1. In the settings, choose your paper folder. The default is `Papers`.
2. Create a `_pdfs` folder inside it and put your PDFs there.
3. New notes show up in `Papers/Inbox`. Move them anywhere within the paper folder.

If a paper isn't found, or the wrong one was, open its note and run **Look up metadata for this note by DOI or arXiv
ID**. **Import new PDFs now** starts an import by hand.

Folder names, the PDF name and the properties of new notes can be changed in the settings.

## Works well with

Paper Drop doesn't need any other plugins. These two are part of my own setup:

- [PDF++](https://github.com/RyotaUshio/obsidian-pdf-plus) for highlighting and quoting. In the GIF, everything after
  opening the PDF is PDF++.
- [Custom Selectors](https://github.com/hodie/obsidian-custom-selectors) for a reading status you pick from a dropdown.
  Add a selector called `selector.status` in its settings. Then replace `status: unread` with `selector.status: unread`
  under "Your own properties" in the Paper Drop settings.

## Good to know

- Papers are found by the DOI or arXiv ID in the PDF, or else by title. When in doubt, the note is marked with
  `needs_metadata` instead of guessing. Scanned PDFs without text always end up there.
- If you already have a paper, the new PDF goes to `_pdfs/_duplicates`.
- PDFs that are linked from other notes are not renamed or moved.
- Importing doesn't change existing notes. The lookup command overwrites the metadata of the open note, but not your
  text or your own properties.
- To import a paper again, delete its note and its BibTeX entry.
- If you sync your vault, turn on automatic import on one device only, and let the sync finish before importing by hand.

## Network use

To get the metadata, the plugin contacts [Crossref](https://www.crossref.org) (`api.crossref.org`) and
[arXiv](https://arxiv.org) (`export.arxiv.org`). It sends the DOIs and arXiv IDs found in the PDF. If those don't lead
to the paper, it sends the title or the first 120 characters of the text. The PDF itself is never uploaded.

Please don't put confidential documents into the PDF folder.

## Development

```bash
npm install
npm run build
npm test
```

Bug reports are welcome, ideally with the DOI or arXiv ID of the paper. This is a spare-time project, so it may take me
a while to answer.

Created with Claude Code.

## License

[MIT](LICENSE)

The paper in the GIF is [SkyDreamer](https://arxiv.org/abs/2510.14783) by Verraest et al.
([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).
