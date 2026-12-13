// Reset all: what it clears and the confirmation text; toggle and Undo helpers. No Obsidian imports, so the test can run it in plain Node.
import type { SlotId, SlotValues } from './slots';

/** Slots with a font set. Reset all clears exactly these; languages, sources and toggles stay. */
export function overrideCount(slots: SlotValues): number {
	return Object.values(slots).filter(Boolean).length;
}

export function overridesText(n: number): string {
	return `${n} override${n === 1 ? '' : 's'}`;
}

/**
 * The slots Reset all will clear, read after every change already queued has applied, so the question
 * counts a slot the user set a moment ago. `idle` is the change queue's.
 */
export async function slotsToReset(idle: () => Promise<void>, slots: () => SlotValues): Promise<SlotId[]> {
	await idle();
	const now = slots();
	return (Object.keys(now) as SlotId[]).filter((k) => now[k]);
}

/** Clears exactly the slots the user confirmed; a slot set after the question stays. */
export function clearSlots(slots: SlotValues, keys: SlotId[]): void {
	for (const k of keys) delete slots[k];
}

/**
 * A toggle reports render()'s setValue the same way as a click. Pass clicks through `onChange` and wrap
 * setValue in `quietly`: every click reaches `onUser`, also a quick second click that undoes the first
 * while the first is still waiting in the change queue.
 */
export function userChanges<V>(onUser: (v: V) => void): { onChange: (v: V) => void; quietly: (set: () => void) => void } {
	let quiet = false;
	return {
		onChange: (v) => {
			if (!quiet) onUser(v);
		},
		quietly: (set) => {
			quiet = true;
			try {
				set();
			} finally {
				quiet = false;
			}
		},
	};
}

/** Lets one run of a flow (an import) go at a time. */
export class OneAtATime {
	private busy = false;
	/** A release function, or null while a run is going. Releasing twice is harmless. */
	start(): (() => void) | null {
		if (this.busy) return null;
		this.busy = true;
		let done = false;
		return () => {
			if (done) return;
			done = true;
			this.busy = false;
		};
	}
}

/** Only the newest Undo works: an older notice still on screen must not undo over a later change. */
export class LatestUndo {
	private n = 0;
	/** Returns a check that stays true until the next call. */
	next(): () => boolean {
		const mine = ++this.n;
		return () => mine === this.n;
	}
}
