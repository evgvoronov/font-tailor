// Reset all: what it clears and the confirmation text. No Obsidian imports, so the test can run it in plain Node.
import type { SlotValues } from './slots';

/** Slots with a font set. Reset all clears exactly these; languages, sources and toggles stay. */
export function overrideCount(slots: SlotValues): number {
	return Object.values(slots).filter(Boolean).length;
}

export function overridesText(n: number): string {
	return `${n} override${n === 1 ? '' : 's'}`;
}

/** The question in the confirmation dialog; null when there is nothing to reset. */
export function resetQuestion(slots: SlotValues): string | null {
	const n = overrideCount(slots);
	return n === 0 ? null : `Reset ${overridesText(n)}?`;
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
