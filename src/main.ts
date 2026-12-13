import { Modal, Notice, Plugin, getLanguage, normalizePath, requestUrl } from 'obsidian';
import { BodyFonts, fontCss, fontStack } from './apply';
import { Backup, importBackup, restoreSnapshot, takeSnapshot } from './backup';
import { Changes, OnRollback, RollbackError } from './changes';
import { removeAll, removeFiles, writeFiles } from './files';
import { exportSettings, importSettings } from './backupUi';
import { loadCatalog } from './catalog';
import { FaceSet, FamilyFiles, PreviewFonts, downloadBlocks, fetchBlocks, tuple } from './fonts';
import { defaultScripts, keepsBlock } from './scripts';
import { FONT_FILE, IMPORT_FOLDER, SourceSettings, defaultSources, measureScripts, nodeFs, renders, scanDeviceFolders, scanSystem, scanVault } from './sources';
import { readFontFile } from './fontfile';
import { FontTailorSettingTab } from './settings';
import { FontInfo, Resolved, SLOT_IDS, SlotId, SlotValue, SlotValues, exRatio, loadSlots, nearestWeight, OLD_INSTALLER, resolve, sizeAdjust, usedBy } from './slots';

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
	/** Called after any change, so an open settings tab can redraw. */
	onChange: (() => void) | null = null;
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
	/** x-height / font-size per font and style, measured in the main window; NaN when it could not be. */
	private ratios = new Map<string, number>();
	/** A slot value the picker shows live while its size slider moves; not saved. */
	private draft: { slot: SlotId; value: SlotValue; font: FontInfo } | null = null;
	private warnedOldInstaller = false;
	/** All changes to `data` go through this queue, in order; it also tracks which Undo still works. */
	private changes = new Changes(() => this.data, (d) => this.saveData(d));
	/** Dialogs to close when the plugin unloads, so none can save after that. */
	readonly modals = new Set<Modal>();
	/** Set on unload, so work that finishes after it (a file read) stops. */
	unloaded = false;

	async onload() {
		const saved = (await this.loadData()) as Partial<Data> | null;
		this.data = { fonts: {}, files: {}, ...saved, slots: loadSlots(saved?.slots) };
		this.addSettingTab(new FontTailorSettingTab(this.app, this));
		this.addCommand({ id: 'export-settings', name: 'Export settings', callback: () => void exportSettings(this) });
		this.addCommand({ id: 'import-settings', name: 'Import settings', callback: () => importSettings(this) });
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
			this.unloaded = true;
			for (const m of [...this.modals]) m.close();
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

	info = (family: string): FontInfo | undefined => this.data.fonts[family] ?? (this.draft?.font.family === family ? this.draft.font : this.byName.get(family));

	/** The slots as they look now: the saved ones plus the picker's draft. */
	get slots(): SlotValues {
		return this.draft ? { ...this.data.slots, [this.draft.slot]: this.draft.value } : this.data.slots;
	}

	/** Shows `value` in `slot` everywhere without saving it; null ends the preview. */
	previewSlot(slot: SlotId, value: SlotValue | null, font?: FontInfo): void {
		this.draft = value && font ? { slot, value, font } : null;
		this.applyFonts();
		this.onChange?.();
	}

	get scripts(): string[] {
		return this.data.scripts ?? defaultScripts([getLanguage(), ...navigator.languages]);
	}

	get sources(): SourceSettings {
		return this.data.sources ?? defaultSources(this.app.vault.configDir);
	}

	async setSources(sources: SourceSettings): Promise<void> {
		await this.change(() => {
			this.data.sources = sources;
			this.local = null;
		});
		await this.getLocalFonts();
		this.onChange?.();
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
		const stale = (f: FontInfo) => {
			const used = this.data.fonts[f.family];
			return !!used && used.source === f.source && (used.origin ?? f.origin) === f.origin && JSON.stringify(used) !== JSON.stringify(f);
		};
		if (all.some(stale)) {
			// A background refresh: it must not retire the Undo of the user's last change.
			await this.change(() => {
				for (const f of all.filter(stale)) this.data.fonts[f.family] = f;
			}, { retire: false });
			this.applyFonts();
		}
		return all;
	}

	/** Copies font files into the vault's import folder, then rescans. Returns how many were imported. */
	async importFiles(files: File[]): Promise<number> {
		const adapter = this.app.vault.adapter;
		if (!(await adapter.exists(IMPORT_FOLDER))) await adapter.mkdir(IMPORT_FOLDER);
		const added: string[] = [];
		for (const file of files) {
			const target = normalizePath(`${IMPORT_FOLDER}/${file.name}`);
			try {
				if (!FONT_FILE.test(file.name)) throw new Error('not a font file');
				const buf = await file.arrayBuffer();
				// Rejects files that only look like fonts.
				await readFontFile(async (o, l) => new Uint8Array(buf, o, Math.max(0, Math.min(l, buf.byteLength - o))), file.name);
				if (await adapter.exists(target)) throw new Error('a file with this name is already there');
				await adapter.writeBinary(target, buf);
				added.push(target);
			} catch (e) {
				new Notice(`Skipped ${file.name}: ${e instanceof Error ? e.message : String(e)}`);
			}
		}
		// One change for the list of imported files and the import folder in Font sources; if it cannot be saved, the files written above go too.
		await this.change((_, onRollback) => {
			onRollback(() => removeAll(adapter, added));
			this.data.imported = [...(this.data.imported ?? []), ...added];
			if (!this.sources.vaultFolders.includes(IMPORT_FOLDER)) {
				this.data.sources = { ...this.sources, vaultFolders: [...this.sources.vaultFolders, IMPORT_FOLDER] };
				this.local = null;
			}
		});
		await this.getLocalFonts(true);
		this.onChange?.();
		return added.length;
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
	 * notice; files already missing are only dropped from the list. If the deletion cannot be saved, the
	 * files are written back.
	 */
	async deleteDownload(family: string): Promise<void> {
		const adapter = this.app.vault.adapter;
		const done = await this.change(async (live, onRollback) => {
			const files = this.data.files[family];
			if (!files || this.downloadUsers(family).length) return null;
			const saved = await removeFiles(adapter, [...new Set(files.faces.map((f) => f.file))]);
			onRollback(() => writeFiles(adapter, saved));
			delete this.data.files[family];
			this.estimates.clear();
			return { files, saved, live };
		});
		if (!done) return;
		const { files, saved, live } = done;
		this.onChange?.();
		const folder = files.faces[0]?.file.split('/').slice(0, -1).join('/');
		try {
			// recursive: the desktop adapter cannot remove even an empty folder without it. Checked empty first.
			if (folder && (await adapter.exists(folder)) && !(await adapter.list(folder)).files.length) await adapter.rmdir(folder, true);
		} catch (e) {
			console.error('Font Tailor: remove folder', folder, e);
		}
		this.notifyUndo(`Deleted ${family}`, live, async (onRollback) => {
			if (folder && !(await adapter.exists(folder))) await adapter.mkdir(folder);
			await writeFiles(adapter, saved);
			// If the Undo cannot be saved, the font stays deleted on disk too.
			onRollback(() => removeAll(adapter, [...saved.keys()]));
			this.data.files[family] = files;
			this.estimates.clear();
		}, () => this.onChange?.());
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

	/** Changes the slots, applies them and offers Undo in a notice. */
	async changeSlots(change: (slots: SlotValues) => void, message: string, font?: FontInfo): Promise<void> {
		const { prev, live } = await this.change((live) => {
			const prev = takeSnapshot(this.data);
			if (font) this.data.fonts[font.family] = font;
			change(this.data.slots);
			return { prev, live };
		});
		this.applied();
		this.offerUndo(message, prev, live);
	}

	/**
	 * Replaces the backed-up settings with an imported backup and offers Undo in a notice. If saving
	 * fails, the settings in memory go back to what they were (nothing was applied yet) and the error is rethrown.
	 */
	async restore(backup: Backup, name: string): Promise<void> {
		const { prev, live } = await this.changes.run((live) => {
			// Checked again here: Font sources may have changed since the file was read.
			const prev = importBackup(this.data, backup, this.sources.deviceFolders, nodeFs()?.path ?? null);
			return { prev, live };
		});
		this.local = null;
		this.applied();
		this.offerUndo(`Imported settings from ${name}`, prev, live);
	}

	/**
	 * Runs a change through the queue. If it cannot be saved, the data in memory is already back to its
	 * state before the change (so it matches data.json) and its file steps are put back; this says so and redraws, then rethrows.
	 */
	private change<T>(mutate: (live: () => boolean, onRollback: OnRollback) => T | Promise<T>, opts?: { retire?: boolean }): Promise<T> {
		return this.changes.run(mutate, opts).catch((e: unknown) => {
			console.error('Font Tailor: save', e);
			new Notice(`Could not save settings. ${e instanceof Error ? e.message : String(e)}${e instanceof RollbackError ? '' : ' Nothing was changed.'}`, 10000);
			cleanupNotice(e);
			this.onChange?.();
			throw e;
		});
	}

	/** A notice whose Undo puts back `prev`, as long as `live` says no later change has started. */
	private offerUndo(message: string, prev: Backup, live: () => boolean): void {
		let rescan = false;
		this.notifyUndo(message, live, () => {
			const before = this.data.fonts;
			restoreSnapshot(this.data, prev);
			// The snapshot can hold an older entry of a local font (moved files, new weights): scan again to refresh it.
			rescan = Object.values(this.data.fonts).some((f) => (f.source ?? 'google') !== 'google' && JSON.stringify(f) !== JSON.stringify(before[f.family]));
		}, () => {
			this.applied();
			if (rescan) void this.getLocalFonts(true);
		});
	}

	/**
	 * A notice with Undo. `live` is the Undo generation of the change it undoes: once any later change has
	 * started (slots, import, reset, languages, toggles, sources, deleted font), Undo does nothing. The Undo
	 * runs `restore` as a change of its own, then `after`.
	 */
	private notifyUndo(message: string, live: () => boolean, restore: (onRollback: OnRollback) => void | Promise<void>, after: () => void): void {
		// A later change started while this one was saving: there is nothing left to undo.
		if (!live()) {
			new Notice(message);
			return;
		}
		notify(message, () => {
			this.changes.undoIfLive(live, restore)?.then(after, (e) => {
				console.error('Font Tailor: undo', e);
				new Notice(`Could not undo. ${e instanceof Error ? e.message : String(e)}`);
				cleanupNotice(e);
			});
		});
	}

	/** Resolves once every change started so far has finished. */
	idle(): Promise<void> {
		return this.changes.idle();
	}

	async setScripts(ids: string[]): Promise<void> {
		await this.change(() => {
			this.data.scripts = ids;
		});
		this.applied();
	}

	async setPreviewCollapsed(on: boolean): Promise<void> {
		await this.change(() => {
			this.data.previewCollapsed = on;
		}, { retire: false });
	}

	/** After a change is saved: apply and redraw. */
	private applied(): void {
		this.applyFonts();
		this.onChange?.();
		this.sync();
	}

	private applyFonts(): void {
		this.faces.clear();
		this.body.clear();
		const before = JSON.stringify([...this.missing]);
		this.missing.clear();
		const adapter = this.app.vault.adapter;
		const main = this.app.workspace.containerEl.doc;
		for (const family of this.usedFamilies().keys()) {
			const info = this.info(family);
			const source = info?.source ?? 'google';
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
						this.faces.add(doc, family, src, d)?.load().catch(() => {
							if (this.missing.has(family)) return;
							this.missing.set(family, 'Font file is missing from the vault');
							this.onChange?.();
						});
					}
				}
			}
		}
		this.body.apply([...this.docs].map((d) => d.body), this.slots, this.info, this.adjust(), this.data.forceFonts === true);
		if (JSON.stringify([...this.missing]) !== before) this.onChange?.();
		void this.measureRatios();
	}

	/** font-size-adjust per slot (manual sizes and x-height matching); fonts not measured yet are left out. */
	adjust(): Partial<Record<SlotId, number>> {
		return sizeAdjust(this.slots, this.info, (r) => {
			const v = this.ratios.get(ratioKey(r));
			return v && v > 0 ? v : undefined;
		}, this.data.matchXHeight !== false);
	}

	async setMatchXHeight(on: boolean): Promise<void> {
		await this.change(() => {
			this.data.matchXHeight = on;
		});
		this.applied();
	}

	async setForceFonts(on: boolean): Promise<void> {
		await this.change(() => {
			this.data.forceFonts = on;
		});
		this.applied();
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
		}, this.data.matchXHeight !== false);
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
		this.onChange?.();
	}

	/** Slots that use the downloaded Google copy of a family. A local font of the same name does not count. */
	downloadUsers(family: string): SlotId[] {
		return (this.info(family)?.source ?? 'google') === 'google' ? usedBy(this.data.slots).get(family) ?? [] : [];
	}

	/** Does any slot currently resolve to this family? */
	inUse(family: string): boolean {
		return this.usedFamilies(this.data.slots).has(family);
	}

	/** Family to the css2 tuples its slots need. */
	private usedFamilies(values = this.slots): Map<string, Set<string>> {
		const used = new Map<string, Set<string>>();
		for (const id of SLOT_IDS) {
			const r = resolve(values, id, this.info);
			const font = r.family ? this.info(r.family) : undefined;
			if (!r.family || !font) continue;
			const weight = font.weights.includes(r.weight) ? r.weight : nearestWeight(font.weights, r.weight);
			const set = used.get(r.family) ?? new Set();
			// No true italic at this weight: fetch the upright and let the browser slant it.
			set.add(tuple(weight, r.italic && font.italics.includes(weight)));
			used.set(r.family, set);
		}
		return used;
	}

	/** Downloads whatever the slots and scripts need that is not on disk yet. Runs one at a time. */
	sync(): void {
		this.syncing = this.syncing.then(() => this.syncNow());
	}

	private async syncNow(): Promise<void> {
		const scripts = this.scripts;
		const got = new Map<string, FamilyFiles>();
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
				got.set(family, { tuples, scripts: wanted, faces });
			} catch (e) {
				console.error('Font Tailor: download failed', family, e);
				new Notice(`Could not download ${family}. Check the connection. Font Tailor tries again on the next change or restart.`);
			} finally {
				progress.hide();
			}
		}
		if (!got.size) return;
		await this.change(() => {
			for (const [family, files] of got) this.data.files[family] = files;
		}, { retire: false });
		this.applyFonts();
		this.onChange?.();
	}
}

/** A separate notice when a failed change also could not put its files back, so the user knows the vault differs from the settings. */
function cleanupNotice(e: unknown): void {
	if (!(e instanceof RollbackError)) return;
	const why = e.cleanup.map((x) => (x instanceof Error ? x.message : String(x))).join('; ');
	new Notice(`Some font files could not be put back as they were: ${why}`, 0);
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
