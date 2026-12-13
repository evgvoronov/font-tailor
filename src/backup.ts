// Settings export and import as JSON. No Obsidian imports, so the test can run it in plain Node.
// Runtime imports keep .ts so node --experimental-strip-types can run the tests; type imports are erased.
import { type Changes, nothingChanged } from './changes.ts';
import { SCRIPTS } from './scripts.ts';
import { SIZE_MAX, SIZE_MIN, SLOT_IDS, type FontInfo, type LocalFile, type SlotId, type SlotValue, type SlotValues } from './slots.ts';

/** Marks the file as ours. */
export const BACKUP_FORMAT = 'font-tailor-settings';
/** Raise when the meaning of a field changes; older plugins then refuse the file instead of misreading it. */
export const BACKUP_VERSION = 1;

/**
 * The settings a backup holds. Downloaded files, imported file paths and the preview state stay out: they belong to the vault.
 * Font sources stay out too: they are in the plugin settings, which sync with the vault, but their device folders are
 * paths that exist only on some devices. Older files that still have `sources` import with it ignored.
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
	// The import mark belongs to this vault's settings, not to the file: the next import sets it again.
	for (const f of Object.values(out.fonts)) delete f.imported;
	for (const k of OPTIONAL) if (data[k] !== undefined) Object.assign(out, { [k]: structuredClone(data[k]) });
	return out;
}

/** Everything Undo needs: the backed-up settings plus all stored font info, not only the fonts in use. */
export function takeSnapshot(data: Backup): Backup {
	// All stored font info, import marks included, so Undo puts them back too.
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

/**
 * The export text, taken once every change started before it has finished (saved or rolled back). It is checked
 * the way Import checks a file, Font sources included, so the export never writes a file Import would refuse.
 */
export async function exportText(idle: () => Promise<void>, data: () => Backup, folders: () => FontFolders, path: PathFns): Promise<string> {
	await idle();
	const text = serializeBackup(data());
	checkFontFiles(parseBackup(text), folders(), path);
	return text;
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

/** Replaces the backed-up part of `data` with the backup. Font info of other families stays. Vault and folder fonts from the file are marked as imported. */
export function applyBackup(data: Backup, backup: Backup): void {
	data.slots = structuredClone(backup.slots);
	const fonts = structuredClone(backup.fonts);
	for (const f of Object.values(fonts)) {
		if (f.source === 'vault' || f.source === 'folder') f.imported = true;
		else delete f.imported;
	}
	data.fonts = { ...data.fonts, ...fonts };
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

/**
 * Node's path functions, plus `realpath`, which resolves symlinks and junctions (and on Windows the real
 * letter case) and throws for a missing file. Null on mobile, where there is no file system access.
 */
/** `vaultRoot` is the vault folder on disk, or null when the vault is not a plain folder there. */
export type PathFns = { relative(from: string, to: string): string; isAbsolute(p: string): boolean; realpath(p: string): string; vaultRoot: string | null } | null;

/** The Font sources folders the import checks against: vault folders relative to the vault root, device folders absolute. */
export interface FontFolders {
	vaultFolders: string[];
	deviceFolders: string[];
}

/**
 * Refuses a backup with a font whose files are outside the folders in Font sources here, so a settings file
 * cannot make the plugin read other files. A vault font must be inside one of the vault folders; on desktop also
 * with symlinks and junctions resolved, even when the file itself does not exist yet. A device-folder
 * font must exist and, with symlinks and junctions resolved, be inside one of the device folders. Without file
 * system access (mobile), any font that lives only on a device, from a folder or installed, is refused.
 */
export function checkFontFiles(backup: Backup, folders: FontFolders, path: PathFns): void {
	const vault = folders.vaultFolders.map(vaultParts).filter((p): p is string[] => !!p?.length);
	// Folders that do not exist on this device cannot hold a file.
	const device = path ? folders.deviceFolders.flatMap((dir) => {
		try {
			return [path.realpath(dir)];
		} catch {
			return [];
		}
	}) : [];
	// Canonical vault folders: only on desktop, where a folder inside the vault can link out of it.
	const root = path?.vaultRoot;
	const vaultReal = path && root ? vault.map((dir) => canonical(path, root, dir)) : [];
	const outside = (family: string, file: string): never => fail(`Font "${family}" uses "${file}", which is not in a folder under Font sources on this device. Add its folder there first.`);
	for (const [family, info] of Object.entries(backup.fonts)) {
		if (!path && info.source === 'system') fail(`Font "${family}" is installed on another device. This device cannot use installed fonts.`);
		for (const file of info.files ?? []) {
			if (info.source === 'vault') {
				const parts = vaultParts(file.path);
				if (!parts || !vault.some((dir) => parts.length > dir.length && dir.every((d, i) => d === parts[i]))) return outside(family, file.path);
				if (path && root) {
					const real = canonical(path, root, parts);
					if (!vaultReal.some((dir) => within(path, dir, real))) outside(family, file.path);
				}
			} else if (info.source === 'folder') {
				if (!path) return outside(family, file.path);
				let real: string;
				try {
					real = path.realpath(file.path);
				} catch {
					fail(`Font "${family}" uses "${file.path}", which is not on this device.`);
				}
				if (!device.some((dir) => within(path, dir, real))) outside(family, file.path);
			}
		}
	}
}

/**
 * Reads the files of a vault or folder font with `read`, or returns null without reading any. A font set up on this
 * device is always read, even from a folder no longer under Font sources. A font from an imported settings file is
 * read only while every file is inside the Font sources as they are now, checked like Import does, links resolved again.
 */
export function readLocalFont<T>(info: FontInfo, folders: FontFolders, path: PathFns, read: (file: LocalFile) => T): T[] | null {
	if (info.imported) {
		try {
			checkFontFiles({ slots: {}, fonts: { [info.family]: info } }, folders, path);
		} catch {
			return null;
		}
	}
	return (info.files ?? []).map(read);
}

/** True when `file` is below `dir`, both canonical. Outside only when the first segment is "..": a name like "..font.ttf" is inside. */
function within(path: NonNullable<PathFns>, dir: string, file: string): boolean {
	const rel = path.relative(dir, file);
	return !!rel && !/^\.\.(?:[\\/]|$)/.test(rel) && !path.isAbsolute(rel);
}

/**
 * A vault path on disk with symlinks and junctions resolved: the deepest part that exists is resolved and the
 * missing rest appended, so a file that is not there yet still counts where its folders lead.
 */
function canonical(path: NonNullable<PathFns>, root: string, parts: string[]): string {
	for (let n = parts.length; n >= 0; n--) {
		try {
			return [path.realpath([root, ...parts.slice(0, n)].join('/')), ...parts.slice(n)].join('/');
		} catch {
			// This part does not exist: try its parent.
		}
	}
	// The vault root itself is unreadable: nothing can be inside it.
	return '';
}

/** A vault path as its folder names, with "." and ".." resolved; null when it leaves the vault root. */
function vaultParts(p: string): string[] | null {
	const out: string[] = [];
	for (const part of p.split(/[\\/]+/)) {
		if (part === '' || part === '.') continue;
		if (part !== '..') out.push(part);
		else if (!out.pop()) return null;
	}
	return out;
}

/**
 * Checks the backup against the Font sources as they are now, then applies it; returns the snapshot for Undo.
 * Run inside the queued change, so a Font sources change queued before the import is already in place.
 */
export function importBackup(data: Backup, backup: Backup, folders: FontFolders, path: PathFns): Backup {
	checkFontFiles(backup, folders, path);
	const prev = takeSnapshot(data);
	applyBackup(data, backup);
	return prev;
}

/**
 * Import as one queued change: checks and applies the backup, then saves. Returns the snapshot for Undo and the
 * Undo generation. Font sources are read when the change runs.
 */
export function runImport<D extends Backup>(changes: Changes<D>, data: () => D, backup: Backup, folders: () => FontFolders, path: PathFns): Promise<{ prev: Backup; live: () => boolean }> {
	return changes.run((live) => ({ prev: importBackup(data(), backup, folders(), path), live }));
}

/** The notice for a failed import; it says nothing changed only when everything was put back. */
export function importFailure(file: string, e: unknown): string {
	return `Could not import "${file}". ${e instanceof Error ? e.message : String(e)}${nothingChanged(e)}`;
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
