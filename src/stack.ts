import type { Resolved } from './slots';

// What Obsidian itself would use, so glyphs the chosen font lacks fall back to the user's normal font.
const FALLBACK: Record<Resolved['role'], string> = {
	text: 'var(--font-text-override), var(--font-text-theme), var(--font-default)',
	interface: 'var(--font-interface-override), var(--font-interface-theme), var(--font-default)',
	mono: 'var(--font-monospace-override), var(--font-monospace-theme), var(--font-monospace-default)',
};

/** A family name as a CSS string: backslashes and double quotes are escaped, so a name cannot break out of the quotes. */
export function quoted(family: string): string {
	return `"${family.replace(/[\\"]/g, '\\$&')}"`;
}

/**
 * CSS font-family for a resolved slot: its fonts in order, then what Obsidian would use.
 * The browser takes the first family that is installed and has a glyph for the character.
 */
export function fontStack(r: Resolved): string {
	if (!r.family) return FALLBACK[r.role];
	return [...[r.family, ...r.fallbacks].map(quoted), FALLBACK[r.role]].join(', ');
}
