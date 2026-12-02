import assert from 'node:assert/strict';
import {chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {CARGO_MISSING_NOTE, CARGO_SKIPPED_BY_FILTER, collectDetails, findCargo, parseCargoLine, parseCargoScript} from '../src/cargo.js';
import {runTests} from '../src/runner.js';
import {spawnNode, type SpawnFn, type SpawnResult} from '../src/spawn.js';
import {createRunStore} from '../src/store.js';
import type {Suite} from '../src/suites.js';

const work = realpathSync(mkdtempSync(path.join(tmpdir(), 'dev-cargo-')));
after(() => rmSync(work, {recursive: true, force: true}));

const crate = path.join(work, 'mod');
mkdirSync(path.join(crate, 'host'), {recursive: true});
writeFileSync(path.join(crate, 'host', 'Cargo.toml'), '[package]\nname = "x"\n');
writeFileSync(path.join(work, 'Cargo.toml'), '[package]\nname = "outside"\n');

const SCRIPT = 'cargo test --locked --manifest-path host/Cargo.toml';
const ok: SpawnResult = {code: 0, signal: null, stderr: '', timedOut: false, aborted: false};

const LIBTEST = [
	'running 4 tests',
	'test protocol::frames ... ok',
	'test noise::handshake ... FAILED',
	'test slow ... ignored, needs network',
	'test path::inside ... ok',
	'',
	'failures:',
	'',
	'---- noise::handshake stdout ----',
	"thread 'noise::handshake' panicked at src/noise.rs:10:5:",
	'assertion failed: ok',
	'',
	'failures:',
	'    noise::handshake',
	'',
	'test result: FAILED. 2 passed; 1 failed; 1 ignored',
];

test('the cargo script is one fixed shape with a Cargo.toml inside the suite', () => {
	assert.equal(parseCargoScript(SCRIPT, crate), path.join(crate, 'host', 'Cargo.toml'));
	for (const bad of [
		'cargo test --manifest-path host/Cargo.toml',
		`${SCRIPT} --release`,
		'cargo test --locked --manifest-path ../Cargo.toml',
		`cargo test --locked --manifest-path ${path.join(crate, 'host', 'Cargo.toml')}`,
		'cargo test --locked --manifest-path host/Other.toml',
		'cargo test --locked --manifest-path host/Cargo.toml; rm -rf /',
		'cargo test --locked --manifest-path missing/Cargo.toml',
	]) {
		assert.throws(() => parseCargoScript(bad, crate), Error, bad);
	}
});

test('libtest lines become results and failure blocks become details', () => {
	const items = LIBTEST.map(l => parseCargoLine(l, 'host')).filter(x => x !== undefined);
	assert.deepEqual(
		items.map(i => [i.kind, i.name]),
		[
			['pass', 'protocol::frames'],
			['fail', 'noise::handshake'],
			['skip', 'slow'],
			['pass', 'path::inside'],
		],
	);
	assert.match(collectDetails(LIBTEST).get('noise::handshake') ?? '', /panicked at src\/noise\.rs/);
	assert.equal(parseCargoLine('test result: ok. 2 passed', 'host'), undefined);
});

test('findCargo takes the first executable cargo on an absolute PATH entry', () => {
	const bin = path.join(work, 'bin');
	mkdirSync(bin, {recursive: true});
	const cargo = path.join(bin, 'cargo');
	writeFileSync(cargo, '#!/bin/sh\n');
	chmodSync(cargo, 0o755);
	assert.equal(findCargo({PATH: `relative:${path.join(work, 'none')}:${bin}`}), cargo);
	assert.equal(findCargo({PATH: path.join(work, 'none')}), undefined);
});

const cargoSuite = (): Suite => ({name: 'mod', dir: crate, script: SCRIPT, kind: 'cargo', manifest: path.join(crate, 'host', 'Cargo.toml')});

test('without cargo the suite is skipped with a note and the run still passes', async () => {
	const store = createRunStore();
	const spawn: SpawnFn = async () => assert.fail('nothing is spawned');
	const outcome = await runTests({suites: [cargoSuite()], signal: new AbortController().signal, store, spawn, findCargo: () => undefined});
	assert.equal(outcome, 'ok');
	const s = store.get().suites[0]!;
	assert.deepEqual([s.name, s.status, s.note], ['mod (cargo)', 'skipped', CARGO_MISSING_NOTE]);
});

test('a name pattern skips the cargo suites', async () => {
	const store = createRunStore();
	const spawn: SpawnFn = async () => assert.fail('nothing is spawned');
	await runTests({suites: [cargoSuite()], signal: new AbortController().signal, store, spawn, namePattern: 'x', findCargo: () => '/bin/cargo'});
	assert.equal(store.get().suites[0]?.note, CARGO_SKIPPED_BY_FILTER);
});

test('cargo runs after the node suites, its results and failures land under its own label', async () => {
	const store = createRunStore();
	const order: string[] = [];
	let cargoArgs: string[] = [];
	let cargoEnv: Record<string, string | undefined> = {};
	const spawn: SpawnFn = async (args, options) => {
		if (options.command === '/fake/cargo') {
			order.push('cargo');
			cargoArgs = args;
			cargoEnv = options.env ?? {};
			for (const l of LIBTEST) options.onLine(l);
			return {...ok, code: 101};
		}
		if (args.some(a => a.endsWith('discover.ts'))) {
			options.onLine(JSON.stringify({dev: 1, kind: 'discovered', total: 1, files: 1}));
			return ok;
		}
		order.push('node');
		options.onLine(JSON.stringify({dev: 1, kind: 'pass', name: 'n', file: 'f.ts', ms: 1}));
		return ok;
	};
	const node: Suite = {name: 'mod', dir: crate, script: 'node --import tsx --test "t/*.test.ts"'};
	const outcome = await runTests({suites: [cargoSuite(), node], signal: new AbortController().signal, store, spawn, findCargo: () => '/fake/cargo'});
	assert.deepEqual(order, ['node', 'cargo']);
	assert.equal(outcome, 'failed');
	assert.deepEqual(cargoArgs, ['test', '--locked', '--manifest-path', path.join(crate, 'host', 'Cargo.toml'), '--color', 'never']);
	assert.equal(cargoEnv['CARGO_TERM_COLOR'], 'never');
	assert.match(cargoEnv['CARGO_TARGET_DIR'] ?? '', /yena-cargo\/mod$/);
	const byName = new Map(store.get().suites.map(s => [s.name, s]));
	assert.equal(byName.get('mod')?.status, 'passed');
	const c = byName.get('mod (cargo)')!;
	assert.equal(c.status, 'failed');
	assert.deepEqual(c.states, ['pass', 'fail', 'skip', 'pass']);
	assert.match(c.failures[0]?.error ?? '', /assertion failed/);
});

test('a compile failure is a suite error with the stderr tail', async () => {
	const store = createRunStore();
	const spawn: SpawnFn = async () => ({...ok, code: 101, stderr: 'error[E0425]: cannot find value `x`\nerror: could not compile `x`'});
	const outcome = await runTests({suites: [cargoSuite()], signal: new AbortController().signal, store, spawn, findCargo: () => '/fake/cargo'});
	assert.equal(outcome, 'failed');
	const s = store.get().suites[0]!;
	assert.equal(s.status, 'error');
	assert.equal(s.note, 'cargo test did not run the tests');
	assert.match(s.failures[0]?.error ?? '', /could not compile/);
});

test('a fake cargo on disk runs through the real spawn', async () => {
	const bin = path.join(work, 'fakebin');
	mkdirSync(bin, {recursive: true});
	const cargo = path.join(bin, 'cargo');
	writeFileSync(cargo, `#!/bin/sh\nprintf '%s\\n' 'running 1 test' 'test a::b ... ok' 'test result: ok. 1 passed'\n`);
	chmodSync(cargo, 0o755);
	const store = createRunStore();
	const outcome = await runTests({suites: [cargoSuite()], signal: new AbortController().signal, store, spawn: spawnNode, findCargo: () => cargo});
	assert.equal(outcome, 'ok');
	assert.deepEqual(store.get().suites[0]?.states, ['pass']);
});
