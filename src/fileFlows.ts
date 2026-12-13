// Changes that touch font files as well as the settings: importing font files, deleting a downloaded
// family and its Undo, saving finished downloads. The plugin calls these with the vault adapter; the test
// calls the same functions with a fake one. A failed save puts files and folders back as they were.
// No Obsidian imports.
import { type Changes, type OnRollback, RollbackError } from './changes.ts';
import { type FileStore, putBack, removeAll, removeFiles, restoreAll, restoreMissing, writeFiles } from './files.ts';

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
async function folderInChange(store: FolderStore, folder: string, onRollback: OnRollback): Promise<boolean> {
	const made = await makeFolder(store, folder);
	if (made) onRollback(() => removeIfEmpty(store, folder));
	return made;
}

/**
 * Download revision per family. Deleting a family moves it on, so a download that started before the
 * deletion is not recorded when it finishes.
 */
export type Revisions = Map<string, number>;
export const revision = (revs: Revisions, family: string): number => revs.get(family) ?? 0;

/**
 * Copies font files into `folder` and records them with `record` (the list of imported files, the folder in
 * Font sources), all in one change. A file `check` refuses, or one whose name is taken, is skipped. The folder
 * is created before the first write, and `record` runs only if a file was copied. If the change cannot be
 * saved, the files it wrote and the folder, if it created it, are removed.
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
		const added: string[] = [];
		const skipped: { name: string; reason: string }[] = [];
		// Every path a write started on, partial files included.
		const written: string[] = [];
		let made: boolean | null = null;
		for (const f of files) {
			try {
				if (!f.name || /[\\/]/.test(f.name)) throw new Error('not a file name');
				const buf = await f.bytes();
				await check(f.name, buf);
				const target = `${folder}/${f.name}`;
				if (await store.exists(target)) throw new Error('a file with this name is already there');
				if (made === null) {
					made = await folderInChange(store, folder, onRollback);
					// Registered after the folder, so it runs first and the folder can be empty again.
					onRollback(() => removeAll(store, written));
				}
				written.push(target);
				try {
					await store.writeBinary(target, buf);
				} catch (e) {
					// A RollbackError if the partial file cannot be removed: that fails the whole import below.
					await putBack(e, () => removeAll(store, [target]));
				}
				added.push(target);
			} catch (e) {
				if (e instanceof RollbackError) throw e;
				skipped.push({ name: f.name, reason: e instanceof Error ? e.message : String(e) });
			}
		}
		if (added.length) record(added);
		else if (made) await removeIfEmpty(store, folder);
		return { added, skipped };
	});
}

/**
 * Deletes a downloaded family's files and its entry, in one change: if it cannot be saved, the files are
 * written back. Returns the Undo generation and the restore step for the Undo, or null when there was
 * nothing to delete. Once saved, the family's folder is removed if empty; if that fails, the error (naming the
 * folder) is in `left` for the caller to report, and the deletion stands. The restore writes the files back (creating the folder if needed) and registers removing
 * them, and the folder it created, if the Undo cannot be saved.
 */
export async function deleteFamily<D extends object, F extends { faces: { file: string }[] }>(
	changes: Changes<D>,
	store: FolderStore,
	files: () => Record<string, F>,
	family: string,
	canDelete: () => boolean,
	revs: Revisions,
): Promise<{ live: () => boolean; restore: (onRollback: OnRollback) => Promise<void>; left: Error[] } | null> {
	const done = await changes.run(async (live, onRollback) => {
		const entry = files()[family];
		if (!entry || !canDelete()) return null;
		const saved = await removeFiles(store, [...new Set(entry.faces.map((f) => f.file))]);
		onRollback(() => restoreMissing(store, saved));
		delete files()[family];
		revs.set(family, revision(revs, family) + 1);
		return { entry, saved, live };
	});
	if (!done) return null;
	const { entry, saved, live } = done;
	const folder = entry.faces[0]?.file.split('/').slice(0, -1).join('/') ?? '';
	const left: Error[] = [];
	try {
		if (folder) await removeIfEmpty(store, folder);
	} catch (e) {
		left.push(named(folder, e));
	}
	return {
		live,
		left,
		restore: async (onRollback) => {
			if (folder) await folderInChange(store, folder, onRollback);
			await writeFiles(store, saved);
			onRollback(() => removeAll(store, [...saved.keys()]));
			files()[family] = entry;
		},
	};
}

/** An error that names the path it is about, for the cleanup notice. */
function named(path: string, e: unknown): Error {
	return new Error(`"${path}": ${e instanceof Error ? e.message : String(e)}`);
}

/**
 * Fetches the files a download needs; writes nothing. A file is skipped only if `recorded` says the settings
 * record it and it is on disk; any other file there (left by a failed download) is fetched again.
 */
export async function fetchFiles(store: FileStore, files: { file: string; get: () => Promise<ArrayBuffer> }[], recorded: (file: string) => boolean): Promise<Map<string, ArrayBuffer>> {
	const fetched = new Map<string, ArrayBuffer>();
	for (const f of files) {
		if (recorded(f.file) && (await store.exists(f.file))) continue;
		fetched.set(f.file, await f.get());
	}
	return fetched;
}

/** A fetched download: its entry, its folder, the bytes of the files to write, and the family's revision taken before it started. */
export interface Download<F> {
	files: F;
	folder: string;
	fetched: Map<string, ArrayBuffer>;
	rev: number;
}

/**
 * Writes and records fetched downloads in one background change, so a deletion or its Undo cannot run between
 * the writes and the record. A download whose family was deleted after it started (its revision moved on) writes
 * nothing and is not recorded; the next sync starts over. Otherwise its files are written, except a file the
 * settings record that is on disk at that moment; a file they do not record is overwritten. If a write or the
 * save fails, files it created and the folders it created are removed, and files it overwrote get their old bytes back.
 */
export function saveDownloads<D extends object, F>(changes: Changes<D>, store: FolderStore, files: () => Record<string, F>, got: Map<string, Download<F>>, revs: Revisions, recorded: (file: string) => boolean): Promise<void> {
	return changes.run(async (_, onRollback) => {
		for (const [family, d] of got) {
			if (d.rev !== revision(revs, family)) continue;
			await folderInChange(store, d.folder, onRollback);
			// Registered after the folder, so they run first. `created` holds every new path a write started on, partial files included.
			const created: string[] = [];
			const old = new Map<string, ArrayBuffer>();
			onRollback(() => restoreAll(store, old));
			onRollback(() => removeAll(store, created));
			for (const [path, buf] of d.fetched) {
				const exists = await store.exists(path);
				if (exists && recorded(path)) continue;
				if (exists) old.set(path, await store.readBinary(path));
				else created.push(path);
				await store.writeBinary(path, buf);
			}
			files()[family] = d.files;
		}
	}, { retire: false });
}
