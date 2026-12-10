import { App, FuzzySuggestModal, Notice, TFile } from 'obsidian';
import { parseBackup, serializeBackup } from './backup';
import type FontTailorPlugin from './main';

/** Writes the settings to font-tailor-settings-<date>.json in the vault root. Exporting again the same day replaces that file. */
export async function exportSettings(plugin: FontTailorPlugin): Promise<void> {
	const d = new Date();
	const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
	const path = `font-tailor-settings-${date}.json`;
	const text = serializeBackup(plugin.data);
	try {
		const file = plugin.app.vault.getAbstractFileByPath(path);
		if (file instanceof TFile) await plugin.app.vault.modify(file, text);
		else await plugin.app.vault.create(path, text);
		new Notice(`Exported settings to "${path}".`);
	} catch (e) {
		console.error('Font Tailor: export', e);
		new Notice(`Could not export settings: ${e instanceof Error ? e.message : String(e)}`);
	}
}

/** Lets the user pick a JSON file in the vault, newest first, and imports it. A bad file changes nothing. */
export function importSettings(plugin: FontTailorPlugin): void {
	new BackupFileModal(plugin.app, async (file) => {
		let backup;
		try {
			backup = parseBackup(await plugin.app.vault.read(file));
		} catch (e) {
			new Notice(`Could not import "${file.path}". ${e instanceof Error ? e.message : String(e)} Nothing was changed.`, 10000);
			return;
		}
		await plugin.restore(backup, file.name);
	}).open();
}

class BackupFileModal extends FuzzySuggestModal<TFile> {
	constructor(app: App, private onPick: (file: TFile) => Promise<void>) {
		super(app);
		this.setPlaceholder('Choose a settings file to import');
	}

	getItems(): TFile[] {
		return this.app.vault.getFiles().filter((f) => f.extension === 'json').sort((a, b) => b.stat.mtime - a.stat.mtime);
	}

	getItemText(file: TFile): string {
		return file.path;
	}

	onChooseItem(file: TFile): void {
		void this.onPick(file);
	}
}
