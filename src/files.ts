// File steps that can be put back, for changes that touch files as well as the settings.
// No Obsidian imports: the vault adapter fits this shape, and the test passes a fake one.
import { RollbackError } from './changes.ts';

export interface FileStore {
	exists(path: string): Promise<boolean>;
	readBinary(path: string): Promise<ArrayBuffer>;
	writeBinary(path: string, data: ArrayBuffer): Promise<void>;
	remove(path: string): Promise<void>;
}

/**
 * Reads every file first, then removes them. If a removal fails, the files it may have removed and that are
 * now missing are written back, and the error is rethrown. Returns the bytes of the removed files; files already missing are skipped.
 */
export async function removeFiles(store: FileStore, paths: string[]): Promise<Map<string, ArrayBuffer>> {
	const saved = new Map<string, ArrayBuffer>();
	for (const path of paths) if (await store.exists(path)) saved.set(path, await store.readBinary(path));
	const removed: string[] = [];
	try {
		for (const path of saved.keys()) {
			// Counted before the call: a removal that fails may still have removed the file.
			removed.push(path);
			await store.remove(path);
		}
	} catch (e) {
		await putBack(e, () => restoreMissing(store, new Map(removed.map((p) => [p, saved.get(p)!]))));
	}
	return saved;
}

/** Writes the files; on a failure, removes the ones this call wrote, then rethrows. */
export async function writeFiles(store: FileStore, files: Map<string, ArrayBuffer>): Promise<void> {
	const written: string[] = [];
	try {
		for (const [path, data] of files) {
			// Counted before the call: a write that fails may have left a partial file.
			written.push(path);
			await store.writeBinary(path, data);
		}
	} catch (e) {
		await putBack(e, () => removeAll(store, written));
	}
}

/** Runs `undo` after `e` failed a step, then throws `e`, or a RollbackError if `undo` failed too. */
export async function putBack(e: unknown, undo: () => Promise<void>): Promise<never> {
	try {
		await undo();
	} catch (err) {
		throw new RollbackError(e, [err]);
	}
	throw e;
}

/** Writes every file it can, each on its own, and throws the first error after trying them all. For putting old bytes back: one failure does not undo the others. */
export async function restoreAll(store: FileStore, files: Map<string, ArrayBuffer>): Promise<void> {
	let first: Error | null = null;
	for (const [path, data] of files) {
		try {
			await store.writeBinary(path, data);
		} catch (e) {
			first ??= e instanceof Error ? e : new Error(`Could not write "${path}".`);
		}
	}
	if (first) throw first;
}

/**
 * Writes back each file that is missing, each on its own, and throws the first error after trying them all.
 * For undoing removals: a file still there is left alone, and a failed write never removes the files restored.
 */
export async function restoreMissing(store: FileStore, files: Map<string, ArrayBuffer>): Promise<void> {
	let first: Error | null = null;
	for (const [path, data] of files) {
		try {
			if (!(await store.exists(path))) await store.writeBinary(path, data);
		} catch (e) {
			first ??= e instanceof Error ? e : new Error(`Could not write "${path}".`);
		}
	}
	if (first) throw first;
}

/** Removes every path it can (missing ones are skipped) and throws the first error after trying them all. */
export async function removeAll(store: FileStore, paths: string[]): Promise<void> {
	let first: Error | null = null;
	for (const path of paths) {
		try {
			if (await store.exists(path)) await store.remove(path);
		} catch (e) {
			first ??= e instanceof Error ? e : new Error(`Could not remove "${path}".`);
		}
	}
	if (first) throw first;
}
