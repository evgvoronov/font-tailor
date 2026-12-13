/// <reference types="node" />
// The change queue and Undo generations, and the flows that use it: toggles, Reset all, import,
// deleting and importing font files. Saves and file operations are fakes the test controls. Run: npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import path from 'node:path';
import { type Backup, exportText, importBackup, importFailure, parseBackup, runImport, takeSnapshot } from '../src/backup.ts';
import { Changes, RollbackError, after } from '../src/changes.ts';
import { clearSlots, slotsToReset, userChanges } from '../src/confirm.ts';
import { type FolderStore, type Revisions, deleteFamily, fetchFiles, importFontFiles, revision, saveDownloads } from '../src/fileFlows.ts';
import { removeFiles, writeFiles } from '../src/files.ts';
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
	// The failed save may have written A anyway, so the old state is saved again before A fails.
	await finish();
	await assert.rejects(a, (e) => !(e instanceof RollbackError) && /disk full/.test(String(e)));
	await finish();
	await b;
	// Nothing of A is left in memory or on disk; B, which started after it, is applied on top of the rollback.
	assert.deepEqual(data, { slot: 'A', lang: 'ru' });
	assert.deepEqual(written, [{ slot: 'A', lang: 'en' }, { slot: 'A', lang: 'ru' }]);
});

void test('a save that wrote the new state and then failed is undone on disk; if that fails too, the error says so', async () => {
	const data: Data = { slot: 'A', lang: 'en' };
	const disk: Data[] = [];
	let fails = 1;
	const changes = new Changes(() => data, async (d) => {
		disk.push(structuredClone(d));
		if (fails-- > 0) throw new Error('write failed late');
	});
	await assert.rejects(changes.run(() => {
		data.slot = 'B';
	}), /write failed late/);
	assert.deepEqual(disk, [{ slot: 'B', lang: 'en' }, { slot: 'A', lang: 'en' }]);
	// The second write fails as well: memory is back, the file may not be, and a RollbackError reports it.
	fails = 2;
	const err = await changes.run(() => {
		data.slot = 'C';
	}).catch((e: unknown) => e);
	assert.ok(err instanceof RollbackError);
	assert.match(String((err.cleanup[0] as Error).message), /write failed late/);
	assert.equal(data.slot, 'A');
	// A change whose own code fails never saved, so nothing is written back.
	disk.length = 0;
	await assert.rejects(changes.run(() => {
		throw new Error('bad');
	}), /bad/);
	assert.deepEqual(disk, []);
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
	files?: Record<string, { faces: { file: string }[] }>;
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
	let lateFails = 0;
	const changes = new Changes(() => data, async (d) => {
		if (lateFails > 0) {
			lateFails--;
			written.push(structuredClone(d));
			throw new Error('write failed late');
		}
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
		/** The next `n` saves write and then fail. */
		failLate: (n: number) => (lateFails = n),
	};
}

/**
 * Files and folders in memory. `failOn` makes the given operation on the given path throw; with `late`, it
 * throws after its effect (a write leaves a partial file, a removal has removed the file).
 */
function store(files: Record<string, string>, folders: string[] = []) {
	const disk = new Map(Object.entries(files).map(([k, v]) => [k, new TextEncoder().encode(v).buffer]));
	const dirs = new Set(folders);
	const fail = new Set<string>();
	const check = (op: string, p: string) => {
		if (fail.has(`${op}:${p}`)) throw new Error(`${op} ${p} failed`);
	};
	const once = new Set<string>();
	const skip = new Map<string, number>();
	const late = (op: string, p: string) => {
		const key = `late:${op}:${p}`;
		if (!fail.has(key)) return;
		const left = skip.get(key) ?? 0;
		if (left > 0) return void skip.set(key, left - 1);
		if (once.delete(key)) fail.delete(key);
		throw new Error(`${op} ${p} failed late`);
	};
	const inside = (dir: string, p: string) => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/');
	const fs: FolderStore = {
		exists: async (p) => disk.has(p) || dirs.has(p),
		readBinary: async (p) => disk.get(p)!,
		writeBinary: async (p, b) => {
			check('write', p);
			disk.set(p, fail.has(`late:write:${p}`) && !skip.get(`late:write:${p}`) ? b.slice(0, 0) : b);
			late('write', p);
		},
		remove: async (p) => {
			check('remove', p);
			if (!disk.delete(p)) throw new Error(`${p} is missing`);
			late('remove', p);
		},
		mkdir: async (p) => {
			dirs.add(p);
		},
		list: async (p) => ({ files: [...disk.keys()].filter((f) => inside(p, f)), folders: [...dirs].filter((f) => inside(p, f)) }),
		rmdir: async (p) => {
			check('rmdir', p);
			dirs.delete(p);
			for (const f of [...disk.keys()]) if (f.startsWith(`${p}/`)) disk.delete(f);
		},
	};
	return {
		fs,
		names: () => [...disk.keys()].sort(),
		dirs: () => [...dirs].sort(),
		text: (p: string) => new TextDecoder().decode(disk.get(p)),
		failOn: (op: string, p: string, isLate = false) => fail.add(`${isLate ? 'late:' : ''}${op}:${p}`),
		heal: () => fail.clear(),
		/** Like `failOn(op, p, true)`, after the first `n` calls succeed. */
		failLateAfter: (op: string, p: string, n: number) => {
			fail.add(`late:${op}:${p}`);
			skip.set(`late:${op}:${p}`, n);
		},
		/** Like `failOn(op, p, true)`, for one call only. */
		failLateOnce: (op: string, p: string) => {
			fail.add(`late:${op}:${p}`);
			once.add(`late:${op}:${p}`);
		},
	};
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

void test('import checks font files again when it runs, against Font sources changed in the meantime', async () => {
	const data: FlowData = { slots: {}, fonts: {}, sources: { vaultFolders: ['fonts'], deviceFolders: ['/fonts'], systemFonts: true } };
	const q = queue(data);
	const p = { ...path.posix, realpath: (x: string) => x, vaultRoot: null };
	const dev: Backup = { slots: { text: slot('Dev') }, fonts: { Dev: { ...lora, family: 'Dev', source: 'folder', files: [{ path: '/fonts/Dev.ttf', weight: 400, italic: false }] } } };
	const vault: Backup = { slots: { text: slot('Mine') }, fonts: { Mine: { ...lora, family: 'Mine', source: 'vault', files: [{ path: 'fonts/Mine.ttf', weight: 400, italic: false }] } } };
	q.hold();
	// Both folders are removed from Font sources, and that change is queued before the imports.
	void q.changes.run(() => {
		data.sources = { ...data.sources!, vaultFolders: [], deviceFolders: [] };
	});
	const imports = [dev, vault].map((b) => q.changes.run(() => importBackup(data, b, data.sources!, p)));
	await q.release();
	for (const i of imports) await assert.rejects(i, /not in a folder under Font sources/);
	assert.deepEqual(data.slots, {});
	assert.deepEqual(data.fonts, {});
	// With the folders still there, the same imports go through and return the snapshot for Undo.
	data.sources = { vaultFolders: ['fonts'], deviceFolders: ['/fonts'], systemFonts: true };
	const prev = await q.changes.run(() => importBackup(data, dev, data.sources!, p));
	assert.deepEqual(prev, takeSnapshot({ slots: {}, fonts: {} }));
	await q.changes.run(() => importBackup(data, vault, data.sources!, p));
	assert.equal(data.slots.text?.family, 'Mine');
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
	// A removal fails and writing back fails too: the error says so.
	const u = store({ a: '1', b: '2' });
	u.failOn('remove', 'b');
	u.failOn('write', 'a');
	assert.ok((await removeFiles(u.fs, ['a', 'b']).catch((e: unknown) => e)) instanceof RollbackError);
	// The removal of b fails before removing it, and b cannot be written: b is left alone and a still comes back.
	const v = store({ a: '1', b: '2' });
	v.failOn('remove', 'b');
	v.failOn('write', 'b');
	// Nothing failed to come back, so the removal's own error comes back, not a RollbackError.
	const err = await removeFiles(v.fs, ['a', 'b']).catch((e: unknown) => e);
	assert.ok(err instanceof Error && !(err instanceof RollbackError) && /remove b failed/.test(err.message));
	assert.deepEqual([v.text('a'), v.text('b')], ['1', '2']);
});

void test('deleting a font that cannot be saved: a file that cannot be written back does not take the others with it', async () => {
	const s = store({ 'f/a.woff2': 'a', 'f/b.woff2': 'b' }, ['f']);
	const data: FlowData = { slots: {}, fonts: {}, files: { Lora: family('f/a.woff2', 'f/b.woff2') } };
	const q = queue(data);
	q.failNext();
	// The first file fails: the ones after it are still written back.
	s.failOn('write', 'f/a.woff2');
	assert.ok((await deleteFamily(q.changes, s.fs, () => data.files!, 'Lora', () => true, new Map()).catch((e: unknown) => e)) instanceof RollbackError);
	assert.deepEqual(s.names(), ['f/b.woff2']);
	assert.equal(s.text('f/b.woff2'), 'b');
});

void test('a file step that fails after its effect is still put back', async () => {
	// A removal that removed the file and then failed: the file is written back with its bytes.
	const s = store({ a: '1', b: '2' });
	s.failOn('remove', 'b', true);
	await assert.rejects(removeFiles(s.fs, ['a', 'b']), /remove b failed late/);
	assert.deepEqual([s.text('a'), s.text('b')], ['1', '2']);
	// A write that left a partial file and then failed: the partial file goes too.
	const t = store({});
	t.failOn('write', 'b', true);
	await assert.rejects(writeFiles(t.fs, new Map([['a', new ArrayBuffer(1)], ['b', new ArrayBuffer(1)]])), /write b failed late/);
	assert.deepEqual(t.names(), []);
	// A write that failed before creating anything: no cleanup error, the write's own error comes back.
	const w = store({});
	w.failOn('write', 'b');
	const early = await writeFiles(w.fs, new Map([['a', new ArrayBuffer(1)], ['b', new ArrayBuffer(1)]])).catch((e: unknown) => e);
	assert.ok(!(early instanceof RollbackError));
	assert.match(String(early), /write b failed/);
	assert.deepEqual(w.names(), []);
	// The same in an import (the file is skipped, nothing partial stays) and when saving a download.
	const data: FlowData = { slots: {}, fonts: {}, imported: [] };
	const q = queue(data);
	const bytes = async () => new ArrayBuffer(1);
	t.failOn('write', 'imp/b.ttf', true);
	const res = await importFontFiles(q.changes, t.fs, 'imp', [{ name: 'a.ttf', bytes }, { name: 'b.ttf', bytes }], async () => {}, (added) => {
		data.imported = added;
	});
	assert.deepEqual(res.skipped.map((x) => x.name), ['b.ttf']);
	assert.deepEqual(t.names(), ['imp/a.ttf']);
	assert.deepEqual(data.imported, ['imp/a.ttf']);
	t.failOn('write', 'dl/b.woff2', true);
	const fetched = new Map([['dl/a.woff2', new ArrayBuffer(1)], ['dl/b.woff2', new ArrayBuffer(1)]]);
	const dl = { files: { faces: [] }, folder: 'dl', fetched, rev: 0 };
	await assert.rejects(saveDownloads(q.changes, t.fs, () => ({}), new Map([['X', dl]]), new Map(), () => false), /failed late/);
	assert.deepEqual(t.names(), ['imp/a.ttf']);
	assert.deepEqual(t.dirs(), ['imp']);
});

const family = (...files: string[]) => ({ faces: files.map((file) => ({ file })) });
/** The download's trust rule in main.ts: a file counts as downloaded only if the settings record it. */
const recorded = (data: FlowData) => (file: string) => Object.values(data.files ?? {}).some((f) => f.faces.some((x) => x.file === file));

void test('deleting a font: if the settings cannot be saved, its files come back; once saved, its empty folder goes', async () => {
	const s = store({ 'f/Lora/a.woff2': 'a', 'f/Lora/b.woff2': 'b', other: 'x' }, ['f', 'f/Lora']);
	const data: FlowData = { slots: {}, fonts: {}, files: { Lora: family('f/Lora/a.woff2', 'f/Lora/b.woff2') } };
	const q = queue(data);
	const revs: Revisions = new Map();
	const del = () => deleteFamily(q.changes, s.fs, () => data.files!, 'Lora', () => true, revs);
	q.failNext();
	await assert.rejects(del(), /disk full/);
	assert.deepEqual(s.names(), ['f/Lora/a.woff2', 'f/Lora/b.woff2', 'other']);
	assert.deepEqual(data.files, { Lora: family('f/Lora/a.woff2', 'f/Lora/b.woff2') });
	// A font still in use is not deleted.
	assert.equal(await deleteFamily(q.changes, s.fs, () => data.files!, 'Lora', () => false, revs), null);
	assert.ok(data.files?.Lora);
	const done = await del();
	assert.ok(done);
	assert.deepEqual(done.left, []);
	assert.deepEqual(s.names(), ['other']);
	assert.deepEqual(s.dirs(), ['f']);
	assert.deepEqual(data.files, {});
	// Undo that cannot be saved: the files it wrote back and the folder it made go again.
	q.failNext();
	await assert.rejects(q.changes.undoIfLive(done.live, done.restore)!, /disk full/);
	assert.deepEqual(s.names(), ['other']);
	assert.deepEqual(s.dirs(), ['f']);
	assert.deepEqual(data.files, {});
	// The failed Undo was a change of its own, so this Undo is spent.
	assert.equal(q.changes.undoIfLive(done.live, done.restore), null);
	// Delete again from the start; an Undo that is saved puts files, folder and entry back.
	await s.fs.mkdir('f/Lora');
	for (const f of ['f/Lora/a.woff2', 'f/Lora/b.woff2']) await s.fs.writeBinary(f, new ArrayBuffer(1));
	await q.changes.run(() => {
		data.files!.Lora = family('f/Lora/a.woff2', 'f/Lora/b.woff2');
	});
	const twice = await del();
	assert.ok(twice);
	assert.deepEqual(s.dirs(), ['f']);
	await q.changes.undoIfLive(twice.live, twice.restore);
	assert.deepEqual(s.names(), ['f/Lora/a.woff2', 'f/Lora/b.woff2', 'other']);
	assert.deepEqual(s.dirs(), ['f', 'f/Lora']);
	assert.deepEqual(data.files, { Lora: family('f/Lora/a.woff2', 'f/Lora/b.woff2') });
});

void test('a folder this change made is left alone on rollback if something else is in it, and a failed removal is reported', async () => {
	const s = store({}, ['f']);
	const data: FlowData = { slots: {}, fonts: {}, files: {} };
	const q = queue(data);
	const bytes = async () => new ArrayBuffer(1);
	const check = async () => {};
	q.failNext();
	// Another file lands in the new folder while the import runs.
	await assert.rejects(importFontFiles(q.changes, s.fs, 'f/new', [{ name: 'a.ttf', bytes }], async () => {
		await s.fs.writeBinary('f/new/theirs.ttf', new ArrayBuffer(1));
	}, () => {}), /disk full/);
	assert.deepEqual(s.names(), ['f/new/theirs.ttf']);
	assert.deepEqual(s.dirs(), ['f', 'f/new']);
	// The folder cannot be removed: a RollbackError, so the notice does not claim nothing changed.
	const t = store({});
	t.failOn('rmdir', 'imp');
	q.failNext();
	const err = await importFontFiles(q.changes, t.fs, 'imp', [{ name: 'a.ttf', bytes }], check, () => {}).catch((e: unknown) => e);
	assert.ok(err instanceof RollbackError);
	assert.match(String((err.first as Error).message), /disk full/);
	assert.match(String((err.cleanup[0] as Error).message), /rmdir imp failed/);
	assert.deepEqual(t.names(), []);
});

void test('importing font files: one change; if it cannot be saved, only what this import wrote is removed', async () => {
	const s = store({ 'fonts/old.ttf': 'o' }, ['fonts']);
	const data: FlowData = { slots: {}, fonts: {}, imported: ['fonts/old.ttf'], sources: { vaultFolders: [], deviceFolders: [], systemFonts: true } };
	const q = queue(data);
	const bytes = async () => new ArrayBuffer(1);
	const files = [{ name: 'a.ttf', bytes }, { name: 'old.ttf', bytes }, { name: 'bad.txt', bytes }, { name: '../x.ttf', bytes }, { name: 'b.ttf', bytes }];
	const check = async (name: string) => {
		if (!name.endsWith('.ttf')) throw new Error('not a font');
	};
	const record = (added: string[]) => {
		data.imported = [...data.imported!, ...added];
		data.sources = { ...data.sources!, vaultFolders: ['fonts'] };
	};
	const run = (folder: string) => importFontFiles(q.changes, s.fs, folder, files, check, record);
	q.failNext();
	await assert.rejects(run('fonts'), (e) => !(e instanceof RollbackError) && /disk full/.test(String(e)));
	assert.deepEqual(s.names(), ['fonts/old.ttf']);
	assert.deepEqual(s.dirs(), ['fonts']);
	// The list and the folder are one change: neither is kept.
	assert.deepEqual(data.imported, ['fonts/old.ttf']);
	assert.deepEqual(data.sources?.vaultFolders, []);
	// A folder this import created goes too.
	q.failNext();
	await assert.rejects(run('new'), /disk full/);
	assert.deepEqual(s.dirs(), ['fonts']);
	// An empty folder that was there before stays.
	await s.fs.mkdir('empty');
	q.failNext();
	await assert.rejects(run('empty'), /disk full/);
	assert.deepEqual(s.dirs(), ['empty', 'fonts']);
	const res = await run('fonts');
	assert.deepEqual(res.added, ['fonts/a.ttf', 'fonts/b.ttf']);
	assert.deepEqual(res.skipped.map((x) => x.name), ['old.ttf', 'bad.txt', '../x.ttf']);
	assert.deepEqual(data.imported, ['fonts/old.ttf', 'fonts/a.ttf', 'fonts/b.ttf']);
	assert.deepEqual(q.written.at(-1)?.imported, data.imported);
});

/** A fetched download of `files` (all fetched) into `folder`, with the revision it started at. */
const fetchedDownload = (folder: string, files: string[], rev = 0) => ({ files: family(...files), folder, fetched: new Map(files.map((f) => [f, new TextEncoder().encode(f).buffer])), rev });

void test('downloads: fetching writes nothing; a failed save after the writes removes the new files and folder', async () => {
	const s = store({ 'f/Kept/k.woff2': 'k' }, ['f', 'f/Kept']);
	const data: FlowData = { slots: {}, fonts: {}, files: { Kept: family('f/Kept/k.woff2') } };
	const q = queue(data);
	const get = async () => new ArrayBuffer(1);
	const broken = async (): Promise<ArrayBuffer> => {
		throw new Error('offline');
	};
	await assert.rejects(fetchFiles(s.fs, [{ file: 'f/Lora/a.woff2', get }, { file: 'f/Lora/b.woff2', get: broken }], recorded(data)), /offline/);
	// A recorded file that is on disk is not fetched again.
	const fetched = await fetchFiles(s.fs, [{ file: 'f/Kept/k.woff2', get: broken }, { file: 'f/Kept/n.woff2', get }], recorded(data));
	assert.deepEqual([...fetched.keys()], ['f/Kept/n.woff2']);
	assert.deepEqual(s.names(), ['f/Kept/k.woff2']);
	const revs: Revisions = new Map();
	const got = new Map([['Lora', fetchedDownload('f/Lora', ['f/Lora/a.woff2'])], ['Kept', { files: family('f/Kept/k.woff2', 'f/Kept/n.woff2'), folder: 'f/Kept', fetched, rev: 0 }]]);
	q.failNext();
	await assert.rejects(saveDownloads(q.changes, s.fs, () => data.files!, got, revs, recorded(data)), /disk full/);
	assert.deepEqual(s.names(), ['f/Kept/k.woff2']);
	assert.deepEqual(s.dirs(), ['f', 'f/Kept']);
	assert.deepEqual(data.files, { Kept: family('f/Kept/k.woff2') });
	// Saved: files written, entries recorded, the recorded file kept as it is.
	await saveDownloads(q.changes, s.fs, () => data.files!, got, revs, recorded(data));
	assert.deepEqual(data.files, { Kept: family('f/Kept/k.woff2', 'f/Kept/n.woff2'), Lora: family('f/Lora/a.woff2') });
	assert.deepEqual(s.names(), ['f/Kept/k.woff2', 'f/Kept/n.woff2', 'f/Lora/a.woff2']);
	assert.equal(s.text('f/Kept/k.woff2'), 'k');
});

void test('a download that started before Reset and Delete writes nothing when it finishes', async () => {
	const s = store({ 'f/Lora/a.woff2': 'a' }, ['f', 'f/Lora']);
	const data: FlowData = { slots: { text: slot('Lora') }, fonts: { Lora: lora }, files: { Lora: family('f/Lora/a.woff2') } };
	const q = queue(data);
	const revs: Revisions = new Map();
	// A sync adds a style to Lora; its fetch is held.
	let finish = () => {};
	const held = new Promise<void>((r) => (finish = r));
	const rev = revision(revs, 'Lora');
	const fetching = fetchFiles(s.fs, [{ file: 'f/Lora/a.woff2', get: bytesOf('new a') }, {
		file: 'f/Lora/b.woff2',
		get: async () => {
			await held;
			return new TextEncoder().encode('b').buffer;
		},
	}], recorded(data));
	// Meanwhile: Reset all, then Delete the font no slot uses now.
	await q.changes.run(() => {
		data.slots = {};
	});
	assert.ok(await deleteFamily(q.changes, s.fs, () => data.files!, 'Lora', () => !Object.keys(data.slots).length, revs));
	finish();
	const fetched = await fetching;
	await saveDownloads(q.changes, s.fs, () => data.files!, new Map([['Lora', { files: family('f/Lora/a.woff2', 'f/Lora/b.woff2'), folder: 'f/Lora', fetched, rev }]]), revs, recorded(data));
	// The deletion stands: no entry pointing at deleted files, and nothing was written.
	assert.deepEqual(data.files, {});
	assert.deepEqual(q.written.at(-1)?.files, {});
	assert.deepEqual(s.names(), []);
	// A download that starts after the deletion is recorded.
	const next = fetchedDownload('f/Lora', ['f/Lora/a.woff2'], revision(revs, 'Lora'));
	await saveDownloads(q.changes, s.fs, () => data.files!, new Map([['Lora', next]]), revs, recorded(data));
	assert.deepEqual(data.files, { Lora: family('f/Lora/a.woff2') });
});

void test('a download that started before Delete and its Undo neither overwrites nor removes the restored files', async () => {
	const s = store({ 'f/Lora/a.woff2': 'a' }, ['f', 'f/Lora']);
	const data: FlowData = { slots: {}, fonts: {}, files: { Lora: family('f/Lora/a.woff2') } };
	const q = queue(data);
	const revs: Revisions = new Map();
	// The old download fetches a.woff2 too (as if it was not recorded yet) and b.woff2; it is held.
	let finish = () => {};
	const held = new Promise<void>((r) => (finish = r));
	const rev = revision(revs, 'Lora');
	const fetching = fetchFiles(s.fs, [{ file: 'f/Lora/a.woff2', get: bytesOf('old a') }, {
		file: 'f/Lora/b.woff2',
		get: async () => {
			await held;
			return new TextEncoder().encode('old b').buffer;
		},
	}], () => false);
	const done = await deleteFamily(q.changes, s.fs, () => data.files!, 'Lora', () => true, revs);
	assert.ok(done);
	await q.changes.undoIfLive(done.live, done.restore);
	assert.deepEqual(data.files, { Lora: family('f/Lora/a.woff2') });
	finish();
	const fetched = await fetching;
	await saveDownloads(q.changes, s.fs, () => data.files!, new Map([['Lora', { files: family('f/Lora/a.woff2', 'f/Lora/b.woff2'), folder: 'f/Lora', fetched, rev }]]), revs, recorded(data));
	// The restored file is there with its own bytes, the entry is the restored one, the old download left nothing.
	assert.deepEqual(s.names(), ['f/Lora/a.woff2']);
	assert.equal(s.text('f/Lora/a.woff2'), 'a');
	assert.deepEqual(data.files, { Lora: family('f/Lora/a.woff2') });
	assert.deepEqual(q.written.at(-1)?.files, { Lora: family('f/Lora/a.woff2') });
});

void test('a download that started after Delete keeps a file its Undo restored meanwhile', async () => {
	const s = store({ 'f/Lora/a.woff2': 'a' }, ['f', 'f/Lora']);
	const data: FlowData = { slots: {}, fonts: {}, files: { Lora: family('f/Lora/a.woff2') } };
	const q = queue(data);
	const revs: Revisions = new Map();
	const done = await deleteFamily(q.changes, s.fs, () => data.files!, 'Lora', () => true, revs);
	assert.ok(done);
	// The download starts after the deletion, so its revision is current; a.woff2 is not recorded, so it is fetched.
	const rev = revision(revs, 'Lora');
	const fetched = await fetchFiles(s.fs, [{ file: 'f/Lora/a.woff2', get: bytesOf('fetched a') }, { file: 'f/Lora/b.woff2', get: bytesOf('b') }], recorded(data));
	assert.equal(fetched.size, 2);
	await q.changes.undoIfLive(done.live, done.restore);
	await saveDownloads(q.changes, s.fs, () => data.files!, new Map([['Lora', { files: family('f/Lora/a.woff2', 'f/Lora/b.woff2'), folder: 'f/Lora', fetched, rev }]]), revs, recorded(data));
	// The restored file is recorded and on disk, so it is kept; only the new file is written.
	assert.equal(s.text('f/Lora/a.woff2'), 'a');
	assert.equal(s.text('f/Lora/b.woff2'), 'b');
	assert.deepEqual(data.files, { Lora: family('f/Lora/a.woff2', 'f/Lora/b.woff2') });
});

void test('an import whose files are all refused changes nothing and leaves no folder', async () => {
	const s = store({}, []);
	const data: FlowData = { slots: {}, fonts: {}, imported: [], sources: { vaultFolders: [], deviceFolders: [], systemFonts: true } };
	const q = queue(data);
	let recorded = false;
	const res = await importFontFiles(q.changes, s.fs, 'fonts', [{ name: 'a.txt', bytes: async () => new ArrayBuffer(1) }], async () => {
		throw new Error('not a font');
	}, () => {
		recorded = true;
		data.sources = { ...data.sources!, vaultFolders: ['fonts'] };
	});
	assert.deepEqual(res, { added: [], skipped: [{ name: 'a.txt', reason: 'not a font' }] });
	assert.equal(recorded, false);
	assert.deepEqual(data.sources?.vaultFolders, []);
	assert.deepEqual(s.dirs(), []);
	// Every write fails: the folder made for it goes again.
	s.failOn('write', 'fonts/a.ttf');
	await importFontFiles(q.changes, s.fs, 'fonts', [{ name: 'a.ttf', bytes: async () => new ArrayBuffer(1) }], async () => {}, () => {
		recorded = true;
	});
	assert.equal(recorded, false);
	assert.deepEqual(s.dirs(), []);
});

void test('the download chain goes on after a run fails', async () => {
	const runs: string[] = [];
	let chain: Promise<void> = Promise.resolve();
	chain = after(chain, async () => {
		runs.push('first');
		throw new Error('disk full');
	});
	chain = after(chain, async () => {
		runs.push('second');
	});
	await chain;
	assert.deepEqual(runs, ['first', 'second']);
});

void test('export waits for queued changes and writes what they saved', async () => {
	const data: FlowData = { slots: { text: slot('Lora') }, fonts: { Lora: lora } };
	const q = queue(data);
	q.hold();
	void q.changes.run(() => {
		data.slots.h1 = slot('Lora');
	});
	void q.changes.run(() => {
		data.slots.mono = slot('Lora');
	});
	let text: string | null = null;
	const folders = () => ({ vaultFolders: [], deviceFolders: [] });
	const exported = exportText(() => q.changes.idle(), () => data, folders, null).then((t) => (text = t));
	await nextTurn();
	assert.equal(text, null);
	await q.release();
	await exported;
	assert.deepEqual(Object.keys(parseBackup(text!).slots), ['text', 'h1', 'mono']);
	// A change that cannot be saved is rolled back before the export reads the data.
	q.failNext();
	const failed = q.changes.run(() => {
		data.slots.h2 = slot('Lora');
	});
	const after2 = await exportText(() => q.changes.idle(), () => data, folders, null);
	await assert.rejects(failed, /disk full/);
	assert.deepEqual(Object.keys(parseBackup(after2).slots), ['text', 'h1', 'mono']);
});

void test('export refuses settings that Import would refuse, Font sources included', async () => {
	const mine = { ...lora, family: 'Mine', source: 'vault' as const, files: [{ path: 'fonts/Mine.ttf', weight: 400, italic: false }] };
	const data: FlowData = { slots: { text: slot('Mine') }, fonts: { Mine: mine }, sources: { vaultFolders: ['fonts'], deviceFolders: [], systemFonts: true } };
	const q = queue(data);
	const folders = () => data.sources!;
	assert.match(await exportText(() => q.changes.idle(), () => data, folders, null), /fonts\/Mine.ttf/);
	// The folder is removed from Font sources (queued before the export): the export fails like the import would.
	void q.changes.run(() => {
		data.sources = { ...data.sources!, vaultFolders: [] };
	});
	await assert.rejects(exportText(() => q.changes.idle(), () => data, folders, null), /not in a folder under Font sources/);
});

void test('import: when the save and writing the old settings back both fail, the notice does not say nothing changed', async () => {
	const data: FlowData = { slots: { text: slot('Lora') }, fonts: { Lora: lora }, sources: { vaultFolders: [], deviceFolders: [], systemFonts: true } };
	const q = queue(data);
	const backup: Backup = { slots: { h1: slot('Lora') }, fonts: { Lora: lora } };
	const run = () => runImport(q.changes, () => data, backup, () => data.sources!, null);
	q.failLate(2);
	const err = await run().catch((e: unknown) => e);
	assert.ok(err instanceof RollbackError);
	// Memory is back; disk got the import, then the failed write back.
	assert.deepEqual(Object.keys(data.slots), ['text']);
	assert.deepEqual(q.written.map((d) => Object.keys(d.slots)), [['h1'], ['text']]);
	assert.doesNotMatch(importFailure('a.json', err), /Nothing was changed/);
	// One failed save that is written back: nothing changed, and the notice says so.
	q.failLate(1);
	const once = await run().catch((e: unknown) => e);
	assert.ok(!(once instanceof RollbackError));
	assert.match(importFailure('a.json', once), /^Could not import "a.json". write failed late Nothing was changed.$/);
	// Saved: applied, with the snapshot for Undo.
	const { prev } = await run();
	assert.deepEqual(Object.keys(prev.slots), ['text']);
	assert.deepEqual(Object.keys(data.slots), ['h1']);
});

const bytesOf = (text: string) => async () => new TextEncoder().encode(text).buffer;

void test('a download that overwrites a file the settings do not record puts its old bytes back when it fails', async () => {
	const s = store({ 'f/Lora/a.woff2': 'old a', 'f/Lora/c.woff2': 'old c' }, ['f', 'f/Lora']);
	const data: FlowData = { slots: {}, fonts: {}, files: {} };
	const q = queue(data);
	const d = fetchedDownload('f/Lora', ['f/Lora/a.woff2', 'f/Lora/b.woff2', 'f/Lora/c.woff2']);
	const save = () => saveDownloads(q.changes, s.fs, () => data.files!, new Map([['Lora', d]]), new Map(), recorded(data));
	// The save fails after all three writes: the new file goes, the overwritten ones get their old bytes.
	q.failNext();
	await assert.rejects(save(), (e) => !(e instanceof RollbackError) && /disk full/.test(String(e)));
	assert.deepEqual(s.names(), ['f/Lora/a.woff2', 'f/Lora/c.woff2']);
	assert.deepEqual([s.text('f/Lora/a.woff2'), s.text('f/Lora/c.woff2')], ['old a', 'old c']);
	assert.deepEqual(s.dirs(), ['f', 'f/Lora']);
	// A write over an existing file that fails after leaving a partial file: old bytes back too.
	s.failLateOnce('write', 'f/Lora/c.woff2');
	await assert.rejects(save(), /write f\/Lora\/c.woff2 failed late/);
	assert.deepEqual([s.text('f/Lora/a.woff2'), s.text('f/Lora/c.woff2')], ['old a', 'old c']);
	assert.deepEqual(s.names(), ['f/Lora/a.woff2', 'f/Lora/c.woff2']);
	// Old bytes that cannot be written back: a RollbackError, and the other file is still restored.
	s.heal();
	// The download's write of a succeeds; writing its old bytes back fails.
	s.failLateAfter('write', 'f/Lora/a.woff2', 1);
	q.failNext();
	const err = await save().catch((e: unknown) => e);
	assert.ok(err instanceof RollbackError);
	assert.match(String(err.cleanup[0]), /write f\/Lora\/a.woff2 failed late/);
	assert.equal(s.text('f/Lora/c.woff2'), 'old c');
	assert.deepEqual(data.files, {});
});

void test('a partial download write that cannot be removed is reported, and the next sync writes it again', async () => {
	const s = store({}, []);
	const data: FlowData = { slots: {}, fonts: {}, files: {} };
	const q = queue(data);
	s.failOn('write', 'f/Lora/b.woff2', true);
	s.failOn('remove', 'f/Lora/b.woff2');
	const d = fetchedDownload('f/Lora', ['f/Lora/a.woff2', 'f/Lora/b.woff2']);
	const save = () => saveDownloads(q.changes, s.fs, () => data.files!, new Map([['Lora', d]]), new Map(), recorded(data));
	const err = await save().catch((e: unknown) => e);
	assert.ok(err instanceof RollbackError);
	assert.match(String(err.first), /write f\/Lora\/b.woff2 failed late/);
	assert.match(String(err.cleanup[0]), /remove f\/Lora\/b.woff2 failed/);
	// The partial file is still there, and nothing is recorded.
	assert.deepEqual(s.names(), ['f/Lora/b.woff2']);
	assert.equal(s.text('f/Lora/b.woff2'), '');
	assert.deepEqual(data.files, {});
	// Next sync: the settings do not record it, so it is fetched and overwritten, not taken as done.
	s.heal();
	const again = await fetchFiles(s.fs, [{ file: 'f/Lora/b.woff2', get: bytesOf('B') }], recorded(data));
	assert.deepEqual([...again.keys()], ['f/Lora/b.woff2']);
	await save();
	assert.equal(s.text('f/Lora/b.woff2'), 'f/Lora/b.woff2');
	assert.deepEqual(data.files, { Lora: family('f/Lora/a.woff2', 'f/Lora/b.woff2') });
});

void test('an imported file whose partial copy cannot be removed fails the import instead of being skipped', async () => {
	const s = store({}, ['imp']);
	const data: FlowData = { slots: {}, fonts: {}, imported: [] };
	const q = queue(data);
	s.failOn('write', 'imp/b.ttf', true);
	s.failOn('remove', 'imp/b.ttf');
	const bytes = bytesOf('x');
	const err = await importFontFiles(q.changes, s.fs, 'imp', [{ name: 'a.ttf', bytes }, { name: 'b.ttf', bytes }], async () => {}, (added) => {
		data.imported = added;
	}).catch((e: unknown) => e);
	assert.ok(err instanceof RollbackError);
	// The rollback tried again and reports the file it could not remove; the copied file is gone, nothing is recorded.
	assert.match(String(err.cleanup.at(-1)), /remove imp\/b.ttf failed/);
	assert.deepEqual(s.names(), ['imp/b.ttf']);
	assert.deepEqual(data.imported, []);
});

void test('an outdated download leaves nothing to clean up, even when the save fails', async () => {
	const s = store({}, ['f']);
	const data: FlowData = { slots: {}, fonts: {}, files: {} };
	const q = queue(data);
	const revs: Revisions = new Map([['Lora', 1]]);
	const got = new Map([['Lora', fetchedDownload('f/Lora', ['f/Lora/a.woff2'], 0)], ['Inter', fetchedDownload('f/Inter', ['f/Inter/i.woff2'], 0)]]);
	q.failNext();
	const err = await saveDownloads(q.changes, s.fs, () => data.files!, got, revs, recorded(data)).catch((e: unknown) => e);
	// A plain save error: the outdated download wrote nothing, and Inter's files were removed again.
	assert.ok(!(err instanceof RollbackError));
	assert.deepEqual(s.names(), []);
	assert.deepEqual(s.dirs(), ['f']);
	await saveDownloads(q.changes, s.fs, () => data.files!, got, revs, recorded(data));
	assert.deepEqual(data.files, { Inter: family('f/Inter/i.woff2') });
	assert.deepEqual(s.names(), ['f/Inter/i.woff2']);
});

void test('a deleted font whose empty folder cannot be removed stays deleted, and the folder is reported', async () => {
	const s = store({ 'f/Lora/a.woff2': 'a' }, ['f', 'f/Lora']);
	const data: FlowData = { slots: {}, fonts: {}, files: { Lora: family('f/Lora/a.woff2') } };
	const q = queue(data);
	s.failOn('rmdir', 'f/Lora');
	const done = await deleteFamily(q.changes, s.fs, () => data.files!, 'Lora', () => true, new Map());
	assert.ok(done);
	assert.deepEqual(done.left.map((e) => e.message), ['"f/Lora": rmdir f/Lora failed']);
	assert.deepEqual(data.files, {});
	assert.deepEqual(s.names(), []);
	assert.deepEqual(s.dirs(), ['f', 'f/Lora']);
});
