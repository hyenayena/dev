import assert from 'node:assert/strict';
import test from 'node:test';

const check = (a: unknown, b: unknown): void => assert.deepEqual(a, b);

console.log('debug value 42');
test('diff', () => check({a: 1, b: [1, 2]}, {a: 1, b: [1, 3]}));
test('own message', () => {
	assert.equal(1, 2, 'the count');
});
test('a string thrown', () => {
	throw 'plain';
});
