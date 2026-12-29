import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {afterRun, failedStore, failedSuites, type FailedTest} from '../src/failed.js';
import type {RunState, SuiteState} from '../src/store.js';
import type {Suite} from '../src/suites.js';

const dir = mkdtempSync(path.join(tmpdir(), 'dev-failed-'));
after(() => rmSync(dir, {recursive: true, force: true}));
const suite = (name: string, files?: string[]): Suite => ({name, dir: `/r/${name}`, script: '', ...(files && {files})});
const state = (name: string, failures: SuiteState['failures'], status: SuiteState['status'] = failures.length ? 'failed' : 'passed'): RunState => ({
	phase: 'done',
	startedAt: 0,
	suites: [{name, planned: 1, states: [], status, failures}],
});
const A: FailedTest = {suite: 'a', file: 't/1.test.ts', name: 'one'};
const B: FailedTest = {suite: 'a', file: 't/2.test.ts', name: 'two'};
const C: FailedTest = {suite: 'b', file: 't/1.test.ts', name: 'three'};

test('kept per checkout, for the next process too', () => {
	failedStore(dir).set('/r', [A]);
	failedStore(dir).set('/other', [B]);
	assert.deepEqual(failedStore(dir).get('/r'), [A]);
	assert.deepEqual(failedStore(dir).get('/none'), []);
	// A folder cannot be made inside a file, whoever runs the test. (Under /proc Node's recursive mkdir never returns.)
	writeFileSync(path.join(dir, 'file'), '');
	const unwritable = failedStore(path.join(dir, 'file', 'nope'));
	unwritable.set('/r', [C]);
	assert.deepEqual(unwritable.get('/r'), [C]);
});

test('a run replaces what it covers and leaves the rest', () => {
	const before = [A, B, C];
	assert.deepEqual(afterRun(before, [suite('a')], state('a', []), false), [C]);
	assert.deepEqual(afterRun(before, [suite('a', ['t/1.test.ts'])], state('a', []), false), [B, C]);
	assert.deepEqual(afterRun(before, [suite('a')], state('a', []), true), before, 'a run narrowed by name proves nothing of the others');
	assert.deepEqual(afterRun([], [suite('a')], state('a', [{file: 't/1.test.ts', name: 'one'}, {file: 'x.test.ts', name: 'x.test.ts'}, {file: 'a', name: 'exited with code 1'}]), false), [A, {suite: 'a', file: 'x.test.ts'}]);
	assert.deepEqual(afterRun([A], [suite('a')], state('a', [{file: 'a', name: 'exited with code 1'}], 'error'), false), [A], 'a suite that broke off');
});

test('only the failed files, narrowed to the tests while each is known by name', () => {
	const all = [suite('a'), suite('b'), suite('c')];
	const got = failedSuites(all, [A, B, {...C, name: 'odd (name) [1]/x'}], () => true);
	assert.deepEqual(got.map(s => [s.name, s.files]), [['a', ['t/1.test.ts', 't/2.test.ts']], ['b', ['t/1.test.ts']]]);
	assert.ok(new RegExp(got[0]!.namePattern!).test('group two'));
	assert.ok(!new RegExp(got[0]!.namePattern!).test('two more'));
	assert.ok(new RegExp(got[1]!.namePattern!).test('odd (name) [1]/x'));
	assert.equal(failedSuites(all, [A, {suite: 'a', file: 't/2.test.ts'}], () => true)[0]?.namePattern, undefined);
	assert.deepEqual(failedSuites(all, [A], () => false), []);
});
