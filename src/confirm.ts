import { App, ButtonComponent, Modal, Setting, requireApiVersion } from 'obsidian';

/** Asks before a destructive action; `ok` runs only after the confirm button. Escape or Cancel does nothing. */
export class ConfirmModal extends Modal {
	constructor(app: App, private question: string, private action: string, private ok: () => void) {
		super(app);
	}

	onOpen(): void {
		this.setTitle(this.question);
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText('Отмена').onClick(() => this.close()))
			.addButton((b) => destructive(b).setButtonText(this.action).onClick(() => {
				this.close();
				this.ok();
			}));
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/** setDestructive() is Obsidian 1.13+; before that the same look comes from the mod-warning class. */
export function destructive(b: ButtonComponent): ButtonComponent {
	if (requireApiVersion('1.13.0')) return b.setDestructive();
	b.buttonEl.addClass('mod-warning');
	return b;
}
