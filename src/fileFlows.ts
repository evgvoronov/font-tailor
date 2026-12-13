// Changes that touch font files as well as the settings: importing font files, deleting a downloaded
// family and its Undo, saving finished downloads. The plugin calls these with the vault adapter; the test
// calls the same functions with a fake one. A failed save puts files and folders back as they were.
// No Obsidian imports.
import type { Changes, OnRollback } from './changes.ts';
import { type FileStore, removeAll, removeFiles, writeFiles } from './files.ts';

export interface FolderStore extends FileStore {
	mkdir(path: string): Promise<void>;
	list(path: string): Promise<{ files: string[]; folders: string[] }>;
	rmdir(path: string, recursive: boolean): Promise<void>;
}

/** Creates `folder` if it is missing; returns whether this call created it. */
export async function makeFolder(store: FolderStore, folder: string): Promise<boolean> {
	if (await store.exists(folder)) return false;
	await store.mkdir(folder);
	return true;
}

/** Removes `folder` if it is there and empty. */
export async function removeIfEmpty(store: FolderStore, folder: string): Promise<void> {
	if (!(await store.exists(folder))) return;
	const list = await store.list(folder);
	// recursive: the desktop adapter cannot remove even an empty folder without it. Checked empty first.
	if (!list.files.length && !list.folders.length) await store.rmdir(folder, true);
}

/** Creates `folder` if missing and, if this call created it, removes it again when the change fails. */
async function folderInChange(store: FolderStore, folder: string, onRollback: OnRollback): Promise<void> {
	if (await makeFolder(store, folder)) onRollback(() => removeIfEmpty(store, folder));
}

/**
 * Copies font files into `folder` and records them with `record` (the list of imported files, the folder in
 * Font sources), all in one change. A file `check` refuses, or one whose name is taken, is skipped. If the
 * change cannot be saved, the files it wrote and the folder, if it created it, are removed.
 */
export function importFontFiles<D extends object>(
	changes: Changes<D>,
	store: FolderStore,
	folder: string,
	files: { name: string; bytes: () => Promise<ArrayBuffer> }[],
	check: (name: string, buf: ArrayBuffer) => Promise<void>,
	record: (added: string[]) => void,
): Promise<{ added: string[]; skipped: { name: string; reason: string }[] }> {
	return changes.run(async (_, onRollback) => {
		await folderInChange(store, folder, onRollback);
		const added: string[] = [];
		const skipped: { name: string; reason: string }[] = [];
		onRollback(() => removeAll(store, added));
		for (const f of files) {
			try {
				if (!f.name || /[\\/]/.test(f.name)) throw new Error('not a file name');
				const buf = await f.bytes();
				await check(f.name, buf);
				const target = `${folder}/${f.name}`;
				if (await store.exists(target)) throw new Error('a file with this name is already there');
				await store.writeBinary(target, buf);
				added.push(target);
			} catch (e) {
				skipped.push({ name: f.name, reason: e instanceof Error ? e.message : String(e) });
			}
		}
		record(added);
		return { added, skipped };
	});
}

/**
 * Deletes a downloaded family's files and its entry, in one change: if it cannot be saved, the files are
 * written back. Returns the Undo generation and the restore step for the Undo, or null when there was
 * nothing to delete. The restore writes the files back (creating the folder if needed) and registers removing
 * them, and the folder it created, if the Undo cannot be saved.
 */
export async function deleteFamily<D extends object, F extends { faces: { file: string }[] }>(
	changes: Changes<D>,
	store: FolderStore,
	files: () => Record<string, F>,
	family: string,
	canDelete: () => boolean,
): Promise<{ live: () => boolean; restore: (onRollback: OnRollback) => Promise<void> } | null> {
	const done = await changes.run(async (live, onRollback) => {
		const entry = files()[family];
		if (!entry || !canDelete()) return null;
		const saved = await removeFiles(store, [...new Set(entry.faces.map((f) => f.file))]);
		onRollback(() => writeFiles(store, saved));
		delete files()[family];
		return { entry, saved, live };
	});
	if (!done) return null;
	const { entry, saved, live } = done;
	const folder = entry.faces[0]?.file.split('/').slice(0, -1).join('/') ?? '';
	try {
		if (folder) await removeIfEmpty(store, folder);
	} catch (e) {
		console.error('Font Tailor: remove folder', folder, e);
	}
	return {
		live,
		restore: async (onRollback) => {
			if (folder) await folderInChange(store, folder, onRollback);
			await writeFiles(store, saved);
			onRollback(() => removeAll(store, [...saved.keys()]));
			files()[family] = entry;
		},
	};
}

/**
 * Writes downloaded files into `folder`, creating it if missing. A file already there is kept and not fetched.
 * If a fetch or write fails, the files this call wrote and the folder it created are removed (a failed
 * cleanup is only logged) and the error is rethrown.
 */
export async function downloadFiles(store: FolderStore, folder: string, files: { file: string; get: () => Promise<ArrayBuffer> }[]): Promise<{ written: string[]; madeFolder: string | null }> {
	const made = await makeFolder(store, folder);
	const written: string[] = [];
	try {
		for (const f of files) {
			if (await store.exists(f.file)) continue;
			await store.writeBinary(f.file, await f.get());
			written.push(f.file);
		}
	} catch (e) {
		try {
			await removeAll(store, written);
			if (made) await removeIfEmpty(store, folder);
		} catch (err) {
			console.error('Font Tailor: clean up failed download', folder, err);
		}
		throw e;
	}
	return { written, madeFolder: made ? folder : null };
}

/** A finished download: its entry, the files it wrote (never existing ones), and its folder if it created it. */
export interface Download<F> {
	files: F;
	written: string[];
	madeFolder: string | null;
}

/** Records finished downloads in one background change; if it cannot be saved, their new files and folders are removed. */
export function saveDownloads<D extends object, F>(changes: Changes<D>, store: FolderStore, files: () => Record<string, F>, got: Map<string, Download<F>>): Promise<void> {
	return changes.run((_, onRollback) => {
		for (const [family, d] of got) {
			const made = d.madeFolder;
			if (made) onRollback(() => removeIfEmpty(store, made));
			onRollback(() => removeAll(store, d.written));
			files()[family] = d.files;
		}
	}, { retire: false });
}
