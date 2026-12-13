import { App, FuzzySuggestModal, Modal, Notice, TFile } from 'obsidian';
import { BACKUP_PREFIX, exportFileName, parseBackup, serializeBackup } from './backup';
import { ConfirmModal } from './confirmModal';
import type FontTailorPlugin from './main';

let exporting: Promise<void> | null = null;

/** Writes the settings to a new font-tailor-settings-<date>-<time>.json in the vault root. A click while one is running joins it. */
export function exportSettings(plugin: FontTailorPlugin): Promise<void> {
	exporting ??= writeExport(plugin).finally(() => (exporting = null));
	return exporting;
}

async function writeExport(plugin: FontTailorPlugin): Promise<void> {
	const vault = plugin.app.vault;
	const path = exportFileName(new Date());
	try {
		const text = serializeBackup(plugin.data);
		// Never write a file that Import would refuse, for example after a hand edit of data.json.
		parseBackup(text);
		let file = vault.getAbstractFileByPath(path);
		if (file && !(file instanceof TFile)) throw new Error(`"${path}" is a folder.`);
		if (!file) {
			try {
				await vault.create(path, text);
			} catch (e) {
				// Created in the meantime, for example by sync: fall through to the existing-file case.
				file = vault.getAbstractFileByPath(path);
				if (!(file instanceof TFile)) throw e;
			}
		}
		if (file instanceof TFile) {
			// Only ever replace our own export (same second); anything else is left alone.
			try {
				parseBackup(await vault.read(file));
			} catch {
				throw new Error(`"${path}" already exists and is not a settings export.`);
			}
			await vault.modify(file, text);
		}
		new Notice(`Exported settings to "${path}".`);
	} catch (e) {
		console.error('Font Tailor: export', e);
		new Notice(`Could not export settings. ${message(e)}`, 10000);
	}
}

/** Lets the user pick an exported settings file, asks, then imports it. A bad file or a failed save changes nothing. */
export function importSettings(plugin: FontTailorPlugin): void {
	const files = plugin.app.vault.getFiles()
		.filter((f) => f.extension === 'json' && f.basename.startsWith(BACKUP_PREFIX))
		.sort((a, b) => b.stat.mtime - a.stat.mtime);
	if (!files.length) {
		new Notice(`No exported settings in the vault. Import lists JSON files whose name starts with "${BACKUP_PREFIX}".`, 10000);
		return;
	}
	new BackupFileModal(plugin.app, plugin.modals, files, async (file) => {
		const fail = (e: unknown) => new Notice(`Could not import "${file.path}". ${message(e)} Nothing was changed.`, 10000);
		let backup;
		try {
			const text = await plugin.app.vault.read(file);
			if (plugin.unloaded) return;
			backup = parseBackup(text);
		} catch (e) {
			fail(e);
			return;
		}
		new ConfirmModal(plugin.app, plugin.modals, 'Import settings', `Replace settings with "${file.path}"?`, 'Replace', () => {
			plugin.restore(backup, file.name).catch(fail);
		}).open();
	}).open();
}

function message(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

class BackupFileModal extends FuzzySuggestModal<TFile> {
	constructor(app: App, private openSet: Set<Modal>, private files: TFile[], private onPick: (file: TFile) => Promise<void>) {
		super(app);
		this.setPlaceholder('Choose a settings file to import');
	}

	onOpen(): void {
		void super.onOpen();
		this.openSet.add(this);
	}

	onClose(): void {
		this.openSet.delete(this);
		super.onClose();
	}

	getItems(): TFile[] {
		return this.files;
	}

	getItemText(file: TFile): string {
		return file.path;
	}

	onChooseItem(file: TFile): void {
		void this.onPick(file);
	}
}
