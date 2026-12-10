/// <reference types="node" />
// Settings file format. Run: npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backupText, oneAtATime, parseBackup, undoImport } from '../src/backup.ts';
import type { FontInfo, SlotValues } from '../src/slots.ts';

const lora: FontInfo = { family: 'Lora', category: 'serif', subsets: ['latin', 'cyrillic'], weights: [400, 700], italics: [400, 700] };
const mine: FontInfo = { family: 'My Mono', category: 'monospace', subsets: ['latin'], weights: [400], italics: [], source: 'vault', origin: 'fonts', files: [{ path: 'fonts/MyMono.ttf', weight: 400, italic: false }] };
const unused: FontInfo = { ...lora, family: 'Unused' };
const info = (f: string) => [lora, mine, unused].find((x) => x.family === f);
const slots: SlotValues = {
	text: { family: 'Lora', weight: 400, italic: false, size: 1.1 },
	'text.bold': { family: 'Lora', weight: 700, italic: false },
	mono: { family: 'My Mono', weight: 400, italic: false },
};
const settings = { slots, scripts: ['latin', 'cyrillic'], matchXHeight: false, forceFonts: true };

void test('an exported file restores the same fonts, sizes and languages', () => {
	const back = parseBackup(backupText(settings, info));
	assert.deepEqual(back, { ...settings, fonts: { Lora: lora, 'My Mono': mine } });
});

void test('export refuses to write a file that import would refuse', () => {
	assert.throws(() => backupText(settings, (f) => (f === 'Lora' ? undefined : info(f))), /font "Lora" are not available/);
});

void test('export keeps only the font entries the slots use', () => {
	const text = backupText({ ...settings, slots: {} }, info);
	assert.deepEqual(parseBackup(text).fonts, {});
	assert.deepEqual(parseBackup(text).slots, {});
});

void test('extra keys in the file are dropped', () => {
	const raw = JSON.parse(backupText(settings, info)) as Record<string, unknown>;
	raw.files = { Lora: {} };
	(raw.slots as Record<string, Record<string, unknown>>).text!.junk = 1;
	const back = parseBackup(JSON.stringify(raw));
	assert.equal('files' in back, false);
	assert.deepEqual(back.slots.text, slots.text);
});

void test('a language listed twice is kept once', () => {
	const raw = JSON.parse(backupText(settings, info)) as Record<string, unknown>;
	raw.scripts = ['latin', 'latin'];
	assert.deepEqual(parseBackup(JSON.stringify(raw)).scripts, ['latin']);
});

void test('broken or foreign files are rejected with a reason', () => {
	const ok = JSON.parse(backupText(settings, info)) as Record<string, unknown>;
	const bad = (patch: Record<string, unknown>) => JSON.stringify({ ...ok, ...patch });
	const cases: [string, RegExp][] = [
		['{"slots": ', /not valid JSON/],
		['[]', /not a Font Tailor settings file/],
		['{"theme": "dark"}', /not a Font Tailor settings file/],
		[bad({ fontTailor: 2 }), /newer version/],
		[bad({ fontTailor: 'x' }), /unknown settings file version/],
		[bad({ slots: undefined }), /"slots" is missing/],
		[bad({ fonts: [] }), /"fonts" is missing/],
		[bad({ slots: { footer: slots.text } }), /unknown slot "footer"/],
		[bad({ slots: { text: { family: 'Lora', weight: '400', italic: false } } }), /Text needs a font family/],
		[bad({ slots: { mono: { family: '', weight: 400, italic: false } } }), /Monospace needs a font family/],
		[bad({ slots: { text: { family: 'Lora', weight: 400, italic: false, size: 5 } } }), /Text size must be between/],
		[bad({ fonts: { Lora: { ...lora, family: 'Other' } } }), /font "Lora" is damaged/],
		[bad({ fonts: { Lora: { ...lora, weights: [400, 'bold'] } } }), /font "Lora" is damaged/],
		[bad({ fonts: { 'My Mono': { ...mine, source: 'cloud' } } }), /font "My Mono" is damaged/],
		[bad({ fonts: { 'My Mono': { ...mine, files: [{ path: 1 }] } } }), /font "My Mono" is damaged/],
		[bad({ fonts: { 'My Mono': { ...mine, files: [] } } }), /font "My Mono" is damaged/],
		[bad({ fonts: { ...ok.fonts as object, 'My Mono': { ...mine, files: [{ path: 'fonts/../../secret.ttf', weight: 400, italic: false }] } } }), /font "My Mono" is damaged/],
		[bad({ fonts: { ...ok.fonts as object, 'My Mono': { ...mine, files: [{ path: 'C:/Windows/Fonts/a.ttf', weight: 400, italic: false }] } } }), /font "My Mono" is damaged/],
		[bad({ fonts: { 'My Mono': mine } }), /font "Lora" is missing/],
		[bad({ scripts: [] }), /"scripts" must list/],
		[bad({ scripts: ['latin', 'klingon'] }), /"scripts" must list/],
		[bad({ matchXHeight: 'yes' }), /"matchXHeight" and "forceFonts"/],
	];
	for (const [text, reason] of cases) assert.throws(() => parseBackup(text), reason, text);
});

void test('Undo of an import keeps a language or toggle changed after the import', () => {
	const prev = { slots: {}, fonts: {}, scripts: ['latin'], matchXHeight: true, forceFonts: false };
	const imported = { slots, fonts: { Lora: lora }, scripts: ['latin', 'cyrillic'], matchXHeight: true, forceFonts: true };
	// After the import the user turned matching off and dropped Latin.
	const data = structuredClone({ ...imported, matchXHeight: false, scripts: ['cyrillic'] });
	undoImport(data, prev, imported);
	assert.deepEqual(data, { slots: {}, fonts: {}, scripts: ['cyrillic'], matchXHeight: false, forceFonts: false });
});

void test('a second export while the first runs is ignored', async () => {
	const pending: (() => void)[] = [];
	const run = oneAtATime(() => new Promise<void>((r) => pending.push(r)));
	const first = run();
	const second = run();
	assert.equal(pending.length, 1);
	pending.forEach((r) => r());
	await Promise.all([first, second]);
	const third = run();
	assert.equal(pending.length, 2);
	pending[1]!();
	await third;
});
