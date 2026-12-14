/// <reference types="node" />
// Font fallback stack per slot: order, weight snapping, inheritance, cleaning, in use, downloads, availability, size. Run: npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Available, type Device, type FontInfo, type Resolved, type SlotValue, type SlotValues, MAX_STACK, availability, loadSlots, neededStyles, parentOf, resolve, restack, sizeAdjust, stackOf, usedBy } from '../src/slots.ts';
import { fontStack } from '../src/apply.ts';

const font = (family: string, weights: number[], italics: number[] = weights, source?: FontInfo['source']): FontInfo =>
	({ family, category: 'serif', subsets: ['latin'], weights, italics, ...(source ? { source } : {}) });
const FONTS = [
	font('Literata', [300, 700]),
	font('Lora', [400, 500]),
	font('Golos Text', [400, 900], []),
	font('JetBrains Mono', [400, 700]),
	font('Caveat', [400]),
];
const info = (f: string) => FONTS.find((x) => x.family === f);
/** Only these families can be drawn here. */
const have = (...families: string[]): Available => (f) => families.includes(f);
const stack = (family: string, fallbacks: string[], weight = 400, italic = false, size?: number): SlotValue =>
	({ family, weight, italic, fallbacks, ...(size === undefined ? {} : { size }) });

void test('the first available font of the stack wins, in order', () => {
	const values: SlotValues = { text: stack('Literata', ['Lora', 'Golos Text']) };
	assert.deepEqual(stackOf(stack('Literata', ['Lora', 'Golos Text'])), ['Literata', 'Lora', 'Golos Text']);
	assert.deepEqual(stackOf({ family: 'Lora', weight: 400, italic: false }), ['Lora']);
	assert.equal(resolve(values, 'text', info, have('Literata', 'Lora', 'Golos Text')).family, 'Literata');
	assert.equal(resolve(values, 'text', info, have('Lora', 'Golos Text')).family, 'Lora');
	assert.equal(resolve(values, 'text', info, have('Golos Text')).family, 'Golos Text');
	// Only the applied family is drawn: the rest of the stack stays out of the CSS.
	assert.equal(resolve(values, 'text', info).family, 'Literata');
});

void test('a fallback snaps the weight to its own weights; the first font stays unsnapped', () => {
	const values: SlotValues = { text: stack('Literata', ['Lora', 'Golos Text'], 600) };
	const first = resolve(values, 'text', info, have('Literata'));
	assert.deepEqual([first.family, first.weight, first.from, first.wantWeight], ['Literata', 600, 'text', 600]);
	const lora = resolve(values, 'text', info, have('Lora'));
	assert.deepEqual([lora.family, lora.weight, lora.from, lora.wantWeight, lora.italic], ['Lora', 500, 'text', 600, false]);
	const golos = resolve(values, 'text', info, have('Golos Text'));
	assert.deepEqual([golos.family, golos.weight, golos.from], ['Golos Text', 400, 'text']);
});

void test('a set slot keeps its first font when the device can draw none of its stack', () => {
	const values: SlotValues = {
		text: stack('Literata', ['Lora']),
		h1: stack('Caveat', []),
		interface: stack('Golos Text', []),
	};
	const none = () => false;
	// Nothing was detected, so the font the user chose stays in the CSS and the browser decides.
	const h1 = resolve(values, 'h1', info, none);
	assert.deepEqual([h1.family, h1.from, h1.role], ['Caveat', 'h1', 'text']);
	assert.equal(resolve(values, 'interface', info, none).family, 'Golos Text');
	assert.deepEqual(resolve(values, 'text', info, none), { family: 'Literata', weight: 400, italic: false, from: 'text', role: 'text', wantWeight: 400 });
	// An empty slot still inherits its parent chain, down to Obsidian's own font.
	assert.equal(resolve({ mono: stack('JetBrains Mono', []) }, 'mono.inline', info, none).family, 'JetBrains Mono');
	assert.equal(resolve({}, 'text', info, none).family, null);
});

void test('a one-font slot is applied whatever the device reports, and goes into the CSS', () => {
	const values: SlotValues = { text: stack('Literata', []), 'text.bold': stack('Lora', [], 600) };
	const none = () => false;
	assert.equal(resolve(values, 'text', info, none).family, 'Literata');
	// A system font synced to a phone, or a font this device cannot confirm, must still be applied.
	assert.match(fontStack(resolve(values, 'text', info, none)), /^"Literata", /);
	assert.match(fontStack(resolve(values, 'text.bold', info, none)), /^"Lora", /);
	// An empty slot is untouched by this rule.
	assert.equal(fontStack(resolve({}, 'text', info, none)), fontStack(resolve({}, 'text', info)));
});

void test('loadSlots keeps 1.2 data unchanged and cleans the stack', () => {
	const old: SlotValues = {
		text: { family: 'Literata', weight: 400, italic: false },
		mono: { family: 'JetBrains Mono', weight: 400, italic: false, size: 1.1 },
	};
	assert.deepEqual(loadSlots(old), old);
	assert.deepEqual(loadSlots(undefined), {});
	const messy = {
		text: { family: '  Literata ', weight: 400, italic: false, fallbacks: ['Lora', 'Literata', '', 42, '   ', 'Lora', 'Golos Text', 'Caveat', 'JetBrains Mono'], size: 9 },
		h1: { family: '  ', weight: 700, italic: false, fallbacks: ['Lora'] },
		h2: { family: 7, weight: 700, italic: false },
		h3: { family: 'Lora', weight: 400, italic: false, fallbacks: 'Golos Text' },
		h4: null,
	} as unknown as SlotValues;
	// Trimmed, no blanks or duplicates, capped at MAX_STACK; a slot without a usable family goes.
	assert.deepEqual(loadSlots(messy), {
		text: { family: 'Literata', weight: 400, italic: false, fallbacks: ['Lora', 'Golos Text', 'Caveat', 'JetBrains Mono'] },
		h3: { family: 'Lora', weight: 400, italic: false },
	});
	assert.equal(MAX_STACK, 5);
});

void test('usedBy covers every font of every stack', () => {
	const values: SlotValues = {
		text: stack('Literata', ['Lora', 'Golos Text']),
		'text.italic': stack('Lora', []),
		mono: stack('JetBrains Mono', []),
	};
	const used = usedBy(values);
	assert.deepEqual(used.get('Literata'), ['text']);
	assert.deepEqual(used.get('Lora'), ['text', 'text.italic']);
	assert.deepEqual(used.get('Golos Text'), ['text']);
	assert.deepEqual(used.get('JetBrains Mono'), ['mono']);
	assert.equal(used.has('Caveat'), false);
});

void test('neededStyles ignores availability and asks each family for a style it has', () => {
	const values: SlotValues = {
		text: stack('Literata', ['Golos Text', 'Lora'], 600),
		'text.italic': stack('Golos Text', [], 600, true),
		headings: stack('Literata', [], 700, true),
	};
	// Nothing is on this device, so the first font stays; downloads still need every listed font.
	assert.equal(resolve(values, 'text', info, () => false).family, 'Literata');
	const needed = neededStyles(values, info);
	assert.deepEqual([...needed.keys()], ['Literata', 'Golos Text', 'Lora']);
	// Literata is asked for 700 (its nearest to 600) upright and, from Headings, 700 italic.
	assert.deepEqual(needed.get('Literata'), [{ weight: 700, italic: false }, { weight: 700, italic: true }]);
	// Golos Text has no true italic, so the upright is asked for even though the slot is italic; Bold italic
	// inherits it and adds 700, which snaps to 900.
	assert.deepEqual(needed.get('Golos Text'), [{ weight: 400, italic: false }, { weight: 900, italic: false }]);
	assert.deepEqual(needed.get('Lora'), [{ weight: 500, italic: false }]);
	for (const [family, styles] of needed) {
		const f = info(family);
		for (const s of styles) {
			assert.ok(f?.weights.includes(s.weight), `${family} has weight ${s.weight}`);
			// Italic is asked for only when the family really has it at that weight.
			if (s.italic) assert.ok(f?.italics.includes(s.weight), `${family} has ${s.weight} italic`);
		}
	}
});

void test('availability follows the source', () => {
	const local = [font('Vault Font', [400], [400], 'vault'), font('Folder Font', [400], [400], 'folder'), font('System Font', [400], [400], 'system'), font('Literata', [400])];
	const lookup = (f: string) => local.find((x) => x.family === f);
	const calls: string[] = [];
	const device: Device = {
		downloaded: (f) => (calls.push(`downloaded ${f}`), f === 'Literata'),
		readable: (f) => (calls.push(`readable ${f}`), f === 'Vault Font'),
		installed: (f) => (calls.push(`installed ${f}`), f === 'System Font'),
	};
	const available = availability(lookup, device);
	assert.equal(available('Literata'), true);
	assert.equal(available('Vault Font'), true);
	assert.equal(available('Folder Font'), false);
	assert.equal(available('System Font'), true);
	// A family the lookup does not know counts as Google.
	assert.equal(available('Unknown'), false);
	assert.deepEqual(calls, ['downloaded Literata', 'readable Vault Font', 'readable Folder Font', 'installed System Font', 'downloaded Unknown']);
});

void test('sizeAdjust measures the applied font', () => {
	const values: SlotValues = {
		text: stack('Literata', ['Lora']),
		'text.italic': stack('Golos Text', ['Caveat'], 400, true, 1.2),
	};
	const RATIO: Record<string, number> = { Literata: 0.5, Lora: 0.45, 'Golos Text': 0.6, Caveat: 0.4 };
	const ratio = (r: Resolved) => (r.family ? RATIO[r.family] ?? 0.52 : 0.52);
	assert.equal(sizeAdjust(values, info, ratio, true, have('Literata', 'Golos Text'))['text.italic'], 0.72);
	// Golos Text is not on this device, so Caveat is drawn and its own ratio is measured.
	assert.equal(sizeAdjust(values, info, ratio, true, have('Literata', 'Caveat'))['text.italic'], 0.48);
});

void test('an inherited slot asks every font of the stack it inherits, at the style it adds', () => {
	// Text lists Literata, then Lora. With Literata missing here, Bold and Italic draw Lora, so Lora needs
	// their styles on disk too, not only the style Text asks for.
	const values: SlotValues = { text: stack('Literata', ['Lora'], 400), headings: stack('Literata', ['Lora'], 400) };
	assert.equal(resolve(values, 'text.bold', info, have('Lora')).family, 'Lora');
	const needed = neededStyles(values, info);
	// Text asks for 400 upright, Italic for 400 italic, Bold for 700 (Lora's nearest is 500) and Bold italic for both.
	assert.deepEqual(needed.get('Lora'), [{ weight: 400, italic: false }, { weight: 400, italic: true }, { weight: 500, italic: false }, { weight: 500, italic: true }]);
	// Nothing is set under Monospace, so no font is asked for there.
	assert.equal(needed.has('JetBrains Mono'), false);
});

void test('bold italic follows Bold even when Bold has no font this device can draw', () => {
	const values: SlotValues = { text: stack('Literata', []), 'text.bold': stack('Caveat', []), 'text.italic': stack('Lora', [], 400, true) };
	// A set slot always supplies a font, so the chain of parents is the one it always was.
	assert.equal(parentOf(values, 'text.boldItalic'), 'text.bold');
	const r = resolve(values, 'text.boldItalic', info, have('Literata', 'Lora'));
	assert.deepEqual([r.family, r.weight, r.italic, r.from], ['Caveat', 400, true, 'text.bold']);
});

void test('restack moves a font without touching the style, and a move back restores the slot', () => {
	const v = stack('Literata', ['Lora', 'Golos Text'], 600, true, 1.15);
	const up = restack(v, 'up', 1);
	assert.deepEqual(stackOf(up ?? v), ['Lora', 'Literata', 'Golos Text']);
	// The weight the user chose is kept: resolve() snaps a fallback to its own weights when it draws it.
	assert.deepEqual(up, { family: 'Lora', weight: 600, italic: true, fallbacks: ['Literata', 'Golos Text'], size: 1.15 });
	assert.deepEqual(restack(up ?? v, 'down', 0), v);
	assert.deepEqual(restack(v, 'remove', 2), { family: 'Literata', weight: 600, italic: true, fallbacks: ['Lora'], size: 1.15 });
	assert.deepEqual(restack(stack('Literata', []), 'remove', 0), null);
	assert.equal(restack(v, 'up', 0), null);
	assert.equal(restack(v, 'down', 2), null);
});
