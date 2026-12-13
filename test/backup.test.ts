/// <reference types="node" />
// Settings export and import, and the Reset all count. Run: npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { BACKUP_FORMAT, BACKUP_PREFIX, BACKUP_VERSION, type Backup, applyBackup, checkDeviceFiles, collectBackup, importCandidates, exportFileName, parseBackup, restoreSnapshot, serializeBackup, takeSnapshot, toggleValues } from '../src/backup.ts';
import { LatestUndo, OneAtATime, overrideCount, overridesText } from '../src/confirm.ts';

const lora = { family: 'Lora', category: 'serif', subsets: ['latin', 'cyrillic'], weights: [400, 700], italics: [400] };
const mine = { family: 'Mine', category: 'sans-serif', subsets: ['latin'], weights: [400], italics: [], source: 'vault' as const, origin: 'fonts', files: [{ path: 'fonts/Mine.ttf', weight: 400, italic: false }] };

/** The plugin's data: backed-up settings plus the local Font sources, which never go into the file. */
type Data = Backup & { sources?: { vaultFolders: string[]; deviceFolders: string[]; systemFonts: boolean } };

function sample(): Data {
	return {
		slots: {
			text: { family: 'Lora', weight: 400, italic: false, size: 1.15 },
			'text.italic': { family: 'Lora', weight: 400, italic: true },
			mono: { family: 'Mine', weight: 400, italic: false },
		},
		scripts: ['latin', 'cyrillic'],
		fonts: { Lora: lora, Mine: mine, Unused: { ...lora, family: 'Unused' } },
		sources: { vaultFolders: ['fonts'], deviceFolders: [], systemFonts: true },
		matchXHeight: false,
		forceFonts: true,
	};
}

/** A file as export writes it, with `edit` applied to the parsed JSON. */
function file(edit: (j: { format?: unknown; version?: unknown; settings: Record<string, unknown> }) => void): string {
	const j = JSON.parse(serializeBackup(sample())) as { settings: Record<string, unknown> };
	edit(j);
	return JSON.stringify(j);
}

void test('export, reset all, import gives back the same fonts, sizes and languages', () => {
	const data = sample();
	const text = serializeBackup(data);
	const saved = structuredClone(data);
	// What Reset all does, plus a language change after the export.
	data.slots = {};
	data.scripts = ['latin'];
	applyBackup(data, parseBackup(text));
	assert.deepEqual(data.slots, saved.slots);
	assert.deepEqual(data.scripts, saved.scripts);
	assert.equal(data.matchXHeight, false);
	assert.equal(data.forceFonts, true);
	assert.deepEqual(data.fonts.Mine, mine);
	// Font info of other families is kept.
	assert.ok(data.fonts.Unused);
});

void test('the file is versioned and holds font info only for fonts in use', () => {
	const j = JSON.parse(serializeBackup(sample())) as { format: string; version: number; settings: Backup };
	assert.equal(j.format, BACKUP_FORMAT);
	assert.equal(j.version, BACKUP_VERSION);
	assert.deepEqual(Object.keys(j.settings.fonts).sort(), ['Lora', 'Mine']);
	assert.deepEqual(collectBackup({ slots: {}, fonts: {} }), { slots: {}, fonts: {} });
});

void test('unset optional settings are cleared on import', () => {
	const data = sample();
	applyBackup(data, parseBackup(serializeBackup({ slots: {}, fonts: {} })));
	assert.equal(data.scripts, undefined);
	// Font sources are not part of the file, so import never clears them.
	assert.deepEqual(data.sources, sample().sources);
	assert.equal(data.matchXHeight, undefined);
	assert.equal(data.forceFonts, undefined);
});

void test('invalid JSON is rejected', () => {
	assert.throws(() => parseBackup('{"format": "font-tailor-settings",'), /not valid JSON/);
	assert.throws(() => parseBackup(''), /not valid JSON/);
});

void test('format and version are checked', () => {
	assert.throws(() => parseBackup('[]'), /not a Font Tailor settings file/);
	assert.throws(() => parseBackup(file((j) => (j.format = 'other'))), /not a Font Tailor settings file/);
	assert.throws(() => parseBackup(file((j) => delete j.version)), /no valid format version/);
	assert.throws(() => parseBackup(file((j) => (j.version = '1'))), /no valid format version/);
	assert.throws(() => parseBackup(file((j) => (j.version = 0))), /no valid format version/);
	assert.throws(() => parseBackup(file((j) => (j.version = BACKUP_VERSION + 1))), /newer version/);
});

void test('missing required fields are rejected', () => {
	assert.throws(() => parseBackup(file((j) => delete (j as { settings?: unknown }).settings)), /settings is missing/);
	assert.throws(() => parseBackup(file((j) => delete j.settings.slots)), /slots is missing/);
	assert.throws(() => parseBackup(file((j) => delete j.settings.fonts)), /fonts is missing/);
	assert.throws(() => parseBackup(file((j) => delete (j.settings.slots as Record<string, Record<string, unknown>>).text!.family)), /slots\.text\.family must be text/);
	assert.throws(() => parseBackup(file((j) => delete (j.settings.fonts as Record<string, Record<string, unknown>>).Lora!.weights)), /fonts\.Lora\.weights must be a list/);
});

void test('wrong types and values are rejected', () => {
	const slot = (v: unknown) => file((j) => ((j.settings.slots as Record<string, unknown>).text = v));
	assert.throws(() => parseBackup(slot({ family: 'Lora', weight: '400', italic: false })), /slots\.text\.weight must be a number/);
	assert.throws(() => parseBackup(slot({ family: 'Lora', weight: 450.5, italic: false })), /whole number from 1 to 1000/);
	assert.throws(() => parseBackup(slot({ family: 'Lora', weight: 400, italic: 'no' })), /slots\.text\.italic must be true or false/);
	assert.throws(() => parseBackup(slot({ family: '', weight: 400, italic: false })), /family is empty/);
	assert.throws(() => parseBackup(slot({ family: 'Lora', weight: 400, italic: false, size: 3 })), /size must be from/);
	assert.throws(() => parseBackup(slot('Lora')), /slots\.text is missing or is not an object/);
	assert.throws(() => parseBackup(file((j) => (j.settings.slots = []))), /slots is missing or is not an object/);
	assert.throws(() => parseBackup(file((j) => ((j.settings.slots as Record<string, unknown>).h7 = { family: 'Lora', weight: 400, italic: false }))), /Unknown slot "h7"/);
	assert.throws(() => parseBackup(file((j) => (j.settings.scripts = 'latin'))), /scripts must be a list/);
	assert.throws(() => parseBackup(file((j) => (j.settings.scripts = ['klingon']))), /Unknown language "klingon"/);
	assert.throws(() => parseBackup(file((j) => (j.settings.scripts = []))), /at least one language/);
	assert.throws(() => parseBackup(file((j) => (j.settings.forceFonts = 1))), /forceFonts must be true or false/);
	assert.throws(() => parseBackup(file((j) => ((j.settings.fonts as Record<string, Record<string, unknown>>).Mine!.source = 'ftp'))), /not a known source/);
	assert.throws(() => parseBackup(file((j) => ((j.settings.fonts as Record<string, Record<string, unknown>>).Mine!.family = 'Other'))), /does not match its key/);
	assert.throws(() => parseBackup(slot({ family: '   ', weight: 400, italic: false })), /family is empty/);
	// Inherited object keys must not count as fonts.
	assert.throws(() => parseBackup(slot({ family: 'toString', weight: 400, italic: false })), /"toString", which is missing from fonts/);
	assert.throws(() => parseBackup(slot({ family: 'constructor', weight: 400, italic: false })), /"constructor", which is missing from fonts/);
	assert.throws(() => parseBackup(slot({ family: '__proto__', weight: 400, italic: false })), /slots\.text\.family is not a font name/);
	assert.throws(() => parseBackup(file((j) => (j.settings.fonts = JSON.parse('{"__proto__": {"family": "__proto__", "category": "serif", "subsets": [], "weights": [400], "italics": []}}') as unknown))), /fonts\.__proto__\.family is not a font name/);
	assert.throws(() => parseBackup(slot({ family: 'Nowhere', weight: 400, italic: false })), /slots\.text uses "Nowhere", which is missing from fonts/);
	assert.throws(() => parseBackup(file((j) => delete (j.settings.fonts as Record<string, Record<string, unknown>>).Mine!.files)), /fonts\.Mine\.files must list the font files/);
	assert.throws(() => parseBackup(file((j) => ((j.settings.fonts as Record<string, Record<string, unknown>>).Mine!.files = []))), /fonts\.Mine\.files must list the font files/);
});

void test('a vault font file must be a path inside the vault', () => {
	const at = (p: string) => file((j) => ((j.settings.fonts as Record<string, Record<string, unknown>>).Mine!.files = [{ path: p, weight: 400, italic: false }]));
	for (const bad of ['../secret.ttf', 'fonts/../../secret.ttf', 'fonts\\..\\..\\x.ttf', '..', '/etc/x.ttf', '\\\\server\\x.ttf', 'C:/Windows/Fonts/a.ttf', 'c:\\x.ttf']) {
		assert.throws(() => parseBackup(at(bad)), /fonts\.Mine\.files\[0\]\.path must be a path inside the vault/, bad);
	}
	for (const ok of ['fonts/Mine.ttf', 'a..b/Mine.ttf', 'fonts/..Mine.ttf']) assert.equal(parseBackup(at(ok)).fonts.Mine!.files![0]!.path, ok);
});

void test('unknown fields are ignored and not stored', () => {
	const text = file((j) => {
		(j as Record<string, unknown>).exportedBy = 'someone';
		j.settings.future = { x: 1 };
		(j.settings.slots as Record<string, Record<string, unknown>>).text!.color = 'red';
		(j.settings.fonts as Record<string, Record<string, unknown>>).Lora!.axes = ['wght'];
	});
	const b = parseBackup(text);
	assert.equal('future' in b, false);
	assert.deepEqual(b.slots.text, sample().slots.text);
	assert.deepEqual(b.fonts.Lora, lora);
});

void test('Reset all counts the slots it clears and asks only when there are some', () => {
	assert.equal(overrideCount(sample().slots), 3);
	assert.equal(overridesText(3), '3 overrides');
	assert.equal(overridesText(1), '1 override');
	assert.equal(overrideCount({}), 0);
	// A key left without a value is not an override.
	assert.equal(overrideCount({ text: undefined }), 0);
});

void test('Undo of an import puts back the exact snapshot, font info included', () => {
	const data: Backup = { slots: { text: { family: 'Lora', weight: 400, italic: false } }, scripts: ['latin'], fonts: { Lora: lora } };
	const before = structuredClone(data);
	const prev = takeSnapshot(data);
	applyBackup(data, parseBackup(serializeBackup({ slots: { mono: { family: 'Mine', weight: 400, italic: false } }, fonts: { Mine: mine }, forceFonts: true })));
	assert.ok(data.fonts.Mine);
	restoreSnapshot(data, prev);
	assert.deepEqual(data, before);
});

void test('Undo of Reset all puts back slots, languages, toggles and font info, and leaves Font sources alone', () => {
	const data = sample();
	const before = structuredClone(data);
	const prev = takeSnapshot(data);
	data.slots = {};
	restoreSnapshot(data, prev);
	assert.deepEqual(data, before);
	// The snapshot is a copy: later changes do not leak into it.
	data.slots.text!.family = 'Changed';
	assert.equal(prev.slots.text?.family, 'Lora');
});

void test('only the newest Undo works', () => {
	const undo = new LatestUndo();
	const reset = undo.next();
	assert.equal(reset(), true);
	const imported = undo.next();
	assert.equal(reset(), false);
	assert.equal(imported(), true);
	undo.next();
	assert.equal(imported(), false);
});

void test('export file names carry date and time and the import prefix', () => {
	const name = exportFileName(new Date(2026, 0, 5, 9, 7, 3, 4));
	assert.equal(name, 'font-tailor-settings-2026-01-05-09-07-03-004.json');
	assert.ok(name.startsWith(BACKUP_PREFIX));
	// Two exports in the same second get two names.
	assert.notEqual(exportFileName(new Date(2026, 0, 5, 9, 7, 3, 5)), name);
	// When the name is taken, export takes the next one instead of writing over the file.
	assert.equal(exportFileName(new Date(2026, 0, 5, 9, 7, 3, 4), 2), 'font-tailor-settings-2026-01-05-09-07-03-004-2.json');
	assert.equal(exportFileName(new Date(2026, 0, 5, 9, 7, 3, 4), 1), name);
});

void test('the toggles show the stored settings, including after an import', () => {
	assert.deepEqual(toggleValues({}), { matchXHeight: true, forceFonts: false });
	const data = sample();
	data.matchXHeight = undefined;
	data.forceFonts = undefined;
	applyBackup(data, parseBackup(serializeBackup(sample())));
	assert.deepEqual(toggleValues(data), { matchXHeight: false, forceFonts: true });
});

void test('Font sources are not exported, and sources in an older file are ignored', () => {
	const j = JSON.parse(serializeBackup(sample())) as { settings: Record<string, unknown> };
	assert.equal('sources' in j.settings, false);
	// A file from another device, as the first version of export wrote it, even with folders that would be refused.
	const old = file((x) => (x.settings.sources = { vaultFolders: ['..'], deviceFolders: ['C:\\Other\\Fonts'], systemFonts: false }));
	const data = sample();
	const local = structuredClone(data.sources);
	const b = parseBackup(old);
	assert.equal('sources' in b, false);
	applyBackup(data, b);
	assert.deepEqual(data.sources, local);
	// Undo leaves them alone too.
	const prev = takeSnapshot(data);
	data.sources = { vaultFolders: ['changed'], deviceFolders: [], systemFonts: true };
	restoreSnapshot(data, prev);
	assert.deepEqual(data.sources.vaultFolders, ['changed']);
});

void test('a font from a device folder must be in a folder under Font sources here', () => {
	const p = path.posix;
	const folder = (files: string[]) => parseBackup(serializeBackup({ slots: { text: { family: 'Dev', weight: 400, italic: false } }, fonts: { Dev: { ...mine, family: 'Dev', source: 'folder', origin: '/home/me/fonts', files: files.map((f) => ({ path: f, weight: 400, italic: false })) } } }));
	checkDeviceFiles(folder(['/home/me/fonts/Dev.ttf', '/home/me/fonts/sub/Dev-Bold.ttf']), ['/home/me/fonts'], p);
	checkDeviceFiles(folder(['/b/x.ttf']), ['/a', '/b'], p);
	for (const bad of ['/etc/passwd', '/home/me/fonts/../.ssh/id_rsa', '/home/me/fontsX/a.ttf', '/home/me/fonts', 'Dev.ttf']) {
		assert.throws(() => checkDeviceFiles(folder(['/home/me/fonts/ok.ttf', bad]), ['/home/me/fonts'], p), /not in a folder under Font sources/, bad);
	}
	// Windows paths, compared the way Windows does.
	checkDeviceFiles(folder(['c:\\fonts\\Dev.ttf']), ['C:\\Fonts'], path.win32);
	assert.throws(() => checkDeviceFiles(folder(['D:\\Fonts\\Dev.ttf']), ['C:\\Fonts'], path.win32), /not in a folder under Font sources/);
	// No folders, or no file system access (mobile): refused.
	assert.throws(() => checkDeviceFiles(folder(['/home/me/fonts/Dev.ttf']), [], p), /Font "Dev" uses/);
	assert.throws(() => checkDeviceFiles(folder(['/home/me/fonts/Dev.ttf']), ['/home/me/fonts'], null), /Font "Dev" uses/);
	// Without file system access (mobile), an installed font from another device is refused too.
	assert.throws(() => checkDeviceFiles({ slots: {}, fonts: { Sys: { ...lora, family: 'Sys', source: 'system' } } }, [], null), /Font "Sys" is installed on another device/);
	// Vault, Google and installed fonts are not read from device folders, so they pass.
	checkDeviceFiles(sample(), [], null);
	checkDeviceFiles({ slots: {}, fonts: { Sys: { ...lora, family: 'Sys', source: 'system', files: [{ path: '/etc/passwd', weight: 400, italic: false }] } } }, [], p);
});

void test('Import lists every JSON file, our exports first, each group newest first', () => {
	const f = (name: string, mtime: number) => ({ basename: name.replace(/\.[^.]*$/, ''), extension: name.split('.').pop()!, stat: { mtime } });
	const files = [f('notes.json', 50), f('font-tailor-settings-2026-01-01-00-00-00-000.json', 10), f('photo.png', 99), f('from-laptop.json', 70), f('font-tailor-settings-2026-02-01-00-00-00-000.json', 20), f('font-tailor-settings-old.md', 90)];
	assert.deepEqual(importCandidates(files).map((x) => `${x.basename}.${x.extension}`), [
		'font-tailor-settings-2026-02-01-00-00-00-000.json',
		'font-tailor-settings-2026-01-01-00-00-00-000.json',
		'from-laptop.json',
		'notes.json',
	]);
	// Someone else's JSON is offered, and refused on import without changes.
	assert.throws(() => parseBackup('{"name": "my-app", "version": 3}'), /not a Font Tailor settings file/);
});

void test('only one import runs at a time', () => {
	const flow = new OneAtATime();
	const done = flow.start();
	assert.ok(done);
	assert.equal(flow.start(), null);
	done();
	// Releasing again (cancel after an error) does not free a later run.
	const next = flow.start();
	assert.ok(next);
	done();
	assert.equal(flow.start(), null);
	next();
	assert.ok(flow.start());
});
