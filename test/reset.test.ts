/// <reference types="node" />
// The question before Reset all. Run: npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resetQuestion } from '../src/slots.ts';

void test('the reset question names the real count with the right word form', () => {
	assert.equal(resetQuestion(1), 'Сбросить 1 переопределение?');
	assert.equal(resetQuestion(3), 'Сбросить 3 переопределения?');
	assert.equal(resetQuestion(5), 'Сбросить 5 переопределений?');
	assert.equal(resetQuestion(11), 'Сбросить 11 переопределений?');
	assert.equal(resetQuestion(14), 'Сбросить 14 переопределений?');
	assert.equal(resetQuestion(21), 'Сбросить 21 переопределение?');
	assert.equal(resetQuestion(22), 'Сбросить 22 переопределения?');
});
