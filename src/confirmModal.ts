import { App, ButtonComponent, Modal, requireApiVersion } from 'obsidian';

/** Asks before a change; the action button comes first, as in Obsidian's own dialogs. */
export class ConfirmModal extends Modal {
	closed = false;
	private confirmed = false;
	/** Called when the dialog closes, with whether the action button closed it. */
	onClosed: ((confirmed: boolean) => void) | null = null;

	/** `openSet` holds the dialogs the plugin closes when it unloads. */
	constructor(app: App, private openSet: Set<Modal>, title: string, private text: string, private action: string, private onConfirm: () => void) {
		super(app);
		this.setTitle(title);
	}

	onOpen(): void {
		this.openSet.add(this);
		this.contentEl.setText(this.text);
		const buttons = this.modalEl.createDiv('modal-button-container');
		destructive(new ButtonComponent(buttons)).setButtonText(this.action).onClick(() => {
			this.confirmed = true;
			this.close();
			this.onConfirm();
		});
		new ButtonComponent(buttons).setButtonText('Cancel').onClick(() => this.close());
	}

	onClose(): void {
		this.closed = true;
		this.openSet.delete(this);
		this.contentEl.empty();
		this.modalEl.querySelector('.modal-button-container')?.remove();
		this.onClosed?.(this.confirmed);
	}
}

/** setDestructive() is Obsidian 1.13+; before that the same look comes from the mod-warning class. */
export function destructive(b: ButtonComponent): ButtonComponent {
	if (requireApiVersion('1.13.0')) return b.setDestructive();
	b.buttonEl.addClass('mod-warning');
	return b;
}
