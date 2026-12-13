import { App, FuzzySuggestModal, Modal, Notice, TFile } from 'obsidian';
import { checkDeviceFiles, exportFileName, importCandidates, parseBackup, serializeBackup } from './backup';
import { OneAtATime } from './confirm';
import { ConfirmModal } from './confirmModal';
import type FontTailorPlugin from './main';
import { nodeFs } from './sources';

let exporting: Promise<void> | null = null;
const importing = new OneAtATime();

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

/** Lets the user pick a JSON file in the vault, asks, then imports it. A bad file or a failed save changes nothing. */
export function importSettings(plugin: FontTailorPlugin): void {
	const files = importCandidates(plugin.app.vault.getFiles());
	if (!files.length) {
		new Notice('No JSON files in the vault. Put an exported settings file in the vault, then import it.', 10000);
		return;
	}
	// One import at a time: from choosing the file to the end of saving.
	const done = importing.start();
	if (!done) {
		new Notice('An import is already in progress.');
		return;
	}
	new BackupFileModal(plugin.app, plugin.modals, files, done, async (file) => {
		const fail = (e: unknown) => new Notice(`Could not import "${file.path}". ${message(e)} Nothing was changed.`, 10000);
		let backup;
		try {
			const text = await plugin.app.vault.read(file);
			if (plugin.unloaded) return done();
			backup = parseBackup(text);
			checkDeviceFiles(backup, plugin.sources.deviceFolders, nodeFs()?.path ?? null);
		} catch (e) {
			fail(e);
			return done();
		}
		const ask = new ConfirmModal(plugin.app, plugin.modals, 'Import settings', `Replace settings with "${file.path}"?`, 'Replace', () => {
			plugin.restore(backup, file.name).catch(fail).finally(done);
		});
		ask.onClosed = (confirmed) => confirmed || done();
		ask.open();
	}).open();
}

function message(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

class BackupFileModal extends FuzzySuggestModal<TFile> {
	private picked = false;

	constructor(app: App, private openSet: Set<Modal>, private files: TFile[], private onCancel: () => void, private onPick: (file: TFile) => Promise<void>) {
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
		// Obsidian closes the list before it calls onChooseItem, so wait for that call before treating this as a cancel.
		queueMicrotask(() => this.picked || this.onCancel());
	}

	getItems(): TFile[] {
		return this.files;
	}

	getItemText(file: TFile): string {
		return file.path;
	}

	onChooseItem(file: TFile): void {
		this.picked = true;
		void this.onPick(file);
	}
}
