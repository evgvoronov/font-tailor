// Fails when styles.css uses !important, which Obsidian's plugin review flags. Run: npm run lint:css
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** 1-based line numbers of !important declarations; comments are skipped. */
export function findImportant(css) {
	const code = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
	return code.split('\n').flatMap((line, i) => (/!\s*important/i.test(line) ? [i + 1] : []));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const lines = findImportant(readFileSync(new URL('./styles.css', import.meta.url), 'utf8'));
	for (const n of lines) console.error(`styles.css:${n}: avoid !important, raise selector specificity instead`);
	process.exit(lines.length ? 1 : 0);
}
