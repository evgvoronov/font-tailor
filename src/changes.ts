// Runs changes to the plugin data one at a time and decides which Undo still works.
// No Obsidian imports, so the test can run it in plain Node with a save it controls.
import { LatestUndo } from './confirm.ts';

/**
 * Every change to the data goes through `run`: changes apply and save in the order they started, so
 * data.json always gets the newest state last. A change that offers Undo takes its Undo generation when
 * `run` is called, before any await, so a later change retires the older Undo even while saves are pending.
 */
export class Changes<D extends object> {
	private tail: Promise<unknown> = Promise.resolve();
	private undo = new LatestUndo();

	private data: () => D;
	private save: (data: D) => Promise<void>;

	// Plain fields, not parameter properties: Node's type stripping in the tests cannot run those.
	constructor(data: () => D, save: (data: D) => Promise<void>) {
		this.data = data;
		this.save = save;
	}

	/**
	 * Waits for earlier changes, then runs `mutate` and saves; resolves to what `mutate` returned.
	 * `live` stays true until the next change that retires Undo starts. If `mutate` or the save fails, the data goes back to its state before this change
	 * and the error is rethrown; the next change still runs.
	 * `retire: false` is for background updates (rescans, downloads) that must not cancel the user's Undo.
	 */
	run<T>(mutate: (live: () => boolean) => T | Promise<T>, { retire = true } = {}): Promise<T> {
		const live = retire ? this.undo.next() : () => false;
		const p = this.tail.then(async () => {
			const data = this.data();
			const before = structuredClone(data);
			try {
				const out = await mutate(live);
				await this.save(data);
				return out;
			} catch (e) {
				restoreInPlace(data, before);
				throw e;
			}
		});
		this.tail = p.catch(() => undefined);
		return p;
	}

	/** Runs `restore` as a new change if `live` (the generation of the change it undoes) is still the latest; otherwise returns null and changes nothing. */
	undoIfLive(live: () => boolean, restore: () => void | Promise<void>): Promise<void> | null {
		return live() ? this.run(restore) : null;
	}
}

/** Makes `target` equal to `copy` without replacing the object, so code holding a reference sees the rollback. */
export function restoreInPlace<D extends object>(target: D, copy: D): void {
	for (const k of Object.keys(target)) delete (target as Record<string, unknown>)[k];
	Object.assign(target, copy);
}
