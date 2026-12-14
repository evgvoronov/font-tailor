/// <reference types="node" />
// The picker against a fake plugin in jsdom. The size slider calls previewSlot, which notifies every
// listener, so a redraw that called previewSlot again would never end. Run: npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FontPicker } from '../src/picker.ts';
import { type FontInfo, type SlotId, type SlotValue, type SlotValues } from '../src/slots.ts';

const font = (family: string): FontInfo => ({ family, category: 'serif', subsets: ['latin'], weights: [400, 700], italics: [400, 700] });
const LORA = font('Lora');
const FONTS = [font('Lora'), font('Literata'), font('Caveat')];

/** What the picker uses of the plugin. previewSlot and changeSlots tell every listener, as the real ones do. */
function makePlugin(slots: SlotValues) {
	const listeners = new Set<() => void>();
	let previews = 0;
	const plugin = {
		data: { slots, fonts: Object.fromEntries(FONTS.map((f) => [f.family, f])), files: {} as Record<string, unknown>, imported: [] as string[] },
		scripts: ['latin'],
		info: (family: string) => FONTS.find((f) => f.family === family),
		available: () => true,
		inUse: () => true,
		getCatalog: async () => FONTS,
		getLocalFonts: async () => [],
		diskSizes: async () => new Map<string, number>(),
		estimate: async () => 0,
		localFaces: () => [],
		preview: { load() {}, loadLocal() {}, clear() {} },
		onChange: (fn: () => void) => {
			listeners.add(fn);
			return () => listeners.delete(fn);
		},
		previewSlot: (_slot: SlotId, value: SlotValue | null) => {
			previews++;
			for (const fn of [...listeners]) fn();
			return value;
		},
		changeSlots: (change: (s: SlotValues) => void) => {
			change(plugin.data.slots);
			for (const fn of [...listeners]) fn();
		},
		get previews() {
			return previews;
		},
	};
	return plugin;
}

/** Opens the picker on a slot that uses Lora and waits for its font list. */
async function openPicker(slots: SlotValues) {
	const plugin = makePlugin(slots);
	const picker = new FontPicker({} as never, plugin as never, 'text');
	picker.open();
	await new Promise((r) => window.setTimeout(r, 20));
	return { plugin, picker };
}

void test('moving the size slider previews once and keeps the slider', async () => {
	const { plugin, picker } = await openPicker({ text: { family: 'Lora', weight: 400, italic: false } });
	const slider = picker.contentEl.querySelector<HTMLInputElement>('.ft-size input[type="range"]');
	assert.ok(slider, 'the size slider is there once a font is selected');
	slider.value = '115';
	slider.dispatchEvent(new window.Event('input'));
	// The old redraw called renderStyle, which called previewSlot again for every preview: an endless loop.
	assert.ok(plugin.previews <= 2, `previewSlot ran ${plugin.previews} times`);
	assert.ok(picker.contentEl.contains(slider), 'the slider survives the redraw a preview causes');
	picker.close();
});

void test('Use font on a font that is already a fallback keeps the old first font', async () => {
	const { plugin, picker } = await openPicker({ text: { family: 'Literata', weight: 400, italic: false, fallbacks: ['Lora'] } });
	// Lora is the second font of the stack; choosing it must not throw Literata away.
	const row = [...picker.contentEl.querySelectorAll('.ft-font-row')].find((r) => r.textContent?.includes('Lora'));
	assert.ok(row, 'Lora is in the list');
	(row as HTMLElement).click();
	const use = [...picker.contentEl.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Use Lora'));
	assert.ok(use, 'the Use font button names the selection');
	(use as HTMLElement).click();
	assert.deepEqual(plugin.data.slots.text, { family: 'Lora', weight: 400, italic: false, fallbacks: ['Literata'] });
});

void test('Use font on a font outside the stack replaces the first font and keeps the fallbacks', async () => {
	const { plugin, picker } = await openPicker({ text: { family: 'Literata', weight: 400, italic: false, fallbacks: ['Caveat'] } });
	const row = [...picker.contentEl.querySelectorAll('.ft-font-row')].find((r) => r.textContent?.includes('Lora'));
	assert.ok(row, 'Lora is in the list');
	(row as HTMLElement).click();
	const use = [...picker.contentEl.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Use Lora'));
	assert.ok(use);
	(use as HTMLElement).click();
	assert.deepEqual(plugin.data.slots.text, { family: 'Lora', weight: 400, italic: false, fallbacks: ['Caveat'] });
});

void test('a stack action redraws the strip and the head without touching the style row', async () => {
	const { plugin, picker } = await openPicker({ text: { family: 'Lora', weight: 400, italic: false, fallbacks: ['Literata'] } });
	const slider = picker.contentEl.querySelector<HTMLInputElement>('.ft-size input[type="range"]');
	const strip = picker.contentEl.querySelector('.ft-stack');
	assert.ok(strip && strip.textContent?.includes('1. Lora'));
	const up = strip.querySelectorAll<HTMLButtonElement>('.ft-stack-btn')[1];
	assert.ok(up, 'the second row has a move up button');
	up.click();
	assert.deepEqual(plugin.data.slots.text, { family: 'Literata', weight: 400, italic: false, fallbacks: ['Lora'] });
	assert.ok(picker.contentEl.querySelector('.ft-stack')?.textContent?.includes('1. Literata'));
	assert.equal(picker.contentEl.querySelector('.ft-size input[type="range"]'), slider, 'the same slider is still in place');
	assert.equal(plugin.previews, 0, 'a stack action does not preview');
	picker.close();
});
