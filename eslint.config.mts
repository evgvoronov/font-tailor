/// <reference types="node" />
import obsidianmd from 'eslint-plugin-obsidianmd';
import { DEFAULT_BRANDS } from 'eslint-plugin-obsidianmd/dist/lib/rules/ui/brands.js';
import globals from 'globals';
import { globalIgnores, defineConfig } from 'eslint/config';

export default defineConfig(
	globalIgnores([
		'node_modules',
		'dist',
		'esbuild.config.mjs',
		'version-bump.mjs',
		'lint-css.*',
		'versions.json',
		'main.js',
		'package.json',
		'package-lock.json',
		'tsconfig.json',
	]),
	{
		languageOptions: {
			globals: {
				...globals.browser,
			},
			parserOptions: {
				projectService: {
					allowDefaultProject: ['eslint.config.mts', 'manifest.json', 'test/*.ts'],
				},
				tsconfigRootDir: import.meta.dirname,
				extraFileExtensions: ['.json'],
			},
		},
	},
	...obsidianmd.configs.recommended,
	// "Google Fonts" is a product name; the brands option replaces the defaults, so extend them.
	// "x-height" is a type term that starts lowercase.
	{
		files: ['src/**'],
		rules: { 'obsidianmd/ui/sentence-case': ['warn', { enforceCamelCaseLower: true, brands: [...DEFAULT_BRANDS, 'Google Fonts'], ignoreRegex: ['x-height'] }] },
	},
	// Tests run in Node, not in Obsidian.
	{ files: ['test/**'], rules: { 'obsidianmd/no-nodejs-modules': 'off', 'obsidianmd/no-global-this': 'off' } },
	// The test loader and the Obsidian stub are plain Node modules, outside any tsconfig.
	{ files: ['test/**/*.mjs'], languageOptions: { parserOptions: { projectService: false } } },
);
