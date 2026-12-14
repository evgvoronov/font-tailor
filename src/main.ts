import { Notice, Plugin, getLanguage, normalizePath, requestUrl } from 'obsidian';
import { BodyFonts, fontCss, fontStack } from './apply';
import { loadCatalog } from './catalog';
import { FaceSet, FamilyFiles, PreviewFonts, downloadBlocks, fetchBlocks, tuple } from './fonts';
import { defaultScripts, keepsBlock } from './scripts';
import { FONT_FILE, IMPORT_FOLDER, SourceSettings, defaultSources, measureScripts, nodeFs, renders, scanDeviceFolders, scanSystem, scanVault } from './sources';
import { readFontFile } from './fontfile';
import { FontTailorSettingTab } from './settings';
import { Available, Device, FontInfo, Resolved, SlotId, SlotValue, SlotValues, availability, exRatio, loadSlots, neededStyles, OLD_INSTALLER, sizeAdjust, usedBy } from './slots';

interface Data {
	slots: SlotValues;
	/** "My languages". Unset means: Latin plus the app and system languages. */
	scripts?: string[];
	/** Catalog entries of fonts in use, so startup needs neither the catalog nor the network. */
	fonts: Record<string, FontInfo>;
	files: Record<string, FamilyFiles>;
	previewCollapsed?: boolean;
	sources?: SourceSettings;
	/** Vault paths of files copied in with Import, so the picker can label them "Imported". */
	imported?: string[];
	/** Scale inline fonts to Text's x-height. Unset means on. */
	matchXHeight?: boolean;
	/** Apply the fonts with selectors that outrank theme rules. Unset means off. */
	forceFonts?: boolean;
}

export default class FontTailorPlugin extends Plugin {
	data!: Data;
	/** Everything that redraws after a change: an open settings tab, an open picker. */
	private listeners = new Set<() => void>();
	private catalog: Promise<FontInfo[]> | null = null;
	private byName = new Map<string, FontInfo>();
	private body = new BodyFonts();
	private faces = new FaceSet();
	readonly preview = new PreviewFonts();
	private syncing: Promise<void> = Promise.resolve();
	/** Windows that get the fonts: main, popouts, and the settings window while it shows this tab. */
	private docs = new Set<Document>();
	private local: Promise<FontInfo[]> | null = null;
	/** Folder fonts read once per session; FontFace needs the bytes. */
	private buffers = new Map<string, ArrayBuffer | null>();
	/** Family to why its font is not on this device. */
	readonly missing = new Map<string, string>();
	/** Family to why its font file would not load. Dropped when the sources or the family's files change. */
	private broken = new Map<string, string>();
	/** x-height / font-size per font and style, measured in the main window; NaN when it could not be. */
	private ratios = new Map<string, number>();
	/** A slot value the picker shows live while its size slider moves; not saved. */
	private draft: { slot: SlotId; value: SlotValue; fonts: FontInfo[] } | null = null;
	private warnedOldInstaller = false;

	async onload() {
		const saved = (await this.loadData()) as Partial<Data> | null;
		this.data = { fonts: {}, files: {}, ...saved, slots: loadSlots(saved?.slots) };
		this.addSettingTab(new FontTailorSettingTab(this.app, this));
		// Not activeDocument: that is the settings window when the plugin is enabled from there.
		this.docs.add(this.app.workspace.containerEl.doc);
		this.registerEvent(this.app.workspace.on('window-open', (_, win) => this.addDoc(win.document)));
		this.registerEvent(this.app.workspace.on('window-close', (_, win) => this.removeDoc(win.document)));
		// Obsidian's own text font can change in Appearance.
		this.registerEvent(this.app.workspace.on('css-change', () => void this.measureRatios(true)));
		this.applyFonts();
		this.register(() => {
			this.body.clear();
			this.faces.clear();
			this.preview.clear();
		});
		// Finishes downloads that failed earlier (offline). Does nothing when all files are there.
		this.app.workspace.onLayoutReady(() => this.sync());
	}

	/** The old-installer notice, once per session; the settings row repeats it without a popup. */
	warnOldInstaller(): void {
		if (this.warnedOldInstaller) return;
		this.warnedOldInstaller = true;
		new Notice(OLD_INSTALLER, 10000);
	}

	addDoc(doc: Document): void {
		if (this.docs.has(doc)) return;
		this.docs.add(doc);
		this.applyFonts();
	}

	removeDoc(doc: Document): void {
		// The first entry is the main window; it stays.
		if (doc === this.docs.values().next().value || !this.docs.delete(doc)) return;
		this.applyFonts();
	}

	/** Runs `fn` after every change, until the returned function is called. */
	onChange(fn: () => void): () => void {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	}

	private changed(): void {
		for (const fn of [...this.listeners]) fn();
	}

	info = (family: string): FontInfo | undefined =>
		this.data.fonts[family] ?? this.draft?.fonts.find((f) => f.family === family) ?? this.byName.get(family);

	/** What this device can draw: Google files on disk, local files that loaded, system fonts that render. `missing` is filled by applyFonts(). */
	private readonly device: Device = {
		downloaded: (family) => !!this.data.files[family]?.faces.length && !this.missing.has(family),
		readable: (family) => !this.missing.has(family),
		installed: (family) => !!nodeFs() && !this.missing.has(family),
	};
	private readonly onDevice: Available = availability(this.info, this.device);

	/**
	 * First listed font a slot can use here. The picker loads its own faces, so a font it is previewing counts
	 * for the slot it is previewing and for no other slot.
	 */
	readonly available: Available = (family, slot) => (this.draft !== null && this.draft.slot === slot && this.draft.fonts.some((f) => f.family === family)) || this.onDevice(family, slot);

	/** Why a listed font of `slot` cannot be drawn here right now, or undefined when it can. */
	unavailable(family: string, slot: SlotId): string | undefined {
		if (this.available(family, slot)) return undefined;
		return this.missing.get(family) ?? ((this.info(family)?.source ?? 'google') === 'google' ? 'Not downloaded yet' : 'Not on this device');
	}

	/** The slots as they look now: the saved ones plus the picker's draft. */
	get slots(): SlotValues {
		return this.draft ? { ...this.data.slots, [this.draft.slot]: this.draft.value } : this.data.slots;
	}

	/** Shows `value` in `slot` everywhere without saving it; null ends the preview. The whole stack is kept. */
	previewSlot(slot: SlotId, value: SlotValue | null, fonts: FontInfo[] | FontInfo = []): void {
		this.draft = value ? { slot, value, fonts: Array.isArray(fonts) ? fonts : [fonts] } : null;
		this.applyFonts();
		this.changed();
	}

	get scripts(): string[] {
		return this.data.scripts ?? defaultScripts([getLanguage(), ...navigator.languages]);
	}

	get sources(): SourceSettings {
		return this.data.sources ?? defaultSources(this.app.vault.configDir);
	}

	async setSources(sources: SourceSettings): Promise<void> {
		this.data.sources = sources;
		this.local = null;
		// The files behind a family may be new ones, so every family gets another try.
		this.broken.clear();
		await this.saveData(this.data);
		await this.getLocalFonts();
		this.changed();
	}

	/** Fonts from the vault, device folders and the system, scanned once per session or after a change. */
	getLocalFonts(force = false): Promise<FontInfo[]> {
		if (!this.local || force) {
			this.local = this.scanLocal();
			this.local.catch(() => (this.local = null));
		}
		return this.local;
	}

	private async scanLocal(): Promise<FontInfo[]> {
		const s = this.sources;
		const [vault, folders, system] = await Promise.all([
			scanVault(this.app, s.vaultFolders),
			scanDeviceFolders(s.deviceFolders),
			s.systemFonts ? scanSystem() : Promise.resolve([]),
		]);
		const doc = this.app.workspace.containerEl.doc;
		for (const f of [...vault, ...folders].filter((x) => x.unknownScripts)) {
			const file = f.files?.[0];
			const src = file && (f.source === 'vault' ? this.app.vault.adapter.getResourcePath(file.path) : this.readDeviceFile(file.path));
			if (src) f.subsets = await measureScripts(doc, src);
			f.unknownScripts = false;
		}
		const all = [...vault, ...folders, ...system];
		// Keep stored entries of fonts in use up to date (new weights, moved files).
		let changed = false;
		for (const f of all) {
			const used = this.data.fonts[f.family];
			if (used && used.source === f.source && (used.origin ?? f.origin) === f.origin && JSON.stringify(used) !== JSON.stringify(f)) {
				this.data.fonts[f.family] = f;
				changed = true;
			}
		}
		if (changed) {
			await this.saveData(this.data);
			this.applyFonts();
		}
		return all;
	}

	/** Copies font files into the vault's import folder, then rescans. Returns how many were imported. */
	async importFiles(files: File[]): Promise<number> {
		const adapter = this.app.vault.adapter;
		if (!(await adapter.exists(IMPORT_FOLDER))) await adapter.mkdir(IMPORT_FOLDER);
		let n = 0;
		for (const file of files) {
			const target = normalizePath(`${IMPORT_FOLDER}/${file.name}`);
			try {
				if (!FONT_FILE.test(file.name)) throw new Error('not a font file');
				const buf = await file.arrayBuffer();
				// Rejects files that only look like fonts.
				await readFontFile(async (o, l) => new Uint8Array(buf, o, Math.max(0, Math.min(l, buf.byteLength - o))), file.name);
				if (await adapter.exists(target)) throw new Error('a file with this name is already there');
				await adapter.writeBinary(target, buf);
				this.data.imported = [...(this.data.imported ?? []), target];
				n++;
			} catch (e) {
				new Notice(`Skipped ${file.name}: ${e instanceof Error ? e.message : String(e)}`);
			}
		}
		await this.saveData(this.data);
		this.broken.clear();
		if (!this.sources.vaultFolders.includes(IMPORT_FOLDER)) await this.setSources({ ...this.sources, vaultFolders: [...this.sources.vaultFolders, IMPORT_FOLDER] });
		else await this.getLocalFonts(true);
		this.changed();
		return n;
	}

	/** Font sources for the faces of a vault or folder font; src is null when the file is not on this device. */
	localFaces(info: FontInfo): { src: string | ArrayBuffer | null; d: { style: string; weight: string; range: string } }[] {
		return (info.files ?? []).map((file) => ({
			src: info.source === 'vault' ? `url("${this.app.vault.adapter.getResourcePath(file.path)}")` : this.readDeviceFile(file.path),
			d: { style: file.italic ? 'italic' : 'normal', weight: String(file.weight), range: '' },
		}));
	}

	/** Bytes on disk per downloaded Google family. */
	async diskSizes(): Promise<Map<string, number>> {
		const sizes = new Map<string, number>();
		for (const [family, files] of Object.entries(this.data.files)) {
			let total = 0;
			for (const file of new Set(files.faces.map((f) => f.file))) total += (await this.app.vault.adapter.stat(file))?.size ?? 0;
			sizes.set(family, total);
		}
		return sizes;
	}

	/**
	 * Deletes a downloaded Google family that no slot uses. The bytes stay in memory for the Undo in the
	 * notice; files already missing are only dropped from the list.
	 */
	async deleteDownload(family: string): Promise<void> {
		const files = this.data.files[family];
		if (!files || this.downloadUsers(family).length) return;
		const adapter = this.app.vault.adapter;
		const saved = new Map<string, ArrayBuffer>();
		for (const file of new Set(files.faces.map((f) => f.file))) {
			if (!(await adapter.exists(file))) continue;
			saved.set(file, await adapter.readBinary(file));
			await adapter.remove(file);
		}
		delete this.data.files[family];
		this.broken.delete(family);
		this.estimates.clear();
		await this.saveData(this.data);
		this.changed();
		const folder = files.faces[0]?.file.split('/').slice(0, -1).join('/');
		try {
			// recursive: the desktop adapter cannot remove even an empty folder without it. Checked empty first.
			if (folder && (await adapter.exists(folder)) && !(await adapter.list(folder)).files.length) await adapter.rmdir(folder, true);
		} catch (e) {
			console.error('Font Tailor: remove folder', folder, e);
		}
		notify(`Deleted ${family}`, () => void (async () => {
			if (folder && !(await adapter.exists(folder))) await adapter.mkdir(folder);
			for (const [file, buf] of saved) await adapter.writeBinary(file, buf);
			this.data.files[family] = files;
			this.broken.delete(family);
			this.estimates.clear();
			await this.saveData(this.data);
			this.changed();
		})());
	}

	private estimates = new Map<string, Promise<number>>();

	/** Bytes that using this Google style would download now (files already on disk count as 0). */
	estimate(family: string, tuples: string[]): Promise<number> {
		const scripts = this.scripts;
		const key = `${family}|${tuples.join(';')}|${scripts.join(',')}`;
		const files = this.data.files[family];
		// On disk already: Google renames files between font versions, so comparing file names alone overcounts.
		if (files && tuples.every((x) => files.tuples.includes(x)) && scripts.every((s) => files.scripts.includes(s))) return Promise.resolve(0);
		let p = this.estimates.get(key);
		if (!p) {
			p = (async () => {
				const have = new Set((this.data.files[family]?.faces ?? []).map((f) => f.file.split('/').pop()));
				const blocks = (await fetchBlocks(family, tuples)).filter((b) => keepsBlock(b.label, scripts) && !have.has(b.url.split('/').pop()));
				let total = 0;
				for (const url of new Set(blocks.map((b) => b.url))) {
					const res = await requestUrl({ url, method: 'HEAD' });
					total += Number(res.headers['content-length'] ?? 0);
				}
				return total;
			})();
			p.catch(() => this.estimates.delete(key));
			this.estimates.set(key, p);
		}
		return p;
	}

	private readDeviceFile(path: string): ArrayBuffer | null {
		if (!this.buffers.has(path)) {
			const node = nodeFs();
			let buf: ArrayBuffer | null = null;
			try {
				if (node) {
					const b = node.fs.readFileSync(path);
					buf = new Uint8Array(b).buffer;
				}
			} catch {
				buf = null;
			}
			this.buffers.set(path, buf);
		}
		return this.buffers.get(path) ?? null;
	}

	get fontsDir(): string {
		return normalizePath(`${this.manifest.dir ?? ''}/fonts`);
	}

	getCatalog(force = false): Promise<FontInfo[]> {
		if (!this.catalog || force) {
			this.catalog = loadCatalog(this.app.vault.adapter, normalizePath(`${this.manifest.dir ?? ''}/catalog.json`), force)
				.then((fonts) => {
					this.byName = new Map(fonts.map((f) => [f.family, f]));
					return fonts;
				});
			this.catalog.catch(() => (this.catalog = null));
		}
		return this.catalog;
	}

	/** Changes the slots, applies them and offers Undo in a notice. Every passed font is stored, so a fallback that is never applied is still known at startup. */
	async changeSlots(change: (slots: SlotValues) => void, message: string, fonts: FontInfo[] | FontInfo = []): Promise<void> {
		const prev = structuredClone(this.data.slots);
		for (const f of Array.isArray(fonts) ? fonts : [fonts]) this.data.fonts[f.family] = f;
		change(this.data.slots);
		await this.commit();
		notify(message, () => {
			this.data.slots = prev;
			void this.commit();
		});
	}

	async setScripts(ids: string[]): Promise<void> {
		this.data.scripts = ids;
		await this.commit();
	}

	private async commit(): Promise<void> {
		await this.saveData(this.data);
		this.applyFonts();
		this.changed();
		this.sync();
	}

	private applyFonts(): void {
		this.faces.clear();
		this.body.clear();
		const before = JSON.stringify([...this.missing]);
		this.missing.clear();
		const adapter = this.app.vault.adapter;
		const main = this.app.workspace.containerEl.doc;
		// Every font of every stack, so a fallback that is never applied is known to be missing or not.
		for (const family of this.usedFamilies().keys()) {
			const info = this.info(family);
			const source = info?.source ?? 'google';
			const broken = this.broken.get(family);
			if (broken) {
				this.missing.set(family, broken);
				continue;
			}
			if (source === 'google') {
				for (const f of this.data.files[family]?.faces ?? []) {
					const src = `url("${adapter.getResourcePath(f.file)}")${f.format ? ` format("${f.format}")` : ''}`;
					for (const doc of this.docs) this.faces.add(doc, family, src, f);
				}
			} else if (source === 'system') {
				if (!nodeFs()) this.missing.set(family, 'Installed on another device');
				else if (!renders(main, family, 'abcdefghijklmnopqrstuvwxyz')) this.missing.set(family, 'Not installed on this device');
			} else if (info) {
				for (const { src, d } of this.localFaces(info)) {
					if (!src) {
						this.missing.set(family, nodeFs() ? 'File not found on this device' : 'Added on another device');
						continue;
					}
					for (const doc of this.docs) {
						this.faces.add(doc, family, src, d)?.load().catch(() => this.markBroken(family));
					}
				}
			}
		}
		this.body.apply([...this.docs].map((d) => d.body), this.slots, this.info, this.adjust(), this.data.forceFonts === true, this.available);
		if (JSON.stringify([...this.missing]) !== before) this.changed();
		void this.measureRatios();
	}

	/**
	 * A font file that would not load: the family is skipped and the fonts are applied again, so its slots
	 * fall to the next font of their stack. It stays skipped until its files or the sources change, so the
	 * catch cannot loop and a file that was still being written is tried again on the next change.
	 */
	private markBroken(family: string): void {
		if (this.broken.has(family)) return;
		const source = this.info(family)?.source ?? 'google';
		this.broken.set(family, source === 'vault' ? 'Font file is missing from the vault' : source === 'folder' ? 'Font file is missing on this device' : 'Font file could not be loaded');
		this.changed();
		this.applyFonts();
	}

	/** font-size-adjust per slot (manual sizes and x-height matching); fonts not measured yet are left out. */
	adjust(): Partial<Record<SlotId, number>> {
		return sizeAdjust(this.slots, this.info, (r) => {
			const v = this.ratios.get(ratioKey(r));
			return v && v > 0 ? v : undefined;
		}, this.data.matchXHeight !== false, this.available);
	}

	async setMatchXHeight(on: boolean): Promise<void> {
		this.data.matchXHeight = on;
		await this.commit();
	}

	async setForceFonts(on: boolean): Promise<void> {
		this.data.forceFonts = on;
		await this.commit();
	}

	/**
	 * Measures the x-height of every font adjust() asks for, with a hidden 100ex box (the metric
	 * font-size-adjust uses), and reapplies when a value changed. `all` re-measures known fonts too.
	 */
	private async measureRatios(all = false): Promise<void> {
		const want = new Map<string, Resolved>();
		sizeAdjust(this.slots, this.info, (r) => {
			if (all || !this.ratios.has(ratioKey(r))) want.set(ratioKey(r), r);
			return 1;
		}, this.data.matchXHeight !== false, this.available);
		if (!want.size) return;
		const doc = this.app.workspace.containerEl.doc;
		let changed = false;
		for (const [key, r] of want) {
			if (r.family) await doc.fonts.load(`${r.italic ? 'italic ' : ''}${r.weight} 100px "${r.family}"`, 'x').catch(() => []);
			const probe = doc.body.createDiv();
			probe.setCssStyles({ ...fontCss(r), position: 'absolute', visibility: 'hidden', fontSize: '100px', width: '100ex' });
			const ratio = exRatio(probe.getBoundingClientRect().width, 100) ?? NaN;
			probe.remove();
			if (Object.is(ratio, this.ratios.get(key))) continue;
			this.ratios.set(key, ratio);
			changed = true;
		}
		if (!changed) return;
		this.applyFonts();
		this.changed();
	}

	/** Slots that use the downloaded Google copy of a family. A local font of the same name does not count. */
	downloadUsers(family: string): SlotId[] {
		return (this.info(family)?.source ?? 'google') === 'google' ? usedBy(this.data.slots).get(family) ?? [] : [];
	}

	/** Does any slot currently resolve to this family? */
	inUse(family: string): boolean {
		return this.usedFamilies(this.data.slots).has(family);
	}

	/** Family to the css2 tuples its slots need. Every font of every stack, whether or not it is on this device. */
	private usedFamilies(values = this.slots): Map<string, Set<string>> {
		const used = new Map<string, Set<string>>();
		for (const [family, styles] of neededStyles(values, this.info)) used.set(family, new Set(styles.map((s) => tuple(s.weight, s.italic))));
		return used;
	}

	/** Downloads whatever the slots and scripts need that is not on disk yet. Runs one at a time. */
	sync(): void {
		this.syncing = this.syncing.then(() => this.syncNow());
	}

	private async syncNow(): Promise<void> {
		const scripts = this.scripts;
		let changed = false;
		// Saved slots only: a picker draft never downloads.
		for (const [family, needed] of this.usedFamilies(this.data.slots)) {
			if ((this.info(family)?.source ?? 'google') !== 'google') continue;
			const have = this.data.files[family];
			const tuples = [...new Set([...(have?.tuples ?? []), ...needed])];
			const wanted = [...new Set([...(have?.scripts ?? []), ...scripts])];
			if (have && tuples.length === have.tuples.length && wanted.length === have.scripts.length) continue;
			const progress = new Notice(`Downloading ${family}…`, 0);
			try {
				const blocks = (await fetchBlocks(family, tuples)).filter((b) => keepsBlock(b.label, wanted));
				const faces = await downloadBlocks(this.app.vault.adapter, this.fontsDir, family, blocks);
				this.data.files[family] = { tuples, scripts: wanted, faces };
				// New files on disk: a family that failed to load earlier gets another try.
				this.broken.delete(family);
				changed = true;
			} catch (e) {
				console.error('Font Tailor: download failed', family, e);
				new Notice(`Could not download ${family}. Check the connection. Font Tailor tries again on the next change or restart.`);
			} finally {
				progress.hide();
			}
		}
		if (!changed) return;
		await this.saveData(this.data);
		this.applyFonts();
		this.changed();
	}
}

/** A notice with an Undo button. */
function notify(message: string, undo: () => void): void {
	const frag = createFragment((f) => {
		const row = f.createDiv('ft-notice');
		row.createSpan({ cls: 'ft-notice-msg', text: message });
		const btn = row.createEl('button', { text: 'Undo', cls: 'ft-undo' });
		btn.addEventListener('click', (e) => {
			e.stopPropagation();
			undo();
			notice.hide();
		});
	});
	const notice = new Notice(frag, 6000);
}

/** One x-height ratio per font stack, weight and style. */
function ratioKey(r: Resolved): string {
	return `${fontStack(r)}|${r.weight}|${r.italic}`;
}
