// Settings export and import as JSON. No Obsidian imports, so the test can run it in plain Node.
// Runtime imports keep .ts so node --experimental-strip-types can run the tests; type imports are erased.
import { SCRIPTS } from './scripts.ts';
import { SIZE_MAX, SIZE_MIN, SLOT_IDS, type FontInfo, type SlotId, type SlotValue, type SlotValues } from './slots.ts';

/** Marks the file as ours. */
export const BACKUP_FORMAT = 'font-tailor-settings';
/** Raise when the meaning of a field changes; older plugins then refuse the file instead of misreading it. */
export const BACKUP_VERSION = 1;

/**
 * The settings a backup holds. Downloaded files, imported file paths and the preview state stay out: they belong to the vault.
 * Font sources stay out too: their folders are paths on one device. Older files that still have `sources` import with it ignored.
 */
export interface Backup {
	slots: SlotValues;
	/** Unset means the default languages. */
	scripts?: string[];
	/** Font info of the families the slots use, so local fonts resolve before the catalog loads. */
	fonts: Record<string, FontInfo>;
	matchXHeight?: boolean;
	forceFonts?: boolean;
}

const OPTIONAL = ['scripts', 'matchXHeight', 'forceFonts'] as const;

/** Copies the backed-up part of the settings. Font info is kept only for families a slot uses. */
export function collectBackup(data: Backup): Backup {
	const used = new Set(Object.values(data.slots).map((v) => v?.family));
	const out: Backup = {
		slots: structuredClone(data.slots),
		fonts: Object.fromEntries(Object.entries(data.fonts).filter(([family]) => used.has(family)).map(([k, v]) => [k, structuredClone(v)])),
	};
	for (const k of OPTIONAL) if (data[k] !== undefined) Object.assign(out, { [k]: structuredClone(data[k]) });
	return out;
}

/** Everything Undo needs: the backed-up settings plus all stored font info, not only the fonts in use. */
export function takeSnapshot(data: Backup): Backup {
	return { ...collectBackup(data), fonts: structuredClone(data.fonts) };
}

/** Puts back a snapshot exactly, font info included (applyBackup only adds font info). */
export function restoreSnapshot(data: Backup, snap: Backup): void {
	applyBackup(data, snap);
	data.fonts = structuredClone(snap.fonts);
}

/** Exports are named by date and time, so a new export never replaces an older one. */
export const BACKUP_PREFIX = 'font-tailor-settings-';

/** Files Import offers: every JSON file, our own exports first, each group newest first. */
export function importCandidates<T extends { extension: string; basename: string; stat: { mtime: number } }>(files: T[]): T[] {
	const ours = (f: T) => (f.basename.startsWith(BACKUP_PREFIX) ? 0 : 1);
	return files.filter((f) => f.extension === 'json').sort((a, b) => ours(a) - ours(b) || b.stat.mtime - a.stat.mtime);
}

/** `n` > 1 adds "-n", for when a file with the plain name is already there. */
export function exportFileName(d: Date, n = 1): string {
	const p = (v: number, len = 2) => String(v).padStart(len, '0');
	// Milliseconds too, so two exports in the same second get two files.
	return `${BACKUP_PREFIX}${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}${n > 1 ? `-${n}` : ''}.json`;
}

export function serializeBackup(data: Backup): string {
	return JSON.stringify({ format: BACKUP_FORMAT, version: BACKUP_VERSION, settings: collectBackup(data) }, null, '\t') + '\n';
}

/** Reads and checks a backup file. Throws an Error with a message for the user; unknown fields are ignored. */
export function parseBackup(text: string): Backup {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		throw new Error('The file is not valid JSON.');
	}
	if (!isObj(raw) || raw.format !== BACKUP_FORMAT) throw new Error('This is not a Font Tailor settings file.');
	const version = raw.version;
	if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) throw new Error('The file has no valid format version.');
	if (version > BACKUP_VERSION) throw new Error('The file was made by a newer version of Font Tailor. Update the plugin first.');
	const s = obj(raw.settings, 'settings');

	const slots: SlotValues = {};
	for (const [id, v] of Object.entries(obj(s.slots, 'slots'))) {
		if (!(SLOT_IDS as string[]).includes(id)) fail(`Unknown slot "${id}".`);
		slots[id as SlotId] = slotValue(v, `slots.${id}`);
	}
	const fonts: Record<string, FontInfo> = {};
	for (const [family, v] of Object.entries(obj(s.fonts, 'fonts'))) {
		const info = fontInfo(v, `fonts.${family}`);
		if (info.family !== family) fail(`fonts.${family}.family does not match its key.`);
		fonts[family] = info;
	}
	for (const [id, v] of Object.entries(slots)) {
		if (v && !Object.prototype.hasOwnProperty.call(fonts, v.family)) fail(`slots.${id} uses "${v.family}", which is missing from fonts.`);
	}
	const out: Backup = { slots, fonts };
	if (s.scripts !== undefined) {
		const ids = strings(s.scripts, 'scripts');
		const bad = ids.find((id) => !SCRIPTS.some((x) => x.id === id));
		if (bad !== undefined) fail(`Unknown language "${bad}".`);
		if (!ids.length) fail('scripts must list at least one language.');
		out.scripts = ids;
	}
	if (s.matchXHeight !== undefined) out.matchXHeight = bool(s.matchXHeight, 'matchXHeight');
	if (s.forceFonts !== undefined) out.forceFonts = bool(s.forceFonts, 'forceFonts');
	return out;
}

/** Replaces the backed-up part of `data` with the backup. Font info of other families stays. */
export function applyBackup(data: Backup, backup: Backup): void {
	data.slots = structuredClone(backup.slots);
	data.fonts = { ...data.fonts, ...structuredClone(backup.fonts) };
	for (const k of OPTIONAL) {
		if (backup[k] === undefined) delete data[k];
		else Object.assign(data, { [k]: structuredClone(backup[k]) });
	}
}

function slotValue(v: unknown, at: string): SlotValue {
	const o = obj(v, at);
	const out: SlotValue = { family: familyName(o.family, `${at}.family`), weight: weight(o.weight, `${at}.weight`), italic: bool(o.italic, `${at}.italic`) };
	if (o.size !== undefined) {
		const size = num(o.size, `${at}.size`);
		if (size < SIZE_MIN || size > SIZE_MAX) fail(`${at}.size must be from ${SIZE_MIN} to ${SIZE_MAX}.`);
		out.size = size;
	}
	return out;
}

function fontInfo(v: unknown, at: string): FontInfo {
	const o = obj(v, at);
	const out: FontInfo = {
		family: familyName(o.family, `${at}.family`),
		category: str(o.category, `${at}.category`),
		subsets: strings(o.subsets, `${at}.subsets`),
		weights: list(o.weights, `${at}.weights`).map((w, i) => weight(w, `${at}.weights[${i}]`)),
		italics: list(o.italics, `${at}.italics`).map((w, i) => weight(w, `${at}.italics[${i}]`)),
	};
	if (o.source !== undefined) {
		if (o.source !== 'google' && o.source !== 'vault' && o.source !== 'folder' && o.source !== 'system') fail(`${at}.source is not a known source.`);
		out.source = o.source;
	}
	if (o.origin !== undefined) out.origin = str(o.origin, `${at}.origin`);
	if (o.files !== undefined) {
		out.files = list(o.files, `${at}.files`).map((f, i) => {
			const fo = obj(f, `${at}.files[${i}]`);
			const path = str(fo.path, `${at}.files[${i}].path`);
			// A vault font's file must stay inside the vault: no absolute path, no "..".
			if (out.source === 'vault' && /^([\\/]|[a-z]:)|(^|[\\/])\.\.([\\/]|$)/i.test(path)) fail(`${at}.files[${i}].path must be a path inside the vault.`);
			return { path, weight: weight(fo.weight, `${at}.files[${i}].weight`), italic: bool(fo.italic, `${at}.files[${i}].italic`) };
		});
	}
	if ((out.source === 'vault' || out.source === 'folder') && !out.files?.length) fail(`${at}.files must list the font files.`);
	if (o.unknownScripts !== undefined) out.unknownScripts = bool(o.unknownScripts, `${at}.unknownScripts`);
	return out;
}

/** Not blank, and not "__proto__", which a plain object would turn into its prototype. */
function familyName(v: unknown, at: string): string {
	const family = str(v, at);
	if (!family.trim()) fail(`${at} is empty.`);
	if (family === '__proto__') fail(`${at} is not a font name.`);
	return family;
}

/** Path functions of Node's `path` module; null on mobile, where there is no file system access. */
export type PathFns = { relative(from: string, to: string): string; isAbsolute(p: string): boolean } | null;

/**
 * Refuses a backup with a device-folder font whose files are outside the folders in Font sources on this device,
 * so a settings file cannot make the plugin read other files from disk. Without file system access (mobile),
 * any font that lives only on a device, from a folder or installed, is refused.
 */
export function checkDeviceFiles(backup: Backup, deviceFolders: string[], path: PathFns): void {
	for (const [family, info] of Object.entries(backup.fonts)) {
		if (!path && info.source === 'system') fail(`Font "${family}" is installed on another device. This device cannot use installed fonts.`);
		if (info.source !== 'folder') continue;
		for (const file of info.files ?? []) {
			const inside = !!path && deviceFolders.some((dir) => {
				const rel = path.relative(dir, file.path);
				return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
			});
			if (!inside) fail(`Font "${family}" uses "${file.path}", which is not in a folder under Font sources on this device. Add its folder there first.`);
		}
	}
}

/**
 * Checks the backup against the Font sources as they are now, then applies it; returns the snapshot for Undo.
 * Run inside the queued change, so a Font sources change queued before the import is already in place.
 */
export function importBackup(data: Backup, backup: Backup, deviceFolders: string[], path: PathFns): Backup {
	checkDeviceFiles(backup, deviceFolders, path);
	const prev = takeSnapshot(data);
	applyBackup(data, backup);
	return prev;
}

/** What the two toggles show: Match x-height is on unless turned off, Override theme fonts is off unless turned on. */
export function toggleValues(data: Pick<Backup, 'matchXHeight' | 'forceFonts'>): { matchXHeight: boolean; forceFonts: boolean } {
	return { matchXHeight: data.matchXHeight !== false, forceFonts: data.forceFonts === true };
}

function fail(message: string): never {
	throw new Error(message);
}

function isObj(v: unknown): v is Record<string, unknown> {
	return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function obj(v: unknown, at: string): Record<string, unknown> {
	return isObj(v) ? v : fail(`${at} is missing or is not an object.`);
}

function list(v: unknown, at: string): unknown[] {
	return Array.isArray(v) ? v : fail(`${at} must be a list.`);
}

function str(v: unknown, at: string): string {
	return typeof v === 'string' ? v : fail(`${at} must be text.`);
}

function strings(v: unknown, at: string): string[] {
	return list(v, at).map((x, i) => str(x, `${at}[${i}]`));
}

function num(v: unknown, at: string): number {
	return typeof v === 'number' && Number.isFinite(v) ? v : fail(`${at} must be a number.`);
}

function weight(v: unknown, at: string): number {
	const n = num(v, at);
	return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : fail(`${at} must be a whole number from 1 to 1000.`);
}

function bool(v: unknown, at: string): boolean {
	return typeof v === 'boolean' ? v : fail(`${at} must be true or false.`);
}
