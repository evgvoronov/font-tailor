// Slot tree, the fallback chain, and which fonts are in use or downloaded. No Obsidian imports, so the test can run it in plain Node.

export type SlotId =
	| 'text' | 'text.italic' | 'text.bold' | 'text.boldItalic'
	| 'headings' | 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
	| 'interface'
	| 'mono' | 'mono.inline' | 'mono.block';

/** A slot lists at most this many fonts, the first one included. */
export const MAX_STACK = 5;

export interface SlotValue {
	family: string;
	weight: number;
	italic: boolean;
	/** Manual size factor, SIZE_MIN to SIZE_MAX. Unset means Auto. */
	size?: number;
	/** Fonts tried in order when `family` is not on this device. Absent for a single-font slot. */
	fallbacks?: string[];
}

/** The slot's fonts in order. */
export function stackOf(v: SlotValue): string[] {
	return v.fallbacks?.length ? [v.family, ...v.fallbacks] : [v.family];
}

/**
 * The slot with its stack reordered: the font at `index` moves up or down one place, or is removed. Weight,
 * italic and size stay as they are, so a move and a move back give the original slot. Null when the move
 * does nothing or would leave the slot without a font.
 */
export function restack(v: SlotValue, act: 'up' | 'down' | 'remove', index: number): SlotValue | null {
	const stack = stackOf(v);
	const family = stack[index];
	const to = act === 'up' ? index - 1 : act === 'down' ? index + 1 : -1;
	if (!family || (act !== 'remove' && (to < 0 || to >= stack.length))) return null;
	const next = [...stack];
	next.splice(index, 1);
	if (act !== 'remove') next.splice(to, 0, family);
	const [first, ...fallbacks] = next;
	if (!first) return null;
	return { family: first, weight: v.weight, italic: v.italic, ...(fallbacks.length ? { fallbacks } : {}), ...(v.size === undefined ? {} : { size: v.size }) };
}

export const SIZE_MIN = 0.8;
export const SIZE_MAX = 1.3;

export type SlotValues = Partial<Record<SlotId, SlotValue>>;

/** Which Obsidian font a slot falls back to when nothing up its chain is set. */
export type Role = 'text' | 'interface' | 'mono';

interface SlotDef {
	name: string;
	desc?: string;
	parent?: SlotId;
	role?: Role;
	/** Style the slot adds to what it inherits. */
	own?: { weight?: number; italic?: boolean };
}

export const SLOTS: Record<SlotId, SlotDef> = {
	text: { name: 'Text', desc: 'Notes in editing and reading view', role: 'text' },
	'text.italic': { name: 'Italic', desc: '*emphasis*', parent: 'text', own: { italic: true } },
	'text.bold': { name: 'Bold', desc: '**strong**', parent: 'text', own: { weight: 700 } },
	'text.boldItalic': { name: 'Bold italic', desc: '***both***', parent: 'text' }, // parent picked at runtime
	headings: { name: 'Headings', desc: 'All heading levels', parent: 'text', own: { weight: 700 } },
	h1: { name: 'H1', parent: 'headings' },
	h2: { name: 'H2', parent: 'headings' },
	h3: { name: 'H3', parent: 'headings' },
	h4: { name: 'H4', parent: 'headings' },
	h5: { name: 'H5', parent: 'headings' },
	h6: { name: 'H6', parent: 'headings' },
	interface: { name: 'Interface', desc: 'Menus, sidebars, tabs, this settings window', role: 'interface' },
	mono: { name: 'Monospace', desc: 'Code, frontmatter, tables in source mode', role: 'mono' },
	'mono.inline': { name: 'Inline code', desc: '`code` inside a paragraph', parent: 'mono' },
	'mono.block': { name: 'Code blocks', desc: 'Fenced ``` blocks', parent: 'mono' },
};

export const SLOT_IDS = Object.keys(SLOTS) as SlotId[];

export const AREAS: { id: SlotId; kids: SlotId[]; summary?: string }[] = [
	{ id: 'text', kids: ['text.italic', 'text.bold', 'text.boldItalic'], summary: 'Italic, bold, bold italic' },
	{ id: 'headings', kids: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'], summary: 'Each level H1 to H6' },
	{ id: 'interface', kids: [] },
	{ id: 'mono', kids: ['mono.inline', 'mono.block'], summary: 'Inline code, code blocks' },
];

/** Where a font comes from. Google fonts are downloaded; the rest are used where they are. */
export type Source = 'google' | 'vault' | 'folder' | 'system';

/** One face of a local font: a vault path (vault) or an absolute path (folder). */
export interface LocalFile {
	path: string;
	weight: number;
	italic: boolean;
}

/** What the catalog knows about a family. */
export interface FontInfo {
	family: string;
	category: string;
	subsets: string[];
	weights: number[];
	/** Weights that have a true italic. */
	italics: number[];
	/** Unset means Google. */
	source?: Source;
	/** The configured vault or device folder a local font was found in. */
	origin?: string;
	files?: LocalFile[];
	/** WOFF2 files whose scripts could not be read yet. */
	unknownScripts?: boolean;
}

export type FontLookup = (family: string) => FontInfo | undefined;

/** Can this family be drawn on this device right now? `slot` is the slot whose stack is being tried. */
export type Available = (family: string, slot: SlotId) => boolean;

/** What this device can draw right now, per source. */
export interface Device {
	/** Google: the family's files are on disk. */
	downloaded(family: string): boolean;
	/** Vault or folder: every file of the family could be read and loaded here. */
	readable(family: string): boolean;
	/** System: the family draws text here. */
	installed(family: string): boolean;
}

export function availability(info: FontLookup, device: Device): Available {
	return (family) => {
		const source = info(family)?.source ?? 'google';
		return source === 'google' ? device.downloaded(family) : source === 'system' ? device.installed(family) : device.readable(family);
	};
}

export interface Resolved {
	/** null means Obsidian's own font. */
	family: string | null;
	weight: number;
	italic: boolean;
	/** Slot that supplied the family, or null. */
	from: SlotId | null;
	role: Role;
	/** Weight the chain asked for before snapping to the family's weights. */
	wantWeight: number;
}

export function parentOf(values: SlotValues, id: SlotId): SlotId | null {
	if (id === 'text.boldItalic') {
		if (values['text.bold']) return 'text.bold';
		if (values['text.italic']) return 'text.italic';
		return 'text';
	}
	return SLOTS[id].parent ?? null;
}

function ownOf(values: SlotValues, id: SlotId): { weight?: number; italic?: boolean } {
	if (id === 'text.boldItalic') {
		const p = parentOf(values, id);
		return p === 'text.bold' ? { italic: true } : p === 'text.italic' ? { weight: 700 } : { weight: 700, italic: true };
	}
	return SLOTS[id].own ?? {};
}

export function slotRole(id: SlotId): Role {
	let s = id;
	for (let p = SLOTS[s].parent; p; p = SLOTS[s].parent) s = p;
	return SLOTS[s].role ?? 'text';
}

export function nearestWeight(weights: number[], want: number): number {
	return weights.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a), weights[0] ?? want);
}

/**
 * What a slot draws. A set slot applies the first font of its stack that `available` accepts, and only that
 * family goes into the CSS; a fallback's weight is snapped to its own weights. When the device can draw none
 * of them the slot keeps its first font, so a failed detection never takes a font out of the CSS. An empty
 * slot inherits its parent chain, down to Obsidian's own font.
 */
export function resolve(values: SlotValues, id: SlotId, info: FontLookup = () => undefined, available: Available = () => true): Resolved {
	const role = slotRole(id);
	const v = values[id];
	if (v) {
		const applied = stackOf(v).find((f) => available(f, id)) ?? v.family;
		const font = applied === v.family ? undefined : info(applied);
		return { family: applied, weight: font ? nearestWeight(font.weights, v.weight) : v.weight, italic: v.italic, from: id, role, wantWeight: v.weight };
	}
	const p = parentOf(values, id);
	const own = ownOf(values, id);
	const base = p ? resolve(values, p, info, available) : { family: null, weight: 400, italic: false, from: null };
	const want = own.weight ?? base.weight;
	const font = base.family ? info(base.family) : undefined;
	return {
		family: base.family,
		weight: font ? nearestWeight(font.weights, want) : want,
		italic: own.italic ?? base.italic,
		from: base.from,
		role,
		wantWeight: want,
	};
}

/**
 * Every font the slots ask for and the styles it needs, whether or not it is on this device. Downloads use
 * this, so a font that is not here yet is still fetched. A set slot contributes every font of its stack at
 * the slot's weight and italic; an empty slot contributes every font of the stack it inherits, at the style
 * that font would get here if it were the one drawn.
 */
export function neededStyles(values: SlotValues, info: FontLookup): Map<string, { weight: number; italic: boolean }[]> {
	const needed = new Map<string, { weight: number; italic: boolean }[]>();
	const add = (family: string, weight: number, italic: boolean) => {
		const font = info(family);
		if (!font) return;
		const w = nearestWeight(font.weights, weight);
		// No true italic at this weight: ask for the upright and let the browser slant it.
		const style = { weight: w, italic: italic && font.italics.includes(w) };
		const styles = needed.get(family) ?? [];
		if (!styles.some((s) => s.weight === style.weight && s.italic === style.italic)) styles.push(style);
		needed.set(family, styles);
	};
	for (const id of SLOT_IDS) {
		const v = values[id];
		if (v) {
			for (const family of stackOf(v)) add(family, v.weight, v.italic);
			continue;
		}
		const r = resolve(values, id, info);
		const from = r.from ? values[r.from] : undefined;
		for (const family of from ? stackOf(from) : []) {
			// Which font of the stack is drawn depends on the device, and the style can differ with it, since
			// each font snaps the weight to its own. Ask for the style this font gets when it is the one drawn.
			const drawn = resolve(values, id, info, (f) => f === family);
			if (drawn.family === family) add(family, drawn.weight, drawn.italic);
			else add(family, r.weight, r.italic);
		}
	}
	return needed;
}

/** Does `slot` decide the font of text that belongs to `target`? Walks up until a set slot stops the chain. */
export function controls(values: SlotValues, slot: SlotId, target: SlotId): boolean {
	for (let s: SlotId | null = target; s; s = parentOf(values, s)) {
		if (s === slot) return true;
		if (values[s]) return false;
	}
	return false;
}

const WEIGHT_NAME: Record<number, string> = {
	100: 'Thin', 200: 'Extralight', 300: 'Light', 400: 'Regular', 500: 'Medium',
	600: 'Semibold', 700: 'Bold', 800: 'Extrabold', 900: 'Black',
};

export function weightName(w: number): string {
	return WEIGHT_NAME[w] ?? String(w);
}

export function styleName(weight: number, italic: boolean): string {
	if (!italic) return weightName(weight);
	return weight === 400 ? 'Italic' : `${weightName(weight)} italic`;
}

/** A style the family cannot draw, so the browser fakes it. Shown so the user knows why it looks off. */
export function fakeNote(r: Resolved, info: FontLookup): string {
	const font = r.family ? info(r.family) : undefined;
	if (!font) return '';
	if (r.italic && !font.italics.length) return 'slanted, no true italic';
	if (r.italic && !font.italics.includes(r.weight)) return `no ${r.weight} italic`;
	if (r.wantWeight > r.weight + 100) return `no ${r.wantWeight} weight`;
	return '';
}

// ---------- Which fonts the slots use and what is downloaded ----------

/** What is on disk for a Google family; the same shape as FamilyFiles in fonts.ts. */
export interface Downloaded {
	tuples: string[];
	scripts: string[];
}

/** Family to the set slots that list it, in slot order. Every font of a stack counts, so a fallback is in use too. Slots that only inherit a font are left out. */
export function usedBy(values: SlotValues): Map<string, SlotId[]> {
	const used = new Map<string, SlotId[]>();
	for (const id of SLOT_IDS) {
		const v = values[id];
		if (!v) continue;
		for (const family of new Set(stackOf(v))) used.set(family, [...(used.get(family) ?? []), id]);
	}
	return used;
}

/** "In use: Text, Italic". */
export function inUseLabel(slots: SlotId[]): string {
	return `In use: ${slots.map((s) => SLOTS[s].name).join(', ')}`;
}

/** Full when every weight and italic of the family is on disk. */
export function downloadState(files: Downloaded | undefined, font: FontInfo): 'full' | 'partial' | null {
	if (!files?.tuples.length) return null;
	return files.tuples.length < font.weights.length + font.italics.length ? 'partial' : 'full';
}

/** Style names of "ital,wght" tuples, uprights first, by weight. */
export function tupleStyles(tuples: string[]): string[] {
	return tuples
		.map((t) => t.split(',').map(Number) as [number, number])
		.sort((a, b) => a[0] - b[0] || a[1] - b[1])
		.map(([i, w]) => styleName(w, i === 1));
}

/** Fonts in use first; the order within each group stays. */
export function usedFirst<T>(list: T[], used: (item: T) => boolean): T[] {
	return [...list.filter(used), ...list.filter((x) => !used(x))];
}

export function formatSize(bytes: number): string {
	return bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
}

// ---------- Size: matching x-height of mixed fonts, or a manual factor ----------

/** Slots drawn inside a line of Text, so their font sits next to Text's. */
const INLINE: SlotId[] = ['text.italic', 'text.bold', 'text.boldItalic', 'mono.inline'];

/** Manual size of a slot: its own, or that of the slot it takes its font from. Undefined means Auto. */
export function slotSize(values: SlotValues, id: SlotId, info: FontLookup = () => undefined, available: Available = () => true): number | undefined {
	const from = resolve(values, id, info, available).from;
	return from ? values[from]?.size : undefined;
}

/**
 * font-size-adjust per slot. `ratio` gives a font's x-height / font-size, undefined until measured.
 * Manual size: the font's own ratio times the size, so it grows by exactly that factor.
 * Auto, inline slots only: as tall as the Text around it (Text's own size included), and with `match`
 * a different family gets Text's x-height. Block slots on Auto are left alone.
 */
export function sizeAdjust(values: SlotValues, info: FontLookup, ratio: (r: Resolved) => number | undefined, match: boolean, available: Available = () => true): Partial<Record<SlotId, number>> {
	const text = resolve(values, 'text', info, available);
	const textSize = slotSize(values, 'text', info, available) ?? 1;
	const times = (r: number | undefined, f: number) => (r === undefined ? undefined : Math.round(r * f * 1000) / 1000);
	const out: Partial<Record<SlotId, number>> = {};
	for (const id of SLOT_IDS) {
		const r = resolve(values, id, info, available);
		if (!r.family) continue;
		const size = slotSize(values, id, info, available);
		let a: number | undefined;
		if (size !== undefined) a = times(ratio(r), size);
		else if (INLINE.includes(id)) {
			if (match && r.family !== text.family) a = times(ratio(text), textSize);
			else if (textSize !== 1) a = times(ratio(r), textSize);
		}
		if (a) out[id] = a;
	}
	return out;
}

/** Shown in settings and once per session when Chromium (installers 1.7.4 and older) drops font-size-adjust. */
export const OLD_INSTALLER = 'Your Obsidian installer is too old: matching x-height and the Size slider will not work. Download the latest installer from obsidian.md/download and reinstall Obsidian.';

/**
 * Whether this window's Chromium applies font-size-adjust (127 and later). `css` is the window's CSS object.
 * Uses the two-argument CSS.supports, the oldest form. Without the API it says yes, so nobody gets a false warning.
 */
export function sizeAdjustSupported(css: { supports?: (property: string, value: string) => boolean } | undefined): boolean {
	try {
		return typeof css?.supports !== 'function' || css.supports('font-size-adjust', 'none');
	} catch {
		return true;
	}
}

/**
 * Slots as any version saved them. 1.0 had no size; 1.2 had no fallback stack. Each slot is rebuilt from its
 * cleaned stack (trimmed, no blanks, no duplicates, at most MAX_STACK), and a size outside the slider's range
 * is dropped. A slot whose family is not a usable string goes.
 */
export function loadSlots(saved: SlotValues | undefined): SlotValues {
	const out: SlotValues = {};
	for (const [id, v] of Object.entries(saved ?? {}) as [SlotId, SlotValue][]) {
		if (!v || typeof v !== 'object' || typeof v.family !== 'string' || !v.family.trim()) continue;
		const seen = new Set<string>();
		const stack: string[] = [];
		for (const name of [v.family, ...(Array.isArray(v.fallbacks) ? v.fallbacks : [])]) {
			if (typeof name !== 'string' || stack.length >= MAX_STACK) continue;
			const clean = name.trim();
			if (!clean || seen.has(clean)) continue;
			seen.add(clean);
			stack.push(clean);
		}
		const [family, ...fallbacks] = stack;
		if (!family) continue;
		const size = v.size;
		out[id] = {
			family,
			weight: v.weight,
			italic: v.italic,
			...(fallbacks.length ? { fallbacks } : {}),
			...(typeof size === 'number' && size >= SIZE_MIN && size <= SIZE_MAX ? { size } : {}),
		};
	}
	return out;
}

/** x-height / font-size from the width of a `100ex` box at `fontPx`, rounded to 3 places. Null when it cannot be measured. */
export function exRatio(width100ex: number, fontPx: number): number | null {
	const r = width100ex / 100 / fontPx;
	return r > 0 && r < 2 ? Math.round(r * 1000) / 1000 : null;
}
