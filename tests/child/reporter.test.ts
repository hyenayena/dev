import assert from 'node:assert/strict';
import path from 'node:path';
import {test} from 'node:test';
import {collect, reporterScript, suiteFixtures} from '../helpers.js';

type Line = {dev: number; kind: string; name: string; file: string; ms: number; error?: string};

const run = async () => {
	const result = await collect(
		['--import', 'tsx', '--test', `--test-reporter=${reporterScript}`, '--test-reporter-destination=stdout', 'basic.fixture.ts', 'grouped.fixture.ts'],
		suiteFixtures,
	);
	return result.lines;
};

test('emits one NDJSON record per test and nothing else', async () => {
	const lines = await run();
	const all = lines.map(l => JSON.parse(l) as Line);
	assert.deepEqual(all.filter(r => r.kind === 'output'), [{dev: 1, kind: 'output', file: 'basic.fixture.ts', text: 'NOISE'}], 'printed text only for the file that failed');
	const records = all.filter(r => r.kind !== 'output');
	assert.ok(records.every(r => r.dev === 1));
	assert.deepEqual(
		records.map(r => `${r.kind}:${r.name}`).sort(),
		['fail:fails', 'pass:one', 'pass:passes', 'pass:two', 'skip:skipped', 'todo:todo'],
	);
});

test('suites are excluded, files are relative, errors are one line', async () => {
	const records = (await run()).map(l => JSON.parse(l) as Line).filter(r => r.kind !== 'output');
	assert.ok(!records.some(r => r.name === 'group'));
	assert.ok(records.every(r => r.file === 'basic.fixture.ts' || r.file === 'grouped.fixture.ts'));
	assert.equal(records.find(r => r.kind === 'fail')?.error, 'boom');
	assert.ok(records.every(r => typeof r.ms === 'number'));
});

test('a failure says why: the diff or the values, the code line, the calls in the project', async () => {
	const result = await collect(['--import', 'tsx', '--test', `--test-reporter=${reporterScript}`, '--test-reporter-destination=stdout', 'reasons.fixture.ts'], path.join(suiteFixtures, '..', 'reasons'));
	const records = result.lines.map(l => JSON.parse(l) as Line & {detail?: string; text?: string});
	const of = (name: string) => records.find(r => r.name === name);
	assert.equal(of('diff')?.error, 'Expected values to be strictly deep-equal:');
	const detail = of('diff')?.detail ?? '';
	assert.match(detail, /^\+ {5}2$/m);
	assert.match(detail, /^- {5}3$/m);
	assert.match(detail, /^> const check = .*assert\.deepEqual\(a, b\);$/m);
	assert.match(detail, /^at check reasons\.fixture\.ts:4:\d+\nat .*reasons\.fixture\.ts:7:\d+$/m);
	assert.doesNotMatch(detail, /node:internal|node_modules/);
	assert.equal(of('own message')?.error, 'the count');
	assert.match(of('own message')?.detail ?? '', /1 !== 2|actual: +1\nexpected: 2/);
	assert.equal(of('a string thrown')?.error, 'plain');
	assert.equal(records.at(-1)?.text, 'debug value 42');
});

test('a name pattern that matches nothing emits no file-level pass', async () => {
	const result = await collect(
		['--import', 'tsx', '--test', '--test-name-pattern=no such test anywhere', `--test-reporter=${reporterScript}`, '--test-reporter-destination=stdout', 'basic.fixture.ts'],
		suiteFixtures,
	);
	assert.deepEqual(result.lines, []);
});

test('a file that fails to load still counts as a failure', async () => {
	const result = await collect(
		['--import', 'tsx', '--test', `--test-reporter=${reporterScript}`, '--test-reporter-destination=stdout', 'broken.fixture.ts'],
		suiteFixtures,
	);
	const records = result.lines.map(l => JSON.parse(l) as Line);
	assert.ok(records.some(r => r.kind === 'fail' && r.file === 'broken.fixture.ts'));
});
