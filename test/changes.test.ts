/// <reference types="node" />
// The change queue and Undo generations, with saves the test finishes by hand. Run: npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { Changes } from '../src/changes.ts';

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
