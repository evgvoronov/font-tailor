/// <reference types="node" />
// The change queue and Undo generations, and the flows that use it: toggles, Reset all, import,
// deleting and importing font files. Saves and file operations are fakes the test controls. Run: npm test
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { type Backup, importBackup, takeSnapshot } from '../src/backup.ts';
import { Changes, RollbackError } from '../src/changes.ts';
import { clearSlots, slotsToReset, userChanges } from '../src/confirm.ts';
import { type FileStore, removeAll, removeFiles, writeFiles } from '../src/files.ts';
import type { SlotValues } from '../src/slots.ts';

interface Data {
	slot: string;
	lang: string;
}

/** A plugin stand-in: data in memory, a log of what each save wrote, and saves that wait until the test settles them. */
function setup() {
	const data: Data = { slot: 'A', lang: 'en' };
	const written: Data[] = [];
	const pending: { resolve: () => void; reject: (e: Error) => void }[] = [];
	const changes = new Changes(() => data, (d) => new Promise<void>((resolve, reject) => {
		pending.push({
			resolve: () => {
				written.push(structuredClone(d));
				resolve();
			},
			reject,
		});
	}));
	/** Lets queued work run until it waits on a save. */
	const tick = async () => {
		await nextTurn();
	};
	const finish = async () => {
		await tick();
		pending.shift()!.resolve();
		await tick();
	};
	return { data, written, pending, changes, tick, finish };
}

void test('two changes in a row: the second retires the first Undo at once, before any save finishes', async () => {
	const { data, written, changes, finish } = setup();
	let liveA: () => boolean = () => false;
	const a = changes.run((live) => {
		liveA = live;
		data.slot = 'B';
	});
	const b = changes.run(() => {
		data.slot = 'C';
	});
	// B started (synchronously), so A's Undo is already dead, though nothing is saved yet.
	await nextTurn();
	assert.equal(liveA(), false);
	// A is saved, B is still saving: A's Undo stays dead.
	await finish();
	assert.equal(liveA(), false);
	await finish();
	await Promise.all([a, b]);
	assert.equal(liveA(), false);
	assert.deepEqual(written.map((d) => d.slot), ['B', 'C']);
	assert.equal(data.slot, 'C');
});

void test('saves happen in the order the changes started, one at a time', async () => {
	const { data, written, pending, changes, tick, finish } = setup();
	const order: string[] = [];
	const runs = ['B', 'C', 'D'].map((v) => changes.run(() => {
		order.push(v);
		data.slot = v;
	}));
	await tick();
	// Only the first change has run; the others wait for its save.
	assert.deepEqual(order, ['B']);
	assert.equal(pending.length, 1);
	await finish();
	assert.deepEqual(order, ['B', 'C']);
	await finish();
	await finish();
	await Promise.all(runs);
	assert.deepEqual(written.map((d) => d.slot), ['B', 'C', 'D']);
});

void test('Undo after a newer change does nothing, even while that change is still saving', async () => {
	const { data, written, changes, tick, finish } = setup();
	const prev = structuredClone(data);
	const a = changes.run((live) => {
		data.slot = 'B';
		return live;
	});
	await finish();
	const liveA = await a;
	// A newer change starts; its save is still pending when Undo of A is clicked.
	const b = changes.run(() => {
		data.lang = 'ru';
	});
	await tick();
	assert.equal(changes.undoIfLive(liveA, () => Object.assign(data, prev)), null);
	await finish();
	await b;
	assert.deepEqual(data, { slot: 'B', lang: 'ru' });
	assert.deepEqual(written.at(-1), { slot: 'B', lang: 'ru' });
});

void test('Undo of the latest change runs as a change of its own and retires itself', async () => {
	const { data, written, changes, finish } = setup();
	const a = changes.run((live) => {
		const prev = structuredClone(data);
		data.slot = 'B';
		return { prev, live };
	});
	await finish();
	const { prev, live } = await a;
	const undo = changes.undoIfLive(live, () => {
		Object.assign(data, prev);
	});
	assert.ok(undo);
	// A second click on the same Undo does nothing.
	assert.equal(changes.undoIfLive(live, () => {
		data.slot = 'wrong';
	}), null);
	await finish();
	await undo;
	assert.deepEqual(data, { slot: 'A', lang: 'en' });
	assert.deepEqual(written.map((d) => d.slot), ['B', 'A']);
});

void test('background updates do not retire Undo, but still wait their turn', async () => {
	const { data, written, changes, finish } = setup();
	const a = changes.run((live) => {
		data.slot = 'B';
		return live;
	});
	const bg = changes.run(() => {
		data.lang = 'de';
	}, { retire: false });
	await finish();
	const liveA = await a;
	assert.equal(liveA(), true);
	await finish();
	await bg;
	assert.equal(liveA(), true);
	assert.deepEqual(written, [{ slot: 'B', lang: 'en' }, { slot: 'B', lang: 'de' }]);
});

void test('a failed save puts the data back, rethrows, and the next change still runs', async () => {
	const { data, written, pending, changes, tick, finish } = setup();
	const a = changes.run(() => {
		data.slot = 'B';
		delete (data as Partial<Data>).lang;
	});
	const b = changes.run(() => {
		data.lang = 'ru';
	});
	await tick();
	pending.shift()!.reject(new Error('disk full'));
	await assert.rejects(a, /disk full/);
	await finish();
	await b;
	// Nothing of A is left in memory or on disk; B, which started after it, is applied on top of the rollback.
	assert.deepEqual(data, { slot: 'A', lang: 'ru' });
	assert.deepEqual(written, [{ slot: 'A', lang: 'ru' }]);
});

void test('a failing change keeps the same object, so references to the data see the rollback', async () => {
	const { data, changes } = setup();
	const ref = data;
	await assert.rejects(changes.run(() => {
		data.slot = 'B';
		throw new Error('bad');
	}), /bad/);
	assert.equal(ref, data);
	assert.equal(ref.slot, 'A');
});

interface FlowData extends Backup {
	sources?: { vaultFolders: string[]; deviceFolders: string[]; systemFonts: boolean };
	files?: Record<string, string[]>;
	imported?: string[];
}

const lora = { family: 'Lora', category: 'serif', subsets: ['latin'], weights: [400], italics: [] };
const slot = (family: string) => ({ family, weight: 400, italic: false });

/** A queue over `data` whose saves wait until the test lets them go (`hold`), or fail (`failNext`). */
function queue(data: FlowData) {
	const written: FlowData[] = [];
	const held: (() => void)[] = [];
	let hold = false;
	let failNext = false;
	const changes = new Changes(() => data, async (d) => {
		if (failNext) {
			failNext = false;
			throw new Error('disk full');
		}
		if (hold) await new Promise<void>((r) => held.push(r));
		written.push(structuredClone(d));
	});
	return {
		changes,
		written,
		hold: () => (hold = true),
		release: async () => {
			hold = false;
			while (held.length) {
				held.shift()!();
				await nextTurn();
			}
			await nextTurn();
		},
		failNext: () => (failNext = true),
	};
}

/** Files in memory; `failOn` makes the given operation on the given path throw. */
function store(files: Record<string, string>) {
	const disk = new Map(Object.entries(files).map(([k, v]) => [k, new TextEncoder().encode(v).buffer]));
	const fail = new Set<string>();
	const check = (op: string, p: string) => {
		if (fail.has(`${op}:${p}`)) throw new Error(`${op} ${p} failed`);
	};
	const fs: FileStore = {
		exists: async (p) => disk.has(p),
		readBinary: async (p) => disk.get(p)!,
		writeBinary: async (p, b) => {
			check('write', p);
			disk.set(p, b);
		},
		remove: async (p) => {
			check('remove', p);
			if (!disk.delete(p)) throw new Error(`${p} is missing`);
		},
	};
	return { fs, names: () => [...disk.keys()].sort(), failOn: (op: string, p: string) => fail.add(`${op}:${p}`) };
}

void test('toggle: a quick second click wins over the first, even while an earlier save is pending', async () => {
	const data: FlowData = { slots: {}, fonts: {}, matchXHeight: true };
	const q = queue(data);
	q.hold();
	// The settings tab's handler: every click goes to the queue.
	const clicks = userChanges<boolean>((v) => void q.changes.run(() => {
		data.matchXHeight = v;
	}));
	void q.changes.run(() => {
		data.scripts = ['latin'];
	});
	clicks.onChange(false);
	// render() redraws the toggle from data that has not caught up yet: not a click.
	clicks.quietly(() => clicks.onChange(true));
	clicks.onChange(true);
	await q.release();
	assert.equal(data.matchXHeight, true);
	assert.deepEqual(q.written.map((d) => d.matchXHeight), [true, false, true]);
});

void test('Reset all counts a slot change that is still in the queue, and clears exactly the confirmed slots', async () => {
	const data: FlowData = { slots: { text: slot('Lora') }, fonts: { Lora: lora } };
	const q = queue(data);
	q.hold();
	void q.changes.run(() => {
		data.slots.h1 = slot('Lora');
	});
	let keys: string[] | null = null;
	const asked = slotsToReset(() => q.changes.idle(), () => data.slots).then((k) => (keys = k));
	await nextTurn();
	// The question waits for the queued change.
	assert.equal(keys, null);
	await q.release();
	await asked;
	assert.deepEqual(keys, ['text', 'h1']);
	// A slot set while the dialog is open is not part of what the user confirmed.
	await q.changes.run(() => {
		data.slots.mono = slot('Lora');
	});
	await q.changes.run(() => clearSlots(data.slots, keys as (keyof SlotValues)[]));
	assert.deepEqual(Object.keys(data.slots), ['mono']);
});

void test('import checks device fonts again when it runs, against Font sources changed in the meantime', async () => {
	const data: FlowData = { slots: {}, fonts: {}, sources: { vaultFolders: [], deviceFolders: ['/fonts'], systemFonts: true } };
	const q = queue(data);
	const backup: Backup = { slots: { text: slot('Dev') }, fonts: { Dev: { ...lora, family: 'Dev', source: 'folder', files: [{ path: '/fonts/Dev.ttf', weight: 400, italic: false }] } } };
	q.hold();
	// The folder is removed from Font sources, and that change is queued before the import.
	void q.changes.run(() => {
		data.sources = { ...data.sources!, deviceFolders: [] };
	});
	const imported = q.changes.run(() => importBackup(data, backup, data.sources!.deviceFolders, path.posix));
	await q.release();
	await assert.rejects(imported, /not in a folder under Font sources/);
	assert.deepEqual(data.slots, {});
	assert.deepEqual(data.fonts, {});
	// With the folder still there, the same import goes through and returns the snapshot for Undo.
	data.sources!.deviceFolders = ['/fonts'];
	const prev = await q.changes.run(() => importBackup(data, backup, data.sources!.deviceFolders, path.posix));
	assert.deepEqual(prev, takeSnapshot({ slots: {}, fonts: {} }));
	assert.equal(data.slots.text?.family, 'Dev');
});

void test('removeFiles reads all files first and writes back the ones removed when a removal fails', async () => {
	const s = store({ a: '1', b: '2', c: '3' });
	s.failOn('remove', 'b');
	await assert.rejects(removeFiles(s.fs, ['a', 'b', 'c']), /remove b failed/);
	assert.deepEqual(s.names(), ['a', 'b', 'c']);
	// Missing files are skipped.
	const t = store({ a: '1' });
	assert.deepEqual([...(await removeFiles(t.fs, ['a', 'gone'])).keys()], ['a']);
	assert.deepEqual(t.names(), []);
});

void test('deleting a font: if the settings cannot be saved, its files come back', async () => {
	const s = store({ 'f/a.woff2': 'a', 'f/b.woff2': 'b', other: 'x' });
	const data: FlowData = { slots: {}, fonts: {}, files: { Lora: ['f/a.woff2', 'f/b.woff2'] } };
	const q = queue(data);
	q.failNext();
	await assert.rejects(q.changes.run(async (_, onRollback) => {
		const saved = await removeFiles(s.fs, data.files!.Lora!);
		onRollback(() => writeFiles(s.fs, saved));
		delete data.files!.Lora;
	}), /disk full/);
	assert.deepEqual(s.names(), ['f/a.woff2', 'f/b.woff2', 'other']);
	assert.deepEqual(data.files, { Lora: ['f/a.woff2', 'f/b.woff2'] });
});

void test('Undo of a deleted font: if it cannot be saved, the files written back go again', async () => {
	const s = store({});
	const saved = new Map([['f/a.woff2', new ArrayBuffer(1)], ['f/b.woff2', new ArrayBuffer(1)]]);
	const data: FlowData = { slots: {}, fonts: {}, files: {} };
	const q = queue(data);
	q.failNext();
	await assert.rejects(q.changes.run(async (_, onRollback) => {
		await writeFiles(s.fs, saved);
		onRollback(() => removeAll(s.fs, [...saved.keys()]));
		data.files!.Lora = [...saved.keys()];
	}), /disk full/);
	assert.deepEqual(s.names(), []);
	assert.deepEqual(data.files, {});
	// A write that fails halfway removes what it wrote.
	s.failOn('write', 'f/b.woff2');
	await assert.rejects(writeFiles(s.fs, saved), /write f\/b.woff2 failed/);
	assert.deepEqual(s.names(), []);
});

void test('importing font files: if the settings cannot be saved, only the files this import wrote are removed', async () => {
	const s = store({ 'fonts/old.ttf': 'o', 'fonts/a.ttf': 'a', 'fonts/b.ttf': 'b' });
	const data: FlowData = { slots: {}, fonts: {}, imported: ['fonts/old.ttf'], sources: { vaultFolders: [], deviceFolders: [], systemFonts: true } };
	const q = queue(data);
	const added = ['fonts/a.ttf', 'fonts/b.ttf'];
	const importChange = () => q.changes.run((_, onRollback) => {
		onRollback(() => removeAll(s.fs, added));
		data.imported = [...data.imported!, ...added];
		data.sources = { ...data.sources!, vaultFolders: ['fonts'] };
	});
	q.failNext();
	await assert.rejects(importChange(), (e) => !(e instanceof RollbackError) && /disk full/.test(String(e)));
	assert.deepEqual(s.names(), ['fonts/old.ttf']);
	// The list and the folder are one change: neither is kept.
	assert.deepEqual(data.imported, ['fonts/old.ttf']);
	assert.deepEqual(data.sources?.vaultFolders, []);
});

void test('when putting files back fails too, the error says so instead of claiming nothing changed', async () => {
	const s = store({ 'fonts/a.ttf': 'a', 'fonts/b.ttf': 'b' });
	s.failOn('remove', 'fonts/a.ttf');
	const data: FlowData = { slots: {}, fonts: {} };
	const q = queue(data);
	q.failNext();
	const err = await q.changes.run((_, onRollback) => {
		onRollback(() => removeAll(s.fs, ['fonts/a.ttf', 'fonts/b.ttf']));
	}).catch((e: unknown) => e);
	assert.ok(err instanceof RollbackError);
	assert.match(String((err.first as Error).message), /disk full/);
	assert.match(String((err.cleanup[0] as Error).message), /remove fonts\/a.ttf failed/);
	// It still removed what it could.
	assert.deepEqual(s.names(), ['fonts/a.ttf']);
	// The same inside a file step: a removal fails and writing back fails too.
	const t = store({ a: '1', b: '2' });
	t.failOn('remove', 'b');
	t.failOn('write', 'a');
	const e2 = await removeFiles(t.fs, ['a', 'b']).catch((e: unknown) => e);
	assert.ok(e2 instanceof RollbackError);
});
