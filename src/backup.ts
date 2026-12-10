// With the extension, so the tests can load this file in plain Node.
import { SCRIPTS } from './scripts.ts';
import { type FontInfo, type FontLookup, type LocalFile, SIZE_MAX, SIZE_MIN, SLOTS, SLOT_IDS, type SlotId, type SlotValue, type SlotValues, usedBy } from './slots.ts';

/** What a settings file restores. Downloads, font sources and preview state stay with the vault. */
export interface Backup {
	slots: SlotValues;
	/** Font entries of the families the slots use, so they apply before the catalog loads. */
	fonts: Record<string, FontInfo>;
	scripts: string[];
	matchXHeight: boolean;
	forceFonts: boolean;
}

const FORMAT = 1;
const SOURCES = ['google', 'vault', 'folder', 'system'];

/** The settings file text for the current slots; `info` supplies the font entries. Throws if one is missing, as import would refuse the file. */
export function backupText(b: Omit<Backup, 'fonts'>, info: FontLookup): string {
	const fonts: Record<string, FontInfo> = {};
	for (const family of usedBy(b.slots).keys()) {
		const f = info(family);
		if (!f) throw new Error(`details of font "${family}" are not available yet. Check the connection and try again`);
		fonts[family] = f;
	}
	return JSON.stringify({ fontTailor: FORMAT, ...b, fonts }, null, '\t');
}

/** Reads a settings file. Throws an Error whose message says what is wrong. */
export function parseBackup(text: string): Backup {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		throw new Error('the file is not valid JSON');
	}
	if (!isObject(raw) || !('fontTailor' in raw)) throw new Error('this is not a Font Tailor settings file');
	if (raw.fontTailor !== FORMAT) throw new Error(typeof raw.fontTailor === 'number' && raw.fontTailor > FORMAT ? 'the file is from a newer version of Font Tailor' : 'unknown settings file version');
	if (!isObject(raw.slots)) throw new Error('"slots" is missing');
	if (!isObject(raw.fonts)) throw new Error('"fonts" is missing');
	const slots: SlotValues = {};
	for (const [id, v] of Object.entries(raw.slots)) {
		if (!SLOT_IDS.includes(id as SlotId)) throw new Error(`unknown slot "${id}"`);
		slots[id as SlotId] = slotValue(v, SLOTS[id as SlotId].name);
	}
	const fonts: Record<string, FontInfo> = {};
	for (const [family, v] of Object.entries(raw.fonts)) fonts[family] = fontInfo(v, family);
	for (const family of usedBy(slots).keys()) if (!fonts[family]) throw new Error(`the entry for font "${family}" is missing`);
	const known = SCRIPTS.map((s) => s.id);
	if (!Array.isArray(raw.scripts) || !raw.scripts.length || !raw.scripts.every((s) => known.includes(s as string))) {
		throw new Error(`"scripts" must list one or more of: ${known.join(', ')}`);
	}
	if (typeof raw.matchXHeight !== 'boolean' || typeof raw.forceFonts !== 'boolean') throw new Error('"matchXHeight" and "forceFonts" must be true or false');
	return { slots, fonts, scripts: [...new Set(raw.scripts as string[])], matchXHeight: raw.matchXHeight, forceFonts: raw.forceFonts };
}

function slotValue(v: unknown, name: string): SlotValue {
	if (!isObject(v) || typeof v.family !== 'string' || !v.family || !isWeight(v.weight) || typeof v.italic !== 'boolean') {
		throw new Error(`${name} needs a font family, a weight and an italic flag`);
	}
	const out: SlotValue = { family: v.family, weight: v.weight, italic: v.italic };
	if (v.size === undefined) return out;
	if (typeof v.size !== 'number' || v.size < SIZE_MIN || v.size > SIZE_MAX) throw new Error(`${name} size must be between ${SIZE_MIN} and ${SIZE_MAX}`);
	return { ...out, size: v.size };
}

function fontInfo(v: unknown, family: string): FontInfo {
	const bad = new Error(`the entry for font "${family}" is damaged`);
	if (!isObject(v) || v.family !== family || typeof v.category !== 'string' || !strings(v.subsets) || !weights(v.weights) || !weights(v.italics)) throw bad;
	if (v.source !== undefined && !SOURCES.includes(v.source as string)) throw bad;
	if (v.origin !== undefined && typeof v.origin !== 'string') throw bad;
	if (v.files !== undefined && !(Array.isArray(v.files) && v.files.every(isLocalFile))) throw bad;
	// A vault or folder font is only its files.
	if ((v.source === 'vault' || v.source === 'folder') && !(v.files as unknown[] | undefined)?.length) throw bad;
	// Vault paths stay inside the vault.
	if (v.source === 'vault' && (v.files as LocalFile[]).some((f) => /^([\\/]|[a-z]:)|(^|[\\/])\.\.([\\/]|$)/i.test(f.path))) throw bad;
	const out: FontInfo = { family, category: v.category, subsets: v.subsets, weights: v.weights, italics: v.italics };
	if (v.source !== undefined) out.source = v.source as FontInfo['source'];
	if (v.origin !== undefined) out.origin = v.origin;
	if (v.files !== undefined) out.files = v.files.map((f: LocalFile) => ({ path: f.path, weight: f.weight, italic: f.italic }));
	return out;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isWeight = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 1000;
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const weights = (v: unknown): v is number[] => Array.isArray(v) && v.every(isWeight);
const isLocalFile = (f: unknown): f is LocalFile => isObject(f) && typeof f.path === 'string' && isWeight(f.weight) && typeof f.italic === 'boolean';

/** Settings an import replaces. Unset languages and toggles mean the defaults. */
export interface Restorable {
	slots: SlotValues;
	fonts: Record<string, FontInfo>;
	scripts?: string[];
	matchXHeight?: boolean;
	forceFonts?: boolean;
}

/**
 * Undo of an import. Slots and fonts always go back: a slot change posts its own notice, which hides
 * the import's Undo. Languages and toggles change without a notice, so one changed since the import stays.
 */
export function undoImport(data: Restorable, prev: Restorable, imported: Restorable): void {
	data.slots = prev.slots;
	data.fonts = prev.fonts;
	if (JSON.stringify(data.scripts) === JSON.stringify(imported.scripts)) data.scripts = prev.scripts;
	if (data.matchXHeight === imported.matchXHeight) data.matchXHeight = prev.matchXHeight;
	if (data.forceFonts === imported.forceFonts) data.forceFonts = prev.forceFonts;
}

/** Wraps fn so a call made while an earlier one runs does nothing, like a double click on Export. */
export function oneAtATime(fn: () => Promise<void>): () => Promise<void> {
	let busy = false;
	return async () => {
		if (busy) return;
		busy = true;
		try {
			await fn();
		} finally {
			busy = false;
		}
	};
}
