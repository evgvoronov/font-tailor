# Font Tailor

Change the fonts Obsidian uses, either broadly or one style at a time. Pick from the free Google Fonts catalog or use your own font files.

![A note with Playfair Display headings, Literata text and a monospace font for code](design/screenshots/v1/reading-view.png)

## What it does

- **Broad overrides.** Set one font for note text, one for the interface (menus, sidebars, tabs, settings) and one for monospace (code, frontmatter, tables in source mode).
- **Per-style overrides.** Give italic, bold, bold italic, each heading level H1 to H6, inline code and code blocks their own family, weight and italic.
- **Fallback chain.** An empty slot uses the slot it hangs under, so one font for text already covers italic, bold and headings. Bold italic uses Bold if Bold is set, otherwise Italic, otherwise Text. Text, Interface and Monospace use Obsidian's own font when empty.
- **Live preview.** A sample note next to the slots shows every change. Hover a slot to see what it affects, or select part of the note to pick its font.
- **Google Fonts picker.** Search and filter the catalog (serif, sans, mono, display, handwriting), preview each font in your own languages, pick a weight and italic, and see the download size before you apply it. Fonts your slots use come first in every list, labeled with the slots ("In use: Text, Italic"). The **Downloaded** filter lists the Google fonts already in the vault.
- **Downloaded fonts.** A collapsed section at the bottom of the settings lists every downloaded Google family: size on disk, the styles and scripts downloaded, and which slots use it. Families no slot uses can be deleted, with Undo. If the deletion cannot be saved, the files are written back; if the Undo cannot be saved, the files are removed again. A download fetches the files first and writes them together with the record, in the same queue as deleting and Undo, so it cannot write over files an Undo put back. A download that was still running when you deleted the family writes nothing when it finishes. If the family's empty folder cannot be removed after a deletion, or a partial download file cannot be removed after a failed save, a notice that stays until you close it names the folder or file. A font file counts as downloaded only if the settings record it; any other file there is fetched and written again, and if that change cannot be saved, the file gets its old bytes back.
- **Matching x-height.** When italic, bold, bold italic or inline code use another font than the text, the plugin scales that font so its lowercase letters are as tall as the text's. A handwriting italic next to a monospace text no longer looks tiny. Turn it off with **Match x-height of mixed fonts**.
- **Size per slot.** The picker's **Size** slider (80% to 130%) overrides the automatic size for one slot; **Auto** returns it to x-height matching. Slots that take their font from it take its size too, unless they set their own. A slot with a manual size shows it next to its style, for example **115%**, and its reset clears the size with the font.
- **Override theme fonts.** Some themes set fonts on headings, emphasis, code or menus directly and win over the plugin. Turn on **Override theme fonts** and every slot you set wins over the theme's and CSS snippets' rules, unless they mark the font `!important`. Slots you left on Obsidian stay with the theme. Off by default.
- **Your languages.** Tell the plugin which scripts you write in (Latin, Cyrillic, Greek, CJK, Thai and others). The picker shows a sample line for each, can hide fonts that miss one, and a slot warns when its font lacks a script.
- **Reset all, with a question first.** **Reset all** asks "Reset 3 overrides?" before it clears anything; **Cancel** keeps every slot. It counts the slots that have a font set, after any change you just made has been saved, and it clears exactly the slots it counted: a slot you set while the question is open stays. Languages, font sources and the toggles stay. The button is disabled when no slot is set. The notice after a reset still offers Undo.
- **Export and import settings.** **Export** waits until every change you made has been saved, then writes the slots (font, weight, italic, size), your languages, the two toggles and the font details of the fonts in use to a JSON file in the vault. Font sources are not in the file. They are part of the plugin settings, which sync with the vault; only the font files outside the vault stay on the device they are on. Export checks the file the way Import does, Font sources included: a slot that uses a font from a folder no longer under Font sources is refused with a notice instead of being written to a file that Import would refuse. **Import** asks, then reads such a file back. Use it to keep a copy before **Reset all**, or to move a setup to another vault. Both are also commands: **Font Tailor: Export settings** and **Font Tailor: Import settings**.
- **Your own fonts.** Use TTF, OTF, WOFF and WOFF2 files from vault folders, import font files into the vault, and on desktop use folders outside the vault and the fonts installed on your computer.

![Settings: the slot tree on the left and the preview note on the right](design/screenshots/v3/settings-wide.png)

![The font picker with the Downloaded filter: the fonts in use come first, each labeled with its slots, and the Size slider at 115%](design/screenshots/v3/picker-downloaded.png)

![Downloaded fonts in the settings: size, styles, scripts and the slots that use each family](design/screenshots/v3/downloaded-fonts.png)

![A Caveat italic in JetBrains Mono text, with Match x-height off and on](design/screenshots/v3/x-height.png)

## How to use

1. Open **Settings → Font Tailor**.
2. Select **Change** next to **My languages** if the defaults (Latin plus the scripts of Obsidian's language and your system languages) are not what you write in.
3. Select the font box of a slot (for example **Text**) to open the picker, choose a font, weight and italic, then select **Use**. To make the slot larger or smaller, move **Size**; the notes and the preview follow while you drag.
4. To return a slot to its parent, select the reset icon next to it. **Reset all** clears every override after you confirm.

## Export and import settings

1. Select **Export** next to **Back up settings** (or run **Font Tailor: Export settings** from the command palette). The plugin writes a new `font-tailor-settings-YYYY-MM-DD-HH-mm-ss-SSS.json` to the vault root, with milliseconds. Export never writes over a file: if a file or folder with that name is already there, it adds `-2`, `-3` and so on to the name. A second Import while one is still open is refused.
2. To restore, select **Import** (or run **Font Tailor: Import settings**) and choose the file. The list shows every JSON file in the vault: exports named `font-tailor-settings-…` first, then the other JSON files, each group newest first. To move a setup to another vault or device, copy the exported file anywhere into that vault, under any name. A JSON file that is not a Font Tailor settings file is refused with a notice. After you confirm **Replace**, the imported settings replace the current slots, languages and toggles; your Font sources stay as they are. The notice offers Undo. Undo works only for the latest change: once you import, reset or change a setting again, older Undo buttons do nothing, even if that change is still being saved. Changes are saved one at a time in the order you made them. If a change cannot be saved, the plugin says so and the settings stay as they were. Because a failed save may still have written the file, the plugin then saves the previous settings again. Font files the change wrote or removed (importing font files, deleting a downloaded font, its Undo, saving a finished download) are put back too, and a folder the change created is removed again if it is still empty. A file operation that failed partway counts as done, so a partial file is removed and a file that may have been removed is written back if it is missing. Writing files back never removes the ones already written back, and a file still in place is left alone; if writing back fails, or the previous settings cannot be saved again, a separate notice that stays until you close it names the files, folders or the save error, and the first notice no longer says nothing was changed. An imported file whose partial copy cannot be removed fails the whole import this way instead of being skipped. The same holds for importing a settings file: its notice says nothing was changed only when everything was put back.

The file holds a `format` name, a `version` number and the `settings`. Import checks the whole file before it changes anything. `format`, `version`, `settings`, `slots` and `fonts` are required, and every font a slot uses must have an entry in `fonts`. A file that is not valid JSON, is not a Font Tailor settings file, was made by a newer plugin version, misses a required field or has a value of the wrong type is refused with a notice, and the settings stay as they were. When an optional setting (`scripts`, `matchXHeight`, `forceFonts`) is missing, import returns it to its default. Unknown fields are ignored. Files from the first version of this feature also have `sources`; import ignores it and keeps your Font sources.

Import also checks where font files are, so a settings file cannot make the plugin read other files. A font from a vault folder must have a path inside the vault (an absolute path or `..` is refused), and that path must be inside one of the vault folders listed under **Font sources**. On desktop the plugin also compares the real paths of the file and of those vault folders, after following symbolic links and Windows junctions, so a link inside a vault folder cannot point outside it; a vault file that does not exist yet is checked by where its folders lead. A font from a device folder is refused unless its files are inside a folder listed under **Font sources** on this device. Device folders are compared by real paths the same way; a device file that does not exist on this device is refused. Add the folder to Font sources first, then import again. On mobile, which has no file system access, any font from a device folder or installed on a device is refused. The check runs when you choose the file and again right before the settings are replaced, against the Font sources at that moment. In all these cases the whole file is refused and nothing changes.

Vault and folder fonts that came from an imported settings file stay marked as imported in the plugin settings. Every time the plugin is about to read one of their files, and right after you change Font sources, it checks the files again the same way, against the Font sources at that moment and with links resolved again. If a file is no longer inside a listed folder (you removed the folder from Font sources, or a link in it now points elsewhere), the plugin reads nothing, the slot falls back, its row says why, and a notice says to add the folder to Font sources. The stored paths are kept, so the font works again once its folder is back. Fonts you set up yourself, without importing a settings file, work as before: removing their folder from Font sources does not stop them. Choosing an imported font again in the picker makes it your own. Undo of an import puts the marks back as they were, and the mark never goes into an exported file.

Downloaded font files are not in the export. After an import, the plugin downloads the Google fonts the slots need that are not in the vault yet. Fonts from vault folders, device folders or installed fonts must be on the device for the slots to use them.

Removing an override or disabling the plugin gives the fonts back to Obsidian.

## Font sources

All sources share the same picker (filter **My fonts**), slots and fallback chain. Open them with **Settings → Font Tailor → Font sources → Manage**.

- **Google Fonts.** Always on. A font is downloaded when a slot uses it, then works offline.
- **Vault folders.** By default `<config folder>/fonts` (usually `.obsidian/fonts`) and `fonts/`, plus any folders you add. These sync with the vault and work on mobile.
- **Import font files.** Choose or drop TTF, OTF, WOFF or WOFF2 files. They are copied into `fonts/` in the vault, so they sync. If every file is refused, nothing changes: no folder is created and `fonts/` is not added to Font sources.
- **Folders on this device** (desktop only). Folders outside the vault. The list syncs with the plugin settings, but the fonts in those folders do not: a folder is used only on a device where it exists.
- **Installed fonts** (desktop only). The fonts installed on the computer.

![The Font sources window](design/screenshots/v2/sources-modal.png)

The plugin reads family, weight, italic and supported scripts from the font's `name`, `OS/2`, `post` and `cmap` tables (TTF, OTF, TTC, WOFF). Obsidian has no Brotli decoder for WOFF2 tables, so for WOFF2 files the family, weight and italic come from the file name (for example `Inter-SemiBoldItalic.woff2`) and the scripts are measured in the browser.

## Desktop only features

The plugin works on mobile, except for two font sources that need file system access only the desktop app has:

- **Folders on this device** read font files from folders outside the vault that you add yourself.
- **Installed fonts** lists the fonts installed on the computer, through the Local Font Access API or, when it is not available, by reading the operating system's font folders (for example `C:\Windows\Fonts` and your user font folder on Windows, `/Library/Fonts` and `~/Library/Fonts` on macOS, `/usr/share/fonts` and `~/.local/share/fonts` on Linux).

These two sources are the only places the plugin touches files outside the vault. There it lists the folders you added (and the operating system's font folders) and reads font files. It never writes, moves or deletes anything outside the vault. Fonts from them do not sync. On another device, a slot that uses one falls back to Obsidian's font and says why.

## Network use

Font Tailor contacts Google Fonts only, and only for the Google Fonts features:

- `https://fonts.google.com/metadata/fonts`: the list of Google Fonts. It is downloaded when you first open the font picker and cached in the plugin folder for 30 days.
- `https://fonts.googleapis.com/css2` and `https://fonts.gstatic.com`: font files. While the picker is open, it loads the fonts you browse for the previews and asks for their file sizes. When you apply a font, the plugin downloads the weights and styles your slots use, in the subsets of your languages, and stores them in the vault.

The requests contain only font family names, weights, styles and subsets. Nothing about your vault or notes is sent. There is no telemetry, no account and no API key. Fonts from vault folders, imported files, device folders and installed fonts never use the network. Once a font is downloaded, it works offline.

## Files written

- `<config folder>/plugins/font-tailor/fonts/`: downloaded Google Fonts files.
- `<config folder>/plugins/font-tailor/catalog.json`: the cached Google Fonts list.
- `<config folder>/plugins/font-tailor/data.json`: settings.
- `fonts/` in the vault root: font files you import.
- `font-tailor-settings-YYYY-MM-DD-HH-mm-ss-SSS.json` in the vault root: settings you export.

`<config folder>` is usually `.obsidian`. Downloaded and imported files stay in the vault after you remove an override or disable the plugin. Delete downloaded fonts no slot uses in **Settings → Font Tailor → Downloaded fonts**; delete imported files by hand.

## Manual install

Copy `main.js`, `styles.css` and `manifest.json` from the [latest release](https://github.com/evgvoronov/font-tailor/releases/latest) to `<Vault>/.obsidian/plugins/font-tailor/`, then enable Font Tailor in **Settings → Community plugins**.

## Development

Needs Node.js 18 or newer (tests need 22.6 or newer).

- `npm install` installs dependencies.
- `npm run dev` rebuilds `main.js` from `src/main.ts` on every change.
- `npm run build` type-checks and makes a production build.
- `npm run lint` runs ESLint with the Obsidian rules.
- `npm test` checks the fallback chain, the font file parser, the "in use" and "downloaded" logic, the size maths, size inheritance, loading settings from 1.0, the export and import format, Undo snapshots, the change queue (save order, which Undo still works, rollback after a failed save, font files put back), the file flows (importing font files, deleting a downloaded font and its Undo, downloads, with the folders they create, file operations that fail after their effect, a download that finishes after its family was deleted, cleanup failures that must be reported, a save that writes and then fails), the toggle clicks, the Reset all count, export after queued changes and the import check against the current Font sources, including a junction that leads out of a device folder or a vault folder, the import mark and the check before reading an imported font, and the picker draft that only its own picker can end (`test/`).

Source map: `slots.ts` (slot tree, fallback chain, fonts in use, sizes and x-height matching), `scripts.ts` (writing systems and samples), `catalog.ts` (font list), `fonts.ts` (downloads and font faces), `fontfile.ts` (font table parser), `sources.ts` and `sourcesModal.ts` (local font sources), `apply.ts` (body classes and CSS variables; the selectors are in `styles.css`), `backup.ts` (export and import format), `backupUi.ts` (export file and import picker), `changes.ts` (change queue and Undo generations), `files.ts` (file steps that can be put back), `fileFlows.ts` (changes that touch font files and folders), `confirm.ts` (Reset all count, latest Undo), `confirmModal.ts` (confirmation dialog), `settings.ts`, `downloads.ts` (downloaded fonts section), `picker.ts`, `note.ts` (preview).

## Releasing

Set `minAppVersion` in `manifest.json` if needed, then run `npm version patch` (or `minor`, `major`). It bumps the version in `package.json` and `manifest.json` and adds the entry to `versions.json`. Pushing a tag runs `.github/workflows/release.yml`, which builds and creates a draft GitHub release with `main.js`, `manifest.json` and `styles.css`.

## License

[MIT](LICENSE)
