// Resolve hook for the tests. Nothing in the repository is touched.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const OBSIDIAN = new URL('./obsidian-stub.mjs', import.meta.url).href;

export function resolve(specifier, context, nextResolve) {
	if (specifier === 'obsidian') return { url: OBSIDIAN, shortCircuit: true };
	if (specifier.startsWith('.') && !/\.[cm]?[jt]sx?$/i.test(specifier) && context.parentURL) {
		const candidate = new URL(`${specifier}.ts`, context.parentURL);
		if (existsSync(fileURLToPath(candidate))) return { url: candidate.href, shortCircuit: true };
	}
	return nextResolve(specifier, context);
}
