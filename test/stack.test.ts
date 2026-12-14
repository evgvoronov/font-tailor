/// <reference types="node" />
// Fallback font stacks: building them, saving and loading them, and the CSS they produce. Run: npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type SlotValue, type SlotValues, loadSlots, movedFallback, resolve, stackOf, usedBy, usedFont, withFallback, withFirstFont, withoutFallback } from '../src/slots.ts';
import { fontStack } from '../src/stack.ts';

const literata: SlotValue = { family: 'Literata', weight: 400, italic: false };

void test('a slot without fallbacks is a stack of one font', () => {
	assert.deepEqual(stackOf(literata), ['Literata']);
	assert.deepEqual(stackOf(undefined), []);
	assert.deepEqual(resolve({ text: literata }, 'text').fallbacks, []);
});

void test('the stack keeps the order the fonts were added in', () => {
	const v = withFallback(withFallback(literata, 'Lora'), 'Golos Text');
	assert.deepEqual(stackOf(v), ['Literata', 'Lora', 'Golos Text']);
	assert.deepEqual(v.fallbacks, ['Lora', 'Golos Text']);
	// The first font, its weight and italic stay as they were.
	assert.equal(v.family, 'Literata');
	assert.equal(v.weight, 400);
	assert.equal(v.italic, false);
});

void test('a font already in the stack is not added twice', () => {
	assert.deepEqual(withFallback(withFallback(literata, 'Lora'), 'Lora').fallbacks, ['Lora']);
	// A stack of one font has no fallbacks key at all, so nothing empty is saved.
	assert.deepEqual(withFallback(literata, 'Literata'), literata);
	assert.equal('fallbacks' in withFallback(literata, 'Literata'), false);
});

void test('removing a fallback keeps the first font', () => {
	const v = withFallback(withFallback(literata, 'Lora'), 'Golos Text');
	assert.deepEqual(stackOf(withoutFallback(v, 'Lora')), ['Literata', 'Golos Text']);
	assert.deepEqual(stackOf(withoutFallback(v, 'Literata')), ['Literata', 'Lora', 'Golos Text']);
	// Removing the last fallback leaves the slot as a stack of one font, without a fallbacks key.
	assert.deepEqual(withoutFallback(withFallback(literata, 'Lora'), 'Lora'), literata);
});

void test('changing the first font replaces it, promoting a fallback keeps the old first font', () => {
	const v = withFallback(withFallback(literata, 'Lora'), 'Golos Text');
	// The font that was first goes; trying out fonts must not grow the stack.
	assert.deepEqual(stackOf(withFirstFont(v, 'Playfair Display')), ['Playfair Display', 'Lora', 'Golos Text']);
	// A fallback that moves up to first swaps places with the old first font.
	assert.deepEqual(stackOf(withFirstFont(v, 'Lora')), ['Lora', 'Literata', 'Golos Text']);
	assert.deepEqual(withFirstFont({ family: 'Inter', weight: 400, italic: false, fallbacks: ['Georgia', 'Arial'] }, 'Georgia'), { family: 'Georgia', weight: 400, italic: false, fallbacks: ['Inter', 'Arial'] });
	// The same first font again keeps the stack as it is.
	assert.deepEqual(stackOf(withFirstFont(v, 'Literata')), stackOf(v));
	assert.deepEqual(withFirstFont(literata, 'Literata'), literata);
	// The slot's weight, italic and size stay.
	const sized: SlotValue = { ...withFallback(literata, 'Lora'), weight: 700, italic: true, size: 1.15 };
	assert.deepEqual(withFirstFont(sized, 'Playfair Display'), { family: 'Playfair Display', weight: 700, italic: true, size: 1.15, fallbacks: ['Lora'] });
});

void test('an empty slot keeps the fallbacks it inherits when it picks the font it inherits', () => {
	const values: SlotValues = { text: withFallback(literata, 'Lora') };
	const kept = (v: SlotValues, id: 'text' | 'text.italic' | 'h3', family: string) => stackOf(usedFont(v, id, { family, weight: 400, italic: false }));
	// A slot with a font of its own keeps its own fallbacks.
	assert.deepEqual(kept({ ...values, 'text.italic': { family: 'Golos Text', weight: 400, italic: true, fallbacks: ['Lobster'] } }, 'text.italic', 'Golos Text'), ['Golos Text', 'Lobster']);
	assert.deepEqual(kept(values, 'text', 'Playfair Display'), ['Playfair Display', 'Lora']);
	// An empty slot that picks the font it inherits keeps what it inherits.
	assert.deepEqual(kept(values, 'text.italic', 'Literata'), ['Literata', 'Lora']);
	assert.deepEqual(kept(values, 'h3', 'Literata'), ['Literata', 'Lora']);
	// An empty slot that picks another font starts a stack of one.
	assert.deepEqual(kept(values, 'text.italic', 'Playfair Display'), ['Playfair Display']);
	assert.deepEqual(kept({}, 'text', 'Literata'), ['Literata']);
});

void test('Use font on a fallback keeps the old first font in the stack', () => {
	const values: SlotValues = { text: { family: 'Inter', weight: 400, italic: false, fallbacks: ['Georgia', 'Arial'] } };
	// The value the picker saves: the picked weight, italic and size, with the old first font kept as a fallback.
	assert.deepEqual(usedFont(values, 'text', { family: 'Georgia', weight: 700, italic: true, size: 1.1 }), { family: 'Georgia', weight: 700, italic: true, size: 1.1, fallbacks: ['Inter', 'Arial'] });
	// A font that is not in the stack replaces the first one.
	assert.deepEqual(stackOf(usedFont(values, 'text', { family: 'Lora', weight: 400, italic: false })), ['Lora', 'Georgia', 'Arial']);
});

void test('a fallback moves within the fallbacks and never above the first font', () => {
	const v = withFallback(withFallback(withFallback(literata, 'Lora'), 'Golos Text'), 'Lobster');
	assert.deepEqual(stackOf(movedFallback(v, 'Lobster', -1)), ['Literata', 'Lora', 'Lobster', 'Golos Text']);
	assert.deepEqual(stackOf(movedFallback(v, 'Lora', -1)), ['Literata', 'Lora', 'Golos Text', 'Lobster']);
	assert.deepEqual(stackOf(movedFallback(v, 'Lobster', 1)), ['Literata', 'Lora', 'Golos Text', 'Lobster']);
	// Impossible moves and unknown fonts leave the stack alone.
	assert.deepEqual(stackOf(movedFallback(v, 'Literata', -1)), stackOf(v));
	assert.deepEqual(stackOf(movedFallback(v, 'Lobster', -5)), stackOf(v));
	assert.deepEqual(stackOf(movedFallback(v, 'Playfair Display', 1)), stackOf(v));
});

void test('a slot that inherits a font inherits its fallbacks', () => {
	const values: SlotValues = { text: withFallback(literata, 'Lora'), mono: { family: 'JetBrains Mono', weight: 400, italic: false } };
	assert.deepEqual(resolve(values, 'text.italic').fallbacks, ['Lora']);
	assert.deepEqual(resolve(values, 'h3').fallbacks, ['Lora']);
	assert.deepEqual(resolve(values, 'mono.inline').fallbacks, []);
	assert.equal(resolve(values, 'text.italic').family, 'Literata');
	// A slot with its own font has its own stack.
	const own = { ...values, 'text.italic': { family: 'Golos Text', weight: 400, italic: true } };
	assert.deepEqual(resolve(own, 'text.italic').fallbacks, []);
});

void test('usedBy counts fallbacks as fonts the slot uses', () => {
	const used = usedBy({ text: withFallback(literata, 'Lora'), 'text.italic': { family: 'Lora', weight: 400, italic: true } });
	assert.deepEqual(used.get('Literata'), ['text']);
	assert.deepEqual(used.get('Lora'), ['text', 'text.italic']);
});

void test('a saved single font loads as a stack of one', () => {
	const loaded = loadSlots({ text: { family: 'Literata', weight: 400, italic: false }, h1: { family: 'Lora', weight: 700, italic: false, size: 1.15 } });
	assert.deepEqual(stackOf(loaded.text), ['Literata']);
	assert.deepEqual(loaded.text, { family: 'Literata', weight: 400, italic: false });
	assert.deepEqual(stackOf(loaded.h1), ['Lora']);
	assert.equal(loaded.h1?.size, 1.15);
	assert.deepEqual(loadSlots(undefined), {});
});

void test('loading cleans a saved stack and keeps the size rules', () => {
	const loaded = loadSlots({
		text: { family: 'Literata', weight: 400, italic: false, fallbacks: ['Lora', 'Literata', 'Lora', '', 7, 'Golos Text'] as string[] },
		mono: { family: 'JetBrains Mono', weight: 400, italic: false, size: 4 },
	});
	assert.deepEqual(stackOf(loaded.text), ['Literata', 'Lora', 'Golos Text']);
	assert.equal(loaded.mono?.size, undefined);
	// A stack that cleans down to nothing loses its fallbacks key, like a slot that never had one.
	assert.deepEqual(loadSlots({ text: { family: 'Literata', weight: 400, italic: false, fallbacks: 'Lora' } as unknown as SlotValue }).text, { family: 'Literata', weight: 400, italic: false });
	assert.deepEqual(loadSlots({ text: { family: 'Literata', weight: 400, italic: false, fallbacks: [] } }).text, { family: 'Literata', weight: 400, italic: false });
	assert.deepEqual(loadSlots({ text: { family: 'Literata', weight: 400, italic: false, fallbacks: ['Literata'] } }).text, { family: 'Literata', weight: 400, italic: false });
});

void test('loading skips broken entries and trims font names', () => {
	const loaded = loadSlots({
		text: null,
		h1: 'Lora',
		h2: { family: 42, weight: 400, italic: false },
		h3: { family: '  ', weight: 400, italic: false },
		mono: { family: ' JetBrains Mono ', weight: 400, italic: false, fallbacks: [' Fira Code ', 'Fira Code', '   ', 'JetBrains Mono '] },
		interface: { family: 'Inter', weight: 400, italic: false },
	} as unknown as SlotValues);
	assert.deepEqual(Object.keys(loaded).sort(), ['interface', 'mono']);
	assert.deepEqual(loaded.mono, { family: 'JetBrains Mono', weight: 400, italic: false, fallbacks: ['Fira Code'] });
	assert.deepEqual(loaded.interface, { family: 'Inter', weight: 400, italic: false });
});

void test('the CSS lists the fonts in order, then what Obsidian would use', () => {
	const r = resolve({ text: withFallback(withFallback(literata, 'Lora'), 'Golos Text') }, 'text');
	assert.equal(fontStack(r), '"Literata", "Lora", "Golos Text", var(--font-text-override), var(--font-text-theme), var(--font-default)');
	assert.equal(fontStack(resolve({ text: literata }, 'text')), '"Literata", var(--font-text-override), var(--font-text-theme), var(--font-default)');
	assert.equal(fontStack(resolve({ mono: { family: 'JetBrains Mono', weight: 400, italic: false } }, 'mono.block')), '"JetBrains Mono", var(--font-monospace-override), var(--font-monospace-theme), var(--font-monospace-default)');
	assert.equal(fontStack(resolve({}, 'interface')), 'var(--font-interface-override), var(--font-interface-theme), var(--font-default)');
	assert.equal(fontStack(resolve({}, 'h2')), 'var(--font-text-override), var(--font-text-theme), var(--font-default)');
});

void test('quotes and backslashes in a family name cannot break out of the CSS string', () => {
	const odd: SlotValue = { family: 'Say "Hi" \\ Now', weight: 400, italic: false, fallbacks: ['Back\\slash'] };
	assert.equal(fontStack(resolve({ text: odd }, 'text')), '"Say \\"Hi\\" \\\\ Now", "Back\\\\slash", var(--font-text-override), var(--font-text-theme), var(--font-default)');
});
