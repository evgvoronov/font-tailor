/// <reference types="node" />
// styles.css stays free of !important, which Obsidian's plugin review flags. Run: npm test
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { findImportant } from '../lint-css.mjs';

void test('findImportant reports declarations and skips comments', () => {
	assert.deepEqual(findImportant('a {\n\tcolor: red !important;\n}\n/* not !important */\nb { color: red ! IMPORTANT }'), [2, 5]);
	assert.deepEqual(findImportant('/* a\n!important\n*/ a { color: red; }'), []);
});

void test('styles.css has no !important', () => {
	assert.deepEqual(findImportant(readFileSync(new URL('../styles.css', import.meta.url), 'utf8')), []);
});
