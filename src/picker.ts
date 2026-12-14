import { App, ButtonComponent, DropdownComponent, Modal, SliderComponent, ToggleComponent, setIcon, setTooltip } from 'obsidian';
import { tuple } from './fonts';
import type FontTailorPlugin from './main';
import { keepsBlock, missingScripts, scriptsOf } from './scripts';
import { deviceOnly, sourceLabel } from './sources';
import { FontInfo, SIZE_MAX, SIZE_MIN, SLOTS, SlotId, SlotValue, downloadState, formatSize, inUseLabel, keptFallbacks, movedFallback, nearestWeight, parentOf, resolve, sizeAdjustSupported, slotRole, stackOf, styleName, tupleStyles, usedBy, usedFirst, weightName, withFallback, withFirstFont, withoutFallback } from './slots';
import { quoted } from './stack';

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
	private stackEl!: HTMLElement;
	private headEl!: HTMLElement;
	/** Restores the plugin's own change callback when the picker closes. */
	private unwatch: (() => void) | null = null;
	/** The slot's saved value as it was when the picker last drew itself. */
	private seen = '';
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
		const r = resolve(slots, slot, plugin.info);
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
		this.headEl = head.createEl('p');
		this.renderHead();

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

		this.stackEl = el.createDiv({ cls: 'ft-stack' });
		this.renderStack();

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
		this.watch();
		search.focus();
		void this.loadFonts();
	}

	onClose(): void {
		this.unwatch?.();
		this.unwatch = null;
		if (this.drafting) this.plugin.previewSlot(this.slot, null);
		this.rowObserver?.disconnect();
		this.moreObserver?.disconnect();
		this.contentEl.empty();
	}

	/** What the slot uses now, and what clearing it gives back. */
	private renderHead(): void {
		const { slots } = this.plugin.data;
		const cur = slots[this.slot];
		const p = parentOf(slots, this.slot);
		const pr = p ? resolve(slots, p, this.plugin.info) : null;
		const r = resolve(slots, this.slot, this.plugin.info);
		this.headEl.setText(cur
			? `Now ${cur.family} ${styleName(cur.weight, cur.italic)}${cur.fallbacks?.length ? `, then ${cur.fallbacks.join(', ')}` : ''}.` + (p ? ` Clearing it falls back to ${SLOTS[p].name}: ${pr?.family ?? 'Obsidian default'}.` : ' Clearing it gives the slot back to Obsidian.')
			: p ? `Empty now, so it uses ${SLOTS[p].name}: ${pr?.family ?? 'Obsidian default'} ${styleName(r.weight, r.italic)}.` : "Empty now, so Obsidian's own font is used.");
	}

	/**
	 * While the picker is open, a change to the slot's saved value redraws it. That covers an Undo from a
	 * notice, which restores the slots behind the picker's back. A size draft is not a saved change, so it
	 * leaves the picker alone.
	 */
	private watch(): void {
		const prev = this.plugin.onChange;
		this.seen = this.saved();
		const next = () => {
			prev?.();
			const now = this.saved();
			if (now === this.seen) return;
			this.seen = now;
			this.selectOwn();
			this.refresh();
		};
		this.plugin.onChange = next;
		this.unwatch = () => {
			if (this.plugin.onChange === next) this.plugin.onChange = prev;
		};
	}

	private saved(): string {
		return JSON.stringify(this.plugin.data.slots[this.slot] ?? null);
	}

	/** The loaded copy of a family the slots use, or null when it is not in the list. */
	private fontOf(family: string | null | undefined): FontInfo | null {
		if (!family) return null;
		const source = this.plugin.info(family)?.source ?? 'google';
		return this.fonts.find((f) => f.family === family && (f.source ?? 'google') === source) ?? null;
	}

	/** Back to the slot's own font, style and size, so Use font applies to the font the slot already has. */
	private selectOwn(): void {
		const cur = this.plugin.data.slots[this.slot];
		if (!cur) return;
		// selFamily is what loadFonts selects once the list is there, so it moves with the selection.
		this.selFamily = cur.family;
		this.sel = this.fontOf(cur.family);
		this.weight = cur.weight;
		this.italic = cur.italic;
		this.size = cur.size;
	}

	/** Redraws what depends on the saved slots: the header line, the In use badges, the style row and the stack. */
	private refresh(): void {
		// The saved value is what counts now, so a size draft ends with the change.
		if (this.drafting) {
			this.drafting = false;
			this.plugin.previewSlot(this.slot, null);
		}
		this.renderHead();
		this.refreshUsed();
		this.markSelected();
		this.renderStyle();
		this.renderStack();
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
		this.sel = this.fontOf(this.selFamily);
		this.renderList();
		this.renderStyle();
		this.renderStack();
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
			this.updateUsed(meta.createSpan({ cls: 'ft-badge mod-in-use' }), f);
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

	/** "In use: ..." on a row, from the slots as they are now. */
	private updateUsed(badge: HTMLElement, f: FontInfo): void {
		const slots = this.usedSlots(f);
		badge.toggle(!!slots);
		badge.setText(slots ? inUseLabel(slots) : '');
	}

	/** Updates the In use badges of the rows already rendered, so a stack change shows without losing the scroll position. */
	private refreshUsed(): void {
		this.used = usedBy(this.plugin.data.slots);
		this.rows.forEach((f, row) => {
			const badge = row.querySelector<HTMLElement>('.ft-badge.mod-in-use');
			if (badge) this.updateUsed(badge, f);
		});
	}

	private refreshRow(row: HTMLElement, f: FontInfo): void {
		row.toggleClass('is-selected', this.sel === f);
		row.setAttr('aria-selected', String(this.sel === f));
		const sample = row.querySelector<HTMLElement>('.ft-font-row-sample');
		if (!sample) return;
		sample.empty();
		for (const line of this.sampleLines()) sample.createDiv({ text: line, attr: { dir: 'auto' } });
		sample.setCssStyles({
			fontFamily: `${quoted(f.family)}, var(--font-default)`,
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
		this.markSelected();
		this.renderStyle();
		this.renderStack();
	}

	/** Highlights the row of the selected font. */
	private markSelected(): void {
		this.rows.forEach((font, row) => {
			row.toggleClass('is-selected', font === this.sel);
			row.setAttr('aria-selected', String(font === this.sel));
		});
	}

	/**
	 * The slot's fonts in the order they apply: the first one, then the fallbacks, which can be added,
	 * reordered and removed. Changes are saved right away, each with Undo.
	 */
	private renderStack(): void {
		const el = this.stackEl;
		el.empty();
		const name = SLOTS[this.slot].name;
		const cur = this.plugin.data.slots[this.slot];
		el.createDiv({ cls: 'ft-stack-title', text: 'Fallback fonts' });
		if (!cur) {
			const p = parentOf(this.plugin.data.slots, this.slot);
			el.createDiv({ cls: 'ft-stack-note', text: `${name} has no font of its own, so it uses ${p ? SLOTS[p].name : "Obsidian's font"}. Set a font for ${name} to add fallbacks.` });
			return;
		}
		el.createDiv({ cls: 'ft-stack-note', text: 'Tried in order when the font before is not installed or has no glyph for a character.' });
		const stack = stackOf(cur);
		const list = el.createDiv({ cls: 'ft-stack-list', attr: { role: 'list', 'aria-label': `Fonts for ${name}, in order` } });
		stack.forEach((family, i) => {
			const row = list.createDiv({ cls: 'ft-stack-row', attr: { role: 'listitem' } });
			row.createSpan({ cls: 'ft-stack-order', text: String(i + 1) });
			row.createSpan({ cls: 'ft-stack-family', text: family });
			if (i === 0) {
				row.createSpan({ cls: 'ft-stack-tag', text: 'First choice' });
				return;
			}
			const button = (icon: string, label: string, disabled: boolean, act: () => void) => {
				const b = row.createEl('button', { cls: 'ft-stack-btn', attr: { 'aria-label': `${label} ${family}`, title: label } });
				setIcon(b, icon);
				b.disabled = disabled;
				b.addEventListener('click', act);
			};
			// The slot's own font stays first, so the first fallback cannot move up.
			button('arrow-up', 'Move up', i === 1, () => this.changeStack((v) => movedFallback(v, family, -1), `${name}: ${family} moved up`));
			button('arrow-down', 'Move down', i === stack.length - 1, () => this.changeStack((v) => movedFallback(v, family, 1), `${name}: ${family} moved down`));
			button('x', 'Remove', false, () => this.changeStack((v) => withoutFallback(v, family), `${name}: ${family} removed from the fallbacks`));
		});
		const f = this.sel;
		const already = !!f && stack.includes(f.family);
		new ButtonComponent(el)
			.setButtonText(f ? (already ? `${f.family} is already in the list` : `Add ${f.family} as a fallback`) : 'Select a font to add it as a fallback')
			.setDisabled(!f || already)
			.onClick(() => {
				if (f) this.changeStack((v) => withFallback(v, f.family), `${name}: ${f.family} added as a fallback`, f);
			});
	}

	/** Changes the fallback stack of the slot and saves it, with Undo in a notice. */
	private changeStack(change: (v: SlotValue) => SlotValue, message: string, font?: FontInfo): void {
		void this.plugin.changeSlots((s) => {
			const v = s[this.slot];
			if (v) s[this.slot] = change(v);
		}, message, font);
		this.seen = this.saved();
		// Add targets the selected font, the same one Use font applies: go back to the slot's own font, so
		// Use font after Add cannot drop it.
		this.selectOwn();
		this.refresh();
	}

	private move(e: KeyboardEvent, step: number): void {
		if (!this.list.length) return;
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
			return;
		}
		this.weight = nearestWeight(f.weights, this.weight);
		this.loadPreview(f, f.weights);
		el.createSpan({ text: 'Weight' });
		const weights = el.createDiv({ cls: 'ft-weights', attr: { role: 'group', 'aria-label': 'Weight' } });
		for (const w of f.weights) {
			const b = weights.createEl('button', { cls: ['ft-weight', w === this.weight ? 'is-active' : ''], text: String(w), attr: { title: weightName(w), 'aria-pressed': String(w === this.weight) } });
			b.setCssStyles({ fontFamily: `${quoted(f.family)}, var(--font-default)`, fontWeight: String(w), fontStyle: this.italic ? 'italic' : 'normal' });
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
		if (this.drafting) this.plugin.previewSlot(this.slot, this.value(f), f);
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
			if (this.sel) this.plugin.previewSlot(this.slot, this.value(this.sel), this.sel);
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

	private value(f: FontInfo): SlotValue {
		const { slots } = this.plugin.data;
		// Use font replaces the first font and keeps the fallbacks; an empty slot that picks the font it
		// already inherits keeps the fallbacks it inherits.
		const base: SlotValue = { family: f.family, weight: this.weight, italic: this.italic, fallbacks: keptFallbacks(slots, this.slot, f.family, this.plugin.info) };
		const { fallbacks } = withFirstFont(base, f.family);
		return {
			family: f.family,
			weight: this.weight,
			italic: this.italic,
			...(fallbacks?.length ? { fallbacks } : {}),
			...(this.size === undefined ? {} : { size: this.size }),
		};
	}

	private apply(): void {
		const f = this.sel;
		if (!f) return;
		const value = this.value(f);
		const drafting = this.drafting;
		this.drafting = false;
		this.close();
		void this.plugin.changeSlots((s) => (s[this.slot] = value), `${SLOTS[this.slot].name}: ${f.family} ${styleName(value.weight, value.italic)}${value.size ? `, ${Math.round(value.size * 100)}%` : ''}`, f);
		// changeSlots has stored the value already, so ending the draft shows no flash of the old one.
		if (drafting) this.plugin.previewSlot(this.slot, null);
	}
}
