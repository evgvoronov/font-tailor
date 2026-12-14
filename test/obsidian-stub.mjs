// Stand-in for the 'obsidian' module plus the DOM helpers Obsidian adds to elements, on top of jsdom.
// The picker test drives the real picker with it; nothing here is shipped.
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true });
const { window } = dom;
const document = window.document;

for (const k of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'DocumentFragment', 'Text', 'getComputedStyle']) {
	Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true });
}
// A modern Chromium window: font-size-adjust is supported, so the picker's Size slider stays enabled.
window.CSS = { supports: () => true, escape: (s) => s };

/** Notices raised by the plugin, so a test can read the text and press Undo. */
export const notices = [];
globalThis.__notices = notices;
globalThis.createFragment = (cb) => {
	const frag = document.createDocumentFragment();
	cb(frag);
	return frag;
};

// The picker observes its list to load previews; the stub never loads anything.
globalThis.IntersectionObserver = class {
	observe() {}
	unobserve() {}
	disconnect() {}
};

function augment(Proto) {
	Proto.createEl = function (tag, o) {
		const opts = typeof o === 'string' ? { cls: o } : o ?? {};
		const el = (this.ownerDocument ?? this).createElement(tag);
		if (opts.cls) for (const c of [].concat(opts.cls)) for (const t of String(c).split(/\s+/)) if (t) el.classList.add(t);
		if (opts.text !== undefined) el.textContent = opts.text;
		if (opts.attr) for (const [k, v] of Object.entries(opts.attr)) el.setAttribute(k, String(v));
		for (const [k, v] of Object.entries(opts)) {
			if (k === 'cls' || k === 'text' || k === 'attr') continue;
			try { el[k] = v; } catch { /* read-only property */ }
		}
		this.appendChild(el);
		return el;
	};
	Proto.createDiv = function (o) { return this.createEl('div', o); };
	Proto.createSpan = function (o) { return this.createEl('span', o); };
	Proto.empty = function () { while (this.firstChild) this.removeChild(this.firstChild); };
	Proto.setText = function (t) { this.textContent = t; };
	Proto.appendText = function (t) { this.appendChild((this.ownerDocument ?? this).createTextNode(t)); };
	Proto.setAttr = function (k, v) { this.setAttribute(k, String(v)); };
	Proto.addClass = function (...c) { for (const x of c) for (const t of String(x).split(/\s+/)) if (t) this.classList.add(t); };
	Proto.addClasses = function (c) { for (const x of [].concat(c)) for (const t of String(x).split(/\s+/)) if (t) this.classList.add(t); };
	Proto.removeClasses = function (c) { for (const x of [].concat(c)) for (const t of String(x).split(/\s+/)) if (t) this.classList.remove(t); };
	Proto.removeClass = function (...c) { this.classList.remove(...c.filter(Boolean)); };
	Proto.toggleClass = function (c, on) { this.classList.toggle(c, !!on); };
	Proto.hasClass = function (c) { return this.classList.contains(c); };
	Proto.toggle = function (on) { this.style.display = on ? '' : 'none'; };
	Proto.setCssStyles = function (styles) { for (const [k, v] of Object.entries(styles)) this.style[k] = v; };
	Proto.detach = function () { this.remove(); };
	Object.defineProperty(Proto, 'doc', { get() { return this.nodeType === 9 ? this : this.ownerDocument; }, configurable: true });
	Object.defineProperty(Proto, 'win', { get() { return this.nodeType === 9 ? this.defaultView : this.ownerDocument.defaultView; }, configurable: true });
}
augment(window.Element.prototype);
augment(window.DocumentFragment.prototype);
augment(window.Document.prototype);
window.Element.prototype.scrollIntoView = function () {};

// ---------- Components ----------

export class App {}
export class DataAdapter {}
export class SettingDefinitionItem {}

export class ButtonComponent {
	constructor(container) {
		this.buttonEl = container.createEl('button');
	}
	setButtonText(t) { this.buttonEl.textContent = t; return this; }
	setIcon(icon) { setIcon(this.buttonEl, icon); return this; }
	setCta() { this.buttonEl.addClass('mod-cta'); return this; }
	setDestructive() { this.buttonEl.addClass('mod-warning'); return this; }
	setDisabled(on) { this.buttonEl.disabled = !!on; return this; }
	setTooltip(t) { setTooltip(this.buttonEl, t); return this; }
	onClick(cb) { this.buttonEl.addEventListener('click', (e) => cb(e)); return this; }
}

export class ExtraButtonComponent {
	constructor(container) { this.extraSettingsEl = container.createEl('button', { cls: 'extra-setting-button' }); }
	setIcon(icon) { setIcon(this.extraSettingsEl, icon); return this; }
	setTooltip(t) { setTooltip(this.extraSettingsEl, t); return this; }
	setDisabled(on) { this.extraSettingsEl.disabled = !!on; return this; }
	onClick(cb) { this.extraSettingsEl.addEventListener('click', (e) => cb(e)); return this; }
}

export class DropdownComponent {
	constructor(container) { this.selectEl = container.createEl('select'); }
	addOption(value, label) { this.selectEl.createEl('option', { value, text: label }); return this; }
	setValue(v) { this.selectEl.value = v; return this; }
	onChange(cb) { this.selectEl.addEventListener('change', () => cb(this.selectEl.value)); return this; }
}

export class SliderComponent {
	constructor(container) {
		this.sliderEl = container.createEl('input', { type: 'range' });
		this.min = 0; this.max = 100; this.step = 1; this.value = 0;
	}
	setLimits(min, max, step) { this.min = min; this.max = max; this.step = step; this.sliderEl.min = String(min); this.sliderEl.max = String(max); this.sliderEl.step = String(step); return this; }
	setValue(v) { this.value = v; this.sliderEl.value = String(v); return this; }
	getValue() { return Number(this.sliderEl.value); }
	setDisabled(on) { this.sliderEl.disabled = !!on; return this; }
}

export class ToggleComponent {
	constructor(container) { this.toggleEl = container.createEl('input', { type: 'checkbox' }); }
	setValue(on) { this.toggleEl.checked = !!on; return this; }
	getValue() { return this.toggleEl.checked; }
	setTooltip(t) { setTooltip(this.toggleEl, t); return this; }
	setDisabled(on) { this.toggleEl.disabled = !!on; return this; }
	onChange(cb) { this.toggleEl.addEventListener('change', () => cb(this.toggleEl.checked)); return this; }
}

export class Setting {
	constructor(container) {
		this.settingEl = container.createDiv('setting-item');
		this.infoEl = this.settingEl.createDiv('setting-item-info');
		this.nameEl = this.infoEl.createDiv('setting-item-name');
		this.descEl = this.infoEl.createDiv('setting-item-description');
		this.controlEl = this.settingEl.createDiv('setting-item-control');
		this.components = [];
	}
	setName(t) { this.nameEl.textContent = t; return this; }
	setDesc(t) { this.descEl.textContent = t; return this; }
	setTooltip(t) { setTooltip(this.settingEl, t); return this; }
	addButton(cb) { const c = new ButtonComponent(this.controlEl); this.components.push(c); cb(c); return this; }
	addToggle(cb) { const c = new ToggleComponent(this.controlEl); this.components.push(c); cb(c); return this; }
	addExtraButton(cb) { const c = new ExtraButtonComponent(this.controlEl); this.components.push(c); cb(c); return this; }
}

export class Modal {
	constructor(app) {
		this.app = app;
		this.scope = { register() {}, unregister() {} };
	}
	open() {
		this.modalEl = document.createElement('div');
		this.modalEl.classList.add('modal');
		document.body.appendChild(this.modalEl);
		this.contentEl = this.modalEl.createDiv('modal-content');
		this.onOpen?.();
	}
	close() {
		this.onClose?.();
		this.modalEl?.remove();
	}
}

export class PluginSettingTab {
	constructor(app, plugin) {
		this.app = app;
		this.plugin = plugin;
		this.containerEl = document.createElement('div');
	}
	display() {}
	hide() {}
}

export class Plugin {
	constructor(app, manifest) { this.app = app; this.manifest = manifest; }
	async loadData() { return null; }
	async saveData() {}
	registerEvent() {}
	register() {}
	registerInterval() {}
	addSettingTab() {}
}

export class Notice {
	constructor(content, timeout) {
		this.content = content;
		this.timeout = timeout;
		this.noticeEl = document.createElement('div');
		this.noticeEl.classList.add('notice');
		if (typeof content === 'string') this.noticeEl.textContent = content;
		else this.noticeEl.appendChild(content);
		document.body.appendChild(this.noticeEl);
		notices.push(this);
	}
	get message() { return this.noticeEl.textContent; }
	hide() { this.noticeEl.remove(); }
}

export class Menu {
	addItem() { return this; }
	showAtMouseEvent() {}
}

export const Platform = { isDesktop: true, isMobile: false };
export const requireApiVersion = () => true;
export const getLanguage = () => 'en';
export const normalizePath = (p) => String(p).replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\//, '');
export const requestUrl = async () => { throw new Error('no network in the harness'); };

export function setIcon(el, icon) {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('data-icon', icon);
	svg.setAttribute('viewBox', '0 0 24 24');
	el.appendChild(svg);
	return el;
}

export function setTooltip(el, text) {
	el.setAttribute('title', text);
	return el;
}

export { window, document, dom };
