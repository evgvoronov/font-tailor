import { type App, ButtonComponent, DropdownComponent, Modal, SliderComponent, ToggleComponent, setIcon, setTooltip } from 'obsidian';
import { tuple } from './fonts';
import type FontTailorPlugin from './main';
import { keepsBlock, missingScripts, scriptsOf } from './scripts';
import { deviceOnly, sourceLabel } from './sources';
import { type FontInfo, MAX_STACK, SIZE_MAX, SIZE_MIN, SLOTS, type SlotId, type SlotValue, downloadState, formatSize, inUseLabel, nearestWeight, parentOf, resolve, restack, sizeAdjustSupported, slotRole, stackOf, styleName, tupleStyles, usedBy, usedFirst, weightName } from './slots';

const CATS: [string, string][] = [['all', 'All'], ['mine', 'My fonts'], ['downloaded', 'Downloaded'], ['serif', 'Serif'], ['sans', 'Sans'], ['mono', 'Mono'], ['display', 'Display'], ['hand', 'Handwriting']];
const CAT_LABEL: Record<string, string> = Object.fromEntries(CATS);
const PAGE = 60;

export class FontPicker extends Modal {
	private cat: string;
	private onlyMine = true;
	private query = '';
	private sample = '';
	private sel: FontInfo | null = null;
	private selFamily: string | null;
	private weight: number;
	private italic: boolean;
	/** Manual size factor; undefined is Auto. */
	private size: number | undefined;
	/** The size slider was used, so the slot shows the picker's choice live until the picker closes. */
	private drafting = false;
	private fonts: FontInfo[] = [];
	private list: FontInfo[] = [];
	private rows = new Map<HTMLElement, FontInfo>();
	private shown = 0;
	private listEl!: HTMLElement;
	private catsEl!: HTMLElement;
	private styleEl!: HTMLElement;
	private headText!: HTMLElement;
	private stackEl!: HTMLElement;
	private searchEl!: HTMLInputElement;
	/** Stops the picker redrawing on plugin changes. */
	private unsubscribe: (() => void) | null = null;
	/** Per row of the stack strip: move up, move down, remove. */
	private stackBtns: HTMLButtonElement[][] = [];
	private fallbackBtn!: ButtonComponent;
	private applyBtn!: ButtonComponent;
	private sampleEl!: HTMLTextAreaElement;
	private rowObserver: IntersectionObserver | null = null;
	private catalogFailed = false;
	private sourceFilter = '';
	private sourceDrop!: DropdownComponent;
	private sizes = new Map<string, number>();
	/** Family to the labels of every source that has it. */
	private sourcesOf = new Map<string, string[]>();
	private mineToggle!: ToggleComponent;
	/** Family to the slots that chose it. */
	private used = new Map<string, SlotId[]>();
	private moreObserver: IntersectionObserver | null = null;

	constructor(app: App, private plugin: FontTailorPlugin, private slot: SlotId) {
		super(app);
		const { slots } = plugin.data;
		const r = resolve(slots, slot, plugin.info, plugin.available);
		this.selFamily = slots[slot]?.family ?? r.family;
		this.weight = r.weight;
		this.italic = r.italic;
		this.size = slots[slot]?.size;
		this.cat = slotRole(slot) === 'mono' ? 'mono' : 'all';
	}

	onOpen(): void {
		const { slots } = this.plugin.data;
		const name = SLOTS[this.slot].name;
		const cur = slots[this.slot];
		const p = parentOf(slots, this.slot);
		this.modalEl.addClass('ft-picker');
		const el = this.contentEl;

		const head = el.createDiv('ft-picker-head');
		head.createEl('h2', { text: `Font for ${name}` });
		this.headText = head.createEl('p');
		this.renderHead();
		this.stackEl = el.createDiv({ cls: 'ft-stack', attr: { role: 'list', 'aria-label': `Font stack for ${name}, in order` } });
		this.renderStack();

		const tools = el.createDiv('ft-picker-tools');
		const search = tools.createEl('input', { type: 'search', attr: { 'aria-label': 'Search fonts', placeholder: 'Search fonts', autocomplete: 'off' } });
		search.addEventListener('input', () => {
			this.query = search.value;
			this.renderList();
		});
		search.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				this.apply();
			}
		});
		const toolRow = tools.createDiv('ft-tool-row');
		this.catsEl = toolRow.createDiv({ cls: 'ft-chips', attr: { role: 'group', 'aria-label': 'Category' } });
		this.sourceDrop = new DropdownComponent(toolRow).onChange((v) => {
			this.sourceFilter = v;
			this.renderList();
		});
		this.sourceDrop.selectEl.addClass('ft-source-filter');
		this.sourceDrop.selectEl.setAttr('aria-label', 'Source');
		const toggleLabel = toolRow.createEl('label', { cls: 'ft-toggle', text: 'Supports my languages' });
		this.mineToggle = new ToggleComponent(toggleLabel).setValue(this.onlyMine).setTooltip(scriptsOf(this.plugin.scripts).map((s) => s.name).join(', ')).onChange((v) => {
			this.onlyMine = v;
			this.renderList();
		});
		this.sampleEl = tools.createEl('textarea', { attr: { 'aria-label': 'Sample text', rows: '2', spellcheck: 'false' } });
		this.sampleEl.value = this.defaultSample();
		this.sampleEl.addEventListener('input', () => {
			this.sample = this.sampleEl.value.trim() ? this.sampleEl.value : '';
			this.refreshRows();
		});

		this.listEl = el.createDiv({ cls: 'ft-font-list', attr: { role: 'listbox', 'aria-label': 'Fonts' } });
		this.listEl.createDiv({ cls: 'ft-list-empty', text: 'Loading the font list…' });

		const foot = el.createDiv('ft-picker-foot');
		this.styleEl = foot.createDiv('ft-style-row');
		const actions = foot.createDiv('ft-foot-actions');
		if (cur) {
			actions.createEl('button', { cls: 'ft-linkish', text: `Clear, use ${p ? SLOTS[p].name : 'Obsidian default'}` }).addEventListener('click', () => {
				this.close();
				void this.plugin.changeSlots((s) => delete s[this.slot], `${name} cleared`);
			});
		}
		actions.createSpan('ft-spacer');
		new ButtonComponent(actions).setButtonText('Cancel').onClick(() => this.close());
		this.fallbackBtn = new ButtonComponent(actions).setButtonText('Add as fallback').onClick(() => this.addFallback());
		this.applyBtn = new ButtonComponent(actions).setCta().setButtonText('Use font').onClick(() => this.apply());

		this.scope.register([], 'ArrowDown', (e) => this.move(e, 1));
		this.scope.register([], 'ArrowUp', (e) => this.move(e, -1));

		this.rowObserver = new IntersectionObserver((entries) => {
			for (const e of entries) {
				const font = this.rows.get(e.target as HTMLElement);
				if (e.isIntersecting && font) this.loadPreview(font, [this.rowWeight(font)]);
			}
		}, { root: this.listEl });
		this.moreObserver = new IntersectionObserver((entries) => {
			if (entries.some((e) => e.isIntersecting)) this.appendRows();
		}, { root: this.listEl });

		this.renderCats();
		this.renderStyle();
		search.focus();
		this.searchEl = search;
		// The slots can change under the picker (a strip action, an Undo in the notice), so redraw what shows them.
		this.unsubscribe = this.plugin.onChange(() => this.refresh());
		void this.loadFonts();
	}

	onClose(): void {
		if (this.drafting) this.plugin.previewSlot(this.slot, null);
		this.unsubscribe?.();
		this.unsubscribe = null;
		this.rowObserver?.disconnect();
		this.moreObserver?.disconnect();
		this.contentEl.empty();
	}

	/**
	 * Redraws what reads the slots, after a strip action, an Undo or a live preview. The style row is left
	 * alone: it holds the size slider and calls previewSlot while drafting, so redrawing it here would
	 * destroy the slider mid-drag and call previewSlot again without end. The font list keeps its scroll.
	 */
	private refresh(): void {
		// A redraw drops the focused strip button, so it is put back on the same row and button.
		const active = this.stackEl.ownerDocument.activeElement;
		const row = this.stackBtns.findIndex((btns) => btns.includes(active as HTMLButtonElement));
		const which = row < 0 ? -1 : this.stackBtns[row]?.indexOf(active as HTMLButtonElement) ?? -1;
		this.renderHead();
		this.renderStack();
		this.renderFallback();
		this.refreshBadges();
		const btn = row < 0 ? null : this.stackBtns[row]?.[which];
		(btn && !btn.disabled ? btn : row < 0 ? null : this.searchEl)?.focus();
	}

	/** In-use badges and the current row follow the slots, since a strip action or an Undo changes which fonts are listed. */
	private refreshBadges(): void {
		this.used = usedBy(this.plugin.data.slots);
		const current = this.plugin.data.slots[this.slot]?.family;
		this.rows.forEach((f, row) => {
			row.toggleClass('is-current', f.family === current && this.isUsedCopy(f));
			const meta = row.querySelector('.ft-font-row-meta');
			const badge = meta?.querySelector('.mod-in-use');
			const slots = this.usedSlots(f);
			if (!meta) return;
			if (!slots) {
				badge?.remove();
				return;
			}
			if (badge) badge.setText(inUseLabel(slots));
			else {
				const b = meta.querySelector('b');
				if (b) b.insertAdjacentElement('afterend', meta.createSpan({ cls: 'ft-badge mod-in-use', text: inUseLabel(slots) }));
			}
		});
	}

	/** What the slot draws now, then the rest of its stack in order. */
	private renderHead(): void {
		const { slots } = this.plugin.data;
		const info = this.plugin.info;
		const cur = slots[this.slot];
		const p = parentOf(slots, this.slot);
		const pr = p ? resolve(slots, p, info, this.plugin.available) : null;
		if (!cur) {
			const r = resolve(slots, this.slot, info, this.plugin.available);
			this.headText.setText(p ? `Empty now, so it uses ${SLOTS[p].name}: ${pr?.family ?? 'Obsidian default'} ${styleName(r.weight, r.italic)}.` : "Empty now, so Obsidian's own font is used.");
			return;
		}
		const stack = stackOf(cur);
		const r = resolve(slots, this.slot, info, this.plugin.available);
		// The first font is not always the one drawn: name the one in use and the ones after it, or say that
		// none of them is here.
		const drawn = r.from === this.slot ? r.family : null;
		const at = drawn ? stack.indexOf(drawn) : -1;
		const then = at >= 0 && at < stack.length - 1 ? `, then ${stack.slice(at + 1).join(', then ')}` : '';
		const now = drawn ? `Now ${drawn} ${styleName(r.weight, r.italic)}${then}.` : 'None of its fonts is on this device.';
		this.headText.setText(now + (p ? ` Clearing it falls back to ${SLOTS[p].name}: ${pr?.family ?? 'Obsidian default'}.` : ' Clearing it gives the slot back to Obsidian.'));
	}

	/** The saved stack of the slot, in order, when it lists more than one font. */
	private renderStack(): void {
		const el = this.stackEl;
		el.empty();
		this.stackBtns = [];
		const v = this.plugin.data.slots[this.slot];
		const stack = v ? stackOf(v) : [];
		el.toggle(stack.length > 1);
		if (stack.length < 2) return;
		const name = SLOTS[this.slot].name;
		stack.forEach((family, i) => {
			const row = el.createDiv({ cls: 'ft-stack-item', attr: { role: 'listitem' } });
			row.createSpan({ cls: 'ft-stack-name', text: `${i + 1}. ${family}` });
			const up = this.stackButton(row, 'arrow-up', `Move ${family} up`, i === 0, () => this.restack('up', i));
			const down = this.stackButton(row, 'arrow-down', `Move ${family} down`, i === stack.length - 1, () => this.restack('down', i));
			const remove = this.stackButton(row, 'x', `Remove ${family} from ${name}`, false, () => this.restack('remove', i));
			this.stackBtns.push([up, down, remove]);
		});
	}

	private stackButton(row: HTMLElement, icon: string, label: string, disabled: boolean, onClick: () => void): HTMLButtonElement {
		const b = row.createEl('button', { cls: 'ft-stack-btn', attr: { 'aria-label': label } });
		setIcon(b, icon);
		b.disabled = disabled;
		b.addEventListener('click', onClick);
		return b;
	}

	/** Saves the new order, or the removal, at once; the picker stays open and the keyboard stays on the same button. */
	private restack(act: 'up' | 'down' | 'remove', index: number): void {
		const cur = this.plugin.data.slots[this.slot];
		if (!cur) return;
		const family = stackOf(cur)[index];
		const value = restack(cur, act, index);
		if (!family || !value) return;
		const name = SLOTS[this.slot].name;
		void this.plugin.changeSlots((s) => {
			if (s[this.slot]) s[this.slot] = value;
		}, `${name}: ${family} ${act === 'remove' ? 'removed' : `moved ${act}`}`, this.fontsOf(stackOf(value)));
		this.refresh();
		// Same button of the row that moved (of the one that took its place after a removal). When that button
		// is now disabled (the row reached an end), the other move button of the same row takes the focus.
		const left = stackOf(value).length;
		const row = this.stackBtns[act === 'remove' ? Math.min(index, left - 1) : act === 'up' ? index - 1 : index + 1];
		const at = act === 'up' ? 0 : act === 'down' ? 1 : 2;
		const btn = row?.[at]?.disabled ? row?.[at === 0 ? 1 : 0] : row?.[at];
		// The strip is gone when the removal left one font: the search box takes the focus.
		(btn ?? this.searchEl)?.focus();
	}

	/** Appends the selected family to the end of the slot's stack and keeps the picker open. */
	private addFallback(): void {
		const f = this.sel;
		const cur = this.plugin.data.slots[this.slot];
		if (!f || !cur) return;
		const stack = stackOf(cur);
		if (stack.includes(f.family) || stack.length >= MAX_STACK) return;
		const name = SLOTS[this.slot].name;
		void this.plugin.changeSlots((s) => {
			const now = s[this.slot];
			if (now) s[this.slot] = { ...now, fallbacks: [...(now.fallbacks ?? []), f.family] };
		}, `${name}: ${f.family} added as fallback`, this.fontsOf([...stack, f.family]));
		this.refresh();
	}

	/** "Add as fallback" appends the selected family to a slot that already has a font; hidden otherwise, disabled with a reason. */
	private renderFallback(): void {
		const f = this.sel;
		const btn = this.fallbackBtn;
		const v = this.plugin.data.slots[this.slot];
		btn.buttonEl.toggle(!!f && !!v);
		if (!f || !v) return;
		const stack = stackOf(v);
		const why = stack.includes(f.family) ? 'Already in the stack' : stack.length >= MAX_STACK ? `A slot lists up to ${MAX_STACK} fonts` : '';
		btn.setDisabled(!!why);
		if (why) btn.buttonEl.setAttr('title', why);
		else btn.buttonEl.removeAttribute('title');
	}

	/** The FontInfo of each family, so a fallback that is never applied is still known after a save and in a preview. */
	private fontsOf(families: string[]): FontInfo[] {
		const out: FontInfo[] = [];
		for (const family of families) {
			const f = this.plugin.info(family) ?? this.fonts.find((x) => x.family === family);
			if (f) out.push(f);
		}
		return out;
	}

	/**
	 * The fonts that stay behind the chosen family, in order, before the five-font limit. A font that is
	 * not in the stack replaces the slot's font and keeps the saved fallbacks. A font that is already in the
	 * stack keeps every other font, the old first one included, so promoting a fallback loses nothing.
	 */
	private keptFallbacks(f: FontInfo): string[] {
		const cur = this.plugin.data.slots[this.slot];
		if (!cur) return [];
		return stackOf(cur).includes(f.family) ? stackOf(cur).filter((x) => x !== f.family) : cur.fallbacks ?? [];
	}

	/** The chosen font plus the FontInfo of every fallback the value keeps. */
	private stackFonts(f: FontInfo): FontInfo[] {
		return [f, ...this.fontsOf(this.value(f).fallbacks ?? [])];
	}

	/** Local fonts first (fewer, and the user put them there), then Google by popularity. */
	private async loadFonts(retry = false): Promise<void> {
		const [google, local] = await Promise.all([
			this.plugin.getCatalog(retry).catch((e) => {
				console.error('Font Tailor: catalog', e);
				return null;
			}),
			this.plugin.getLocalFonts().catch((e) => {
				console.error('Font Tailor: local fonts', e);
				return [];
			}),
		]);
		this.catalogFailed = !google;
		this.fonts = [...local, ...(google ?? [])];
		this.sizes = await this.plugin.diskSizes().catch(() => new Map<string, number>());
		this.sourcesOf.clear();
		for (const f of this.fonts) this.sourcesOf.set(f.family, [...(this.sourcesOf.get(f.family) ?? []), this.label(f)]);
		this.sourceDrop.selectEl.empty();
		this.sourceDrop.addOption('', 'All my sources');
		for (const l of [...new Set(local.map((f) => this.label(f)))].sort()) this.sourceDrop.addOption(l, l);
		this.sourceDrop.setValue(this.sourceFilter);
		this.renderCats();
		const source = this.selFamily ? this.plugin.info(this.selFamily)?.source ?? 'google' : null;
		this.sel = this.fonts.find((f) => f.family === this.selFamily && (f.source ?? 'google') === source) ?? null;
		this.renderList();
		this.renderStyle();
		this.scrollToSelected();
	}

	private defaultSample(): string {
		const lines = scriptsOf(this.plugin.scripts).map((s) => s.sample);
		return (slotRole(this.slot) === 'mono' ? ['0O 1lI {} [] => != ;', ...lines] : lines).join('\n');
	}

	private sampleLines(): string[] {
		return (this.sample || this.defaultSample()).split('\n').filter((l) => l.trim());
	}

	private filtered(): FontInfo[] {
		const q = this.query.trim().toLowerCase();
		const mine = this.plugin.scripts;
		const google = (f: FontInfo) => (f.source ?? 'google') === 'google';
		return usedFirst(this.fonts.filter((f) =>
			(this.cat === 'all' || f.category === this.cat ||
				(this.cat === 'mine' && !google(f) && (!this.sourceFilter || this.label(f) === this.sourceFilter)) ||
				(this.cat === 'downloaded' && google(f) && !!this.plugin.data.files[f.family])) &&
			(!this.onlyMine || !missingScripts(f.subsets, mine).length) &&
			(!q || f.family.toLowerCase().includes(q))), (f) => !!this.usedSlots(f));
	}

	/** The slots that chose this copy of the font, if any. */
	private usedSlots(f: FontInfo): SlotId[] | undefined {
		return this.isUsedCopy(f) ? this.used.get(f.family) : undefined;
	}

	private label(f: FontInfo): string {
		return sourceLabel(f, this.plugin.data.imported ?? []);
	}

	/** The copy the slots use, when this family is in use: same source and folder. */
	private isUsedCopy(f: FontInfo): boolean {
		const used = this.plugin.data.fonts[f.family];
		return !!used && (used.source ?? 'google') === (f.source ?? 'google') && (used.origin ?? f.origin) === f.origin;
	}

	private renderCats(): void {
		this.sourceDrop.selectEl.toggle(this.cat === 'mine' && this.sourceDrop.selectEl.options.length > 2);
		this.catsEl.empty();
		for (const [id, label] of CATS) {
			const chip = this.catsEl.createEl('button', { cls: ['ft-chip', this.cat === id ? 'is-active' : ''], text: label, attr: { 'aria-pressed': String(this.cat === id) } });
			chip.addEventListener('click', () => {
				this.cat = id;
				this.renderCats();
				this.renderList();
			});
		}
	}

	private renderList(): void {
		this.rowObserver?.disconnect();
		this.moreObserver?.disconnect();
		this.rows.clear();
		this.listEl.empty();
		this.used = usedBy(this.plugin.data.slots);
		this.list = this.filtered();
		this.shown = 0;
		if (this.catalogFailed) {
			const note = this.listEl.createDiv({ cls: 'ft-list-note', text: 'Could not load Google Fonts. Check the connection. ' });
			new ButtonComponent(note).setButtonText('Try again').onClick(() => void this.loadFonts(true));
		}
		if (this.list.length) {
			this.appendRows();
			return;
		}
		const empty = this.listEl.createDiv('ft-list-empty');
		const q = this.query.trim();
		empty.appendText(`No fonts match${q ? ` "${q}"` : ''}${this.cat !== 'all' ? ` in ${CAT_LABEL[this.cat] ?? this.cat}` : ''}${this.onlyMine ? ' that support your languages' : ''}.`);
		empty.createEl('br');
		if (this.onlyMine) {
			new ButtonComponent(empty).setButtonText('Show all fonts').onClick(() => {
				this.onlyMine = false;
				this.mineToggle.setValue(false);
				this.renderList();
			});
		} else if (this.cat !== 'all') {
			new ButtonComponent(empty).setButtonText('Search all categories').onClick(() => {
				this.cat = 'all';
				this.renderCats();
				this.renderList();
			});
		}
	}

	/** Renders the next page of rows; a sentinel at the end asks for more. */
	private appendRows(): void {
		this.listEl.querySelector('.ft-more')?.remove();
		const mine = this.plugin.scripts;
		const current = this.plugin.data.slots[this.slot]?.family;
		for (const f of this.list.slice(this.shown, this.shown + PAGE)) {
			const row = this.listEl.createDiv({ cls: ['ft-font-row', f.family === current && this.isUsedCopy(f) ? 'is-current' : ''], attr: { role: 'option' } });
			const meta = row.createDiv('ft-font-row-meta');
			meta.createEl('b', { text: f.family });
			const slots = this.usedSlots(f);
			if (slots) meta.createSpan({ cls: 'ft-badge mod-in-use', text: inUseLabel(slots) });
			const tags = meta.createDiv('ft-tags');
			const cat = CAT_LABEL[f.category];
			tags.createSpan({ text: `${cat ? `${cat} · ` : ''}${f.weights.length} weight${f.weights.length > 1 ? 's' : ''}${f.italics.length ? ', italic' : ''}` });
			const missing = missingScripts(f.subsets, mine);
			if (missing.length) tags.createSpan({ cls: 'ft-badge', text: `No ${missing.map((s) => s.name).join(', ')}` });
			this.sourceBadge(tags, f);
			row.createDiv('ft-font-row-sample');
			row.addEventListener('click', () => this.select(f));
			row.addEventListener('dblclick', () => this.apply());
			this.rows.set(row, f);
			this.refreshRow(row, f);
			this.rowObserver?.observe(row);
		}
		this.shown = Math.min(this.list.length, this.shown + PAGE);
		if (this.shown < this.list.length) this.moreObserver?.observe(this.listEl.createDiv('ft-more'));
	}

	private rowWeight(f: FontInfo): number {
		return nearestWeight(f.weights, this.weight);
	}

	private refreshRow(row: HTMLElement, f: FontInfo): void {
		row.toggleClass('is-selected', this.sel === f);
		row.setAttr('aria-selected', String(this.sel === f));
		const sample = row.querySelector<HTMLElement>('.ft-font-row-sample');
		if (!sample) return;
		sample.empty();
		for (const line of this.sampleLines()) sample.createDiv({ text: line, attr: { dir: 'auto' } });
		sample.setCssStyles({
			fontFamily: `"${f.family}", var(--font-default)`,
			fontWeight: String(this.rowWeight(f)),
			fontStyle: this.italic ? 'italic' : 'normal',
		});
	}

	/** Restyles rendered rows; re-observing makes the visible ones load the new style. */
	private refreshRows(): void {
		this.rows.forEach((f, row) => {
			this.refreshRow(row, f);
			this.rowObserver?.unobserve(row);
			this.rowObserver?.observe(row);
		});
	}

	private loadPreview(f: FontInfo, weights: number[]): void {
		if (f.source === 'system') return;
		if (f.source && f.source !== 'google') {
			this.plugin.preview.loadLocal(this.contentEl.doc, f.family, this.plugin.localFaces(f));
			return;
		}
		const scripts = this.plugin.scripts;
		this.plugin.preview.load(this.contentEl.doc, f.family, weights.map((w) => tuple(w, this.italic && f.italics.includes(w))), (label) => keepsBlock(label, scripts));
	}

	private select(f: FontInfo): void {
		this.sel = f;
		this.rows.forEach((font, row) => {
			row.toggleClass('is-selected', font === f);
			row.setAttr('aria-selected', String(font === f));
		});
		this.renderStyle();
	}

	private move(e: KeyboardEvent, step: number): void {
		if (!this.list.length) return;
		// The stack strip has its own buttons; arrowing through it must not move the font list.
		if ((e.target as HTMLElement | null)?.closest?.('.ft-stack')) return;
		e.preventDefault();
		const i = this.sel ? this.list.indexOf(this.sel) : -1;
		const n = Math.max(0, Math.min(this.list.length - 1, i + step));
		while (n >= this.shown) this.appendRows();
		const f = this.list[n];
		if (f) this.select(f);
		this.scrollToSelected();
	}

	private scrollToSelected(): void {
		if (this.sel && !this.list.slice(0, this.shown).includes(this.sel)) {
			const n = this.list.indexOf(this.sel);
			while (n >= this.shown) this.appendRows();
		}
		this.listEl.querySelector('.ft-font-row.is-selected')?.scrollIntoView({ block: 'nearest' });
	}

	/** Source name, a this-device-only marker, and for Google fonts what is downloaded. */
	private sourceBadge(tags: HTMLElement, f: FontInfo): void {
		const label = this.label(f);
		const badge = tags.createSpan({ cls: 'ft-badge mod-source', text: label });
		const lines = [f.source === 'google' || !f.source ? 'Downloaded from Google Fonts when a slot uses it.' : f.source === 'system' ? 'Installed on this computer.' : `${f.source === 'folder' ? 'Folder' : 'Vault folder'}: ${f.origin ?? ''}`];
		const others = (this.sourcesOf.get(f.family) ?? []).filter((l) => l !== label);
		if (others.length) {
			lines.push(`Also in: ${others.join(', ')}.`);
			const used = this.plugin.data.fonts[f.family];
			if (used && this.plugin.inUse(f.family)) lines.push(this.isUsedCopy(f) ? 'Your slots use this copy.' : `Your slots use the copy from ${this.label(used)}.`);
		}
		setTooltip(badge, lines.join('\n'));
		if (deviceOnly(f)) {
			const icon = tags.createSpan({ cls: 'ft-marker', attr: { 'aria-label': 'This device only' } });
			setIcon(icon, 'laptop');
			setTooltip(icon, 'Only on this device. It does not sync; other devices fall back to Obsidian\'s font.');
		}
		const files = (f.source ?? 'google') === 'google' ? this.plugin.data.files[f.family] : undefined;
		const state = downloadState(files, f);
		if (files && state) {
			const partial = state === 'partial';
			const badge = tags.createSpan({ cls: 'ft-badge mod-downloaded' });
			setIcon(badge.createSpan('ft-badge-icon'), partial ? 'circle-dashed' : 'circle-check');
			badge.appendText(partial ? 'Partly downloaded' : 'Downloaded');
			const styles = tupleStyles(files.tuples);
			const size = this.sizes.get(f.family);
			setTooltip(badge, `${partial ? `${styles.length} of ${f.weights.length + f.italics.length} styles` : 'All styles'}: ${styles.join(', ')}\n${scriptsOf(files.scripts).map((s) => s.name).join(', ')}${size ? `\n${formatSize(size)} in the vault` : ''}`);
		}
	}

	private renderStyle(): void {
		const el = this.styleEl;
		el.empty();
		const f = this.sel;
		if (!f) {
			el.createSpan({ text: this.fonts.length ? 'Choose a font above.' : '' });
			this.applyBtn.setDisabled(true).setButtonText('Use font');
			this.renderFallback();
			return;
		}
		this.weight = nearestWeight(f.weights, this.weight);
		this.loadPreview(f, f.weights);
		el.createSpan({ text: 'Weight' });
		const weights = el.createDiv({ cls: 'ft-weights', attr: { role: 'group', 'aria-label': 'Weight' } });
		for (const w of f.weights) {
			const b = weights.createEl('button', { cls: ['ft-weight', w === this.weight ? 'is-active' : ''], text: String(w), attr: { title: weightName(w), 'aria-pressed': String(w === this.weight) } });
			b.setCssStyles({ fontFamily: `"${f.family}", var(--font-default)`, fontWeight: String(w), fontStyle: this.italic ? 'italic' : 'normal' });
			b.addEventListener('click', () => {
				this.weight = w;
				this.renderStyle();
				this.refreshRows();
			});
		}
		const label = el.createEl('label', { cls: 'ft-toggle', text: 'Italic' });
		new ToggleComponent(label).setValue(this.italic).onChange((v) => {
			this.italic = v;
			this.renderStyle();
			this.refreshRows();
		});
		if (this.italic && !f.italics.includes(this.weight)) {
			el.createSpan({ text: f.italics.length ? `No italic at ${this.weight}. Obsidian would slant it.` : 'No true italic. Obsidian would slant the upright.' });
		}
		this.renderSize(el);
		if (this.drafting) this.plugin.previewSlot(this.slot, this.value(f), this.stackFonts(f));
		if ((f.source ?? 'google') === 'google') {
			const note = el.createSpan({ cls: 'ft-download-note' });
			const t = tuple(this.weight, this.italic && f.italics.includes(this.weight));
			const key = `${f.family}|${t}`;
			this.plugin.estimate(f.family, [t]).then((bytes) => {
				if (!note.isConnected || `${this.sel?.family}|${tuple(this.weight, this.italic && f.italics.includes(this.weight))}` !== key) return;
				note.setText(bytes ? `Downloads about ${formatSize(bytes)} for this style` : 'This style is already downloaded');
			}).catch(() => note.setText('Needs a connection to download'));
		}
		this.applyBtn.setDisabled(false).setButtonText(`Use ${f.family} ${styleName(this.weight, this.italic)}`);
		this.renderFallback();
	}

	/** "Size: Auto" with a slider; dragging shows the size live in the notes and the settings preview. */
	private renderSize(el: HTMLElement): void {
		const box = el.createDiv({ cls: 'ft-size', attr: { role: 'group', 'aria-label': 'Size' } });
		box.createSpan({ text: 'Size:' });
		const valueEl = box.createSpan({ cls: 'ft-size-value' });
		const slider = new SliderComponent(box).setLimits(SIZE_MIN * 100, SIZE_MAX * 100, 5).setValue(Math.round((this.size ?? 1) * 100));
		slider.sliderEl.setAttr('aria-label', 'Size in percent');
		const auto = box.createEl('button', { cls: 'ft-linkish', text: 'Auto', attr: { title: 'Back to the automatic size' } });
		const show = () => {
			valueEl.setText(this.size === undefined ? 'Auto' : `${Math.round(this.size * 100)}%`);
			auto.toggle(this.size !== undefined);
		};
		const preview = () => {
			show();
			this.drafting = true;
			if (this.sel) this.plugin.previewSlot(this.slot, this.value(this.sel), this.stackFonts(this.sel));
		};
		show();
		slider.sliderEl.addEventListener('input', () => {
			this.size = slider.getValue() / 100;
			preview();
		});
		auto.addEventListener('click', () => {
			this.size = undefined;
			slider.setValue(100);
			preview();
		});
		if (!sizeAdjustSupported((el.win as Window & { CSS?: typeof CSS }).CSS)) {
			slider.setDisabled(true);
			auto.disabled = true;
			el.createSpan({ cls: 'ft-warn', text: 'Size needs a newer Obsidian installer: download it from obsidian.md/download.' });
		}
	}

	/** The slot value the selection would save: the chosen font, then the fonts that stay behind it. */
	private value(f: FontInfo): SlotValue {
		const value: SlotValue = { family: f.family, weight: this.weight, italic: this.italic };
		const kept = this.keptFallbacks(f).slice(0, MAX_STACK - 1);
		if (kept.length) value.fallbacks = kept;
		if (this.size !== undefined) value.size = this.size;
		return value;
	}

	/** Fonts that a full stack drops when the chosen font goes in: the ones past the limit. */
	private dropped(f: FontInfo): string[] {
		return this.keptFallbacks(f).slice(MAX_STACK - 1);
	}

	private apply(): void {
		const f = this.sel;
		if (!f) return;
		const value = this.value(f);
		const fonts = this.stackFonts(f);
		const drafting = this.drafting;
		this.drafting = false;
		this.close();
		const gone = this.dropped(f);
		void this.plugin.changeSlots((s) => (s[this.slot] = value), `${SLOTS[this.slot].name}: ${f.family} ${styleName(value.weight, value.italic)}${value.size ? `, ${Math.round(value.size * 100)}%` : ''}${gone.length ? `, ${gone.join(', ')} removed` : ''}`, fonts);
		// changeSlots has stored the value already, so ending the draft shows no flash of the old one.
		if (drafting) this.plugin.previewSlot(this.slot, null);
	}
}
