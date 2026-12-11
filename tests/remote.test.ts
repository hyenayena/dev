import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fromWire, mirrorStore, toWire} from '../src/remote.js';
import type {RunState} from '../src/store.js';

test('a run\'s state rides a call compactly and comes back the same, its times by age', () => {
	const state: RunState = {
		phase: 'running',
		startedAt: 1000,
		suites: [
			{name: 'core', planned: 4, states: ['pass', 'fail', 'skip', 'pending'], status: 'running', failures: [{file: 'a.test.ts', name: 'x', error: 'e'.repeat(5000)}], ms: 12},
			{name: 'task', planned: 0, states: [], status: 'pending', failures: [], note: 'waiting'},
		],
	};
	const wire = toWire(state, 1500);
	assert.equal(wire.age, 500);
	assert.equal(wire.suites[0]!.dots, 'pfs.');
	assert.equal(wire.suites[0]!.failures[0]!.error!.length, 1500);
	const back = fromWire(JSON.parse(JSON.stringify(wire)), 9500);
	assert.equal(back.startedAt, 9000);
	assert.deepEqual(back.suites[0]!.states, state.suites[0]!.states);
	assert.deepEqual(back.suites[1], state.suites[1]);
	const store = mirrorStore(back);
	let seen = 0;
	store.subscribe(() => void seen++);
	store.set({...back, phase: 'done'});
	assert.deepEqual([seen, store.get().phase], [1, 'done']);
});
