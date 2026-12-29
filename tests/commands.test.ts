import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import type {CommandContext, EventBus, MountControl, StyledBlock, StyledSpan} from '../../../src/api.js';
import {plainLines, renderStyled, type ActivityReport} from '../src/deps/core.js';
import {createDevCommand, type DevUi} from '../src/commands.js';
import type {SpawnFn} from '../src/spawn.js';

const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'dev-commands-')));
after(() => rmSync(root, {recursive: true, force: true}));
mkdirSync(path.join(root, 'modules', 'a'), {recursive: true});
writeFileSync(path.join(root, 'package.json'), JSON.stringify({scripts: {test: 'node --test "t/*.test.ts"', typecheck: 'tsc --noEmit'}}));
mkdirSync(path.join(root, 'node_modules', 'typescript', 'bin'), {recursive: true});
writeFileSync(path.join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '');
writeFileSync(path.join(root, 'modules', 'a', 'package.json'), JSON.stringify({scripts: {test: 'node --test "t/*.test.ts"', typecheck: 'tsc -p .'}}));

const done = {code: 0, signal: null, stderr: '', timedOut: false, aborted: false};
const line = (kind: string): string => JSON.stringify({dev: 1, kind, name: 'x', file: 'f', ms: 1});

const spawn: SpawnFn = async (args, options) => {
	if (args.some(a => a.endsWith('discover.ts'))) options.onLine(JSON.stringify({dev: 1, kind: 'discovered', total: 2, files: 1}));
	else {
		options.onLine(line('pass'));
		options.onLine(line('pass'));
	}
	return done;
};

const noUi = (): Promise<DevUi> => Promise.reject(new Error('the UI must not load'));

function context(extra: Partial<CommandContext> = {}) {
	const printed: string[] = [];
	const ctx: CommandContext = {print: t => void printed.push(t), clear: () => {}, exit: () => {}, ...extra};
	return {printed, ctx};
}

test('dev and dev help show the help through ctx.showHelp, or print the usage without it', async () => {
	const command = createDevCommand({root, loadUi: noUi, spawn});
	for (const args of [[], ['help']]) {
		let shown = 0;
		const withHelp = context({showHelp: () => void shown++});
		await command.run(args, withHelp.ctx);
		assert.equal(shown, 1);
		assert.deepEqual(withHelp.printed, []);
		const {printed, ctx} = context();
		await command.run(args, ctx);
		assert.deepEqual(printed, ['dev <subcommand>']);
	}
});

test('unknown subcommands and extra arguments are usage errors', async () => {
	const command = createDevCommand({root, loadUi: noUi, spawn});
	await assert.rejects(async () => command.run(['nope'], context().ctx), {message: 'Unknown subcommand: nope. Usage: dev test|typecheck|check [suite…] [--file <path>]… [--name <pattern>] [--failed] [--changed] [--at <folder>]'});
	await assert.rejects(async () => command.run(['test', '--bogus'], context().ctx), {message: 'Unknown option: --bogus'});
	await assert.rejects(async () => command.run(['typecheck', '--name', 'x'], context().ctx), /apply to tests/);
	await assert.rejects(async () => command.run(['test', 'zzz'], context().ctx), {message: 'Unknown test suite: zzz. Known: host, a'});
});

test('without mount the summary is printed at the end', async () => {
	const command = createDevCommand({root, loadUi: noUi, spawn});
	const {printed, ctx} = context();
	await command.run(['test', 'a'], ctx);
	assert.match(printed[0] as string, /^Running 1 test suite/);
	assert.match(printed.at(-1) as string, /^Tests: 2\/2 passed · 0 failed · 0 skipped/);
});

test('a second run while one is active is refused', async () => {
	let release: () => void = () => {};
	const gate = new Promise<void>(resolve => (release = resolve));
	const slow: SpawnFn = async (args, options) => {
		await gate;
		return spawn(args, options);
	};
	const command = createDevCommand({root, loadUi: noUi, spawn: slow});
	const first = command.run(['test', 'a'], context().ctx);
	await assert.rejects(async () => command.run(['test'], context().ctx), {message: 'A dev run is already in progress'});
	release();
	await first;
	await command.run(['test', 'a'], context().ctx);
});

test('with mount the view goes to the panel, is closed after the run and the summary follows', async () => {
	const events: string[] = [];
	let finishMount: () => void = () => {};
	const control: MountControl = {
		close: () => {
			events.push('close');
			finishMount();
		},
		host: {isFocused: () => true, columns: () => 40, subscribe: () => () => {}, move: () => false, isHostKey: () => false},
	};
	const ui: DevUi = {
		buildTestView: () => {
			events.push('build');
			return {};
		},
	};
	const command = createDevCommand({root, loadUi: async () => ui, spawn});
	const {printed, ctx} = context({
		mount: (build, options) => {
			events.push(`mount:${options?.target}`);
			build(control);
			return new Promise<void>(resolve => (finishMount = resolve));
		},
		print: t => void printed.push(t),
	});
	await command.run(['test', 'a'], ctx);
	assert.deepEqual(events, ['mount:panel', 'build', 'close']);
	assert.match(printed.at(-1) as string, /^Tests: 2\/2 passed/);
});

test('ctx.signal abort cancels the running tests and releases the lock', async () => {
	let aborted = false;
	let hung = false;
	let started: () => void = () => {};
	const running = new Promise<void>(resolve => (started = resolve));
	const waiting: SpawnFn = async (args, options) => {
		if (args.some(a => a.endsWith('discover.ts'))) return spawn(args, options);
		if (hung) return spawn(args, options);
		hung = true;
		started();
		await new Promise<void>(resolve => options.signal?.addEventListener('abort', () => resolve(), {once: true}));
		aborted = options.signal?.aborted === true;
		return {...done, aborted: true};
	};
	const command = createDevCommand({root, loadUi: noUi, spawn: waiting});
	const ac = new AbortController();
	const {printed, ctx} = context({signal: ac.signal});
	const run = command.run(['test', 'a'], ctx);
	await running;
	ac.abort();
	await run;
	assert.equal(aborted, true);
	assert.ok(printed.length > 0);
	await command.run(['test', 'a'], context().ctx);
});

test('an already aborted ctx.signal aborts before the tests start', async () => {
	let seen: boolean | undefined;
	const probe: SpawnFn = async (args, options) => {
		if (!args.some(a => a.endsWith('discover.ts'))) seen = options.signal?.aborted;
		return spawn(args, options);
	};
	const command = createDevCommand({root, loadUi: noUi, spawn: probe});
	const ac = new AbortController();
	ac.abort();
	await command.run(['test', 'a'], context({signal: ac.signal}).ctx);
	assert.notEqual(seen, false);
});

test('the abort listener is removed after the run', async () => {
	const added: string[] = [];
	const removed: string[] = [];
	const signal = {
		aborted: false,
		addEventListener: (t: string) => void added.push(t),
		removeEventListener: (t: string) => void removed.push(t),
	} as unknown as AbortSignal;
	const command = createDevCommand({root, loadUi: noUi, spawn});
	await command.run(['test', 'a'], context({signal}).ctx);
	assert.deepEqual(added, ['abort']);
	assert.deepEqual(removed, ['abort']);
});

const isTsc = (args: string[]): boolean => args[0]?.endsWith('tsc') === true;
const failingTsc: SpawnFn = async (args, options) => {
	if (!isTsc(args)) return spawn(args, options);
	options.onLine('a.ts(1,1): error TS1005: oops');
	return {...done, code: 2};
};

test('typecheck prints one line per suite and a summary', async () => {
	const command = createDevCommand({root, loadUi: noUi, spawn: async () => done});
	const {printed, ctx} = context();
	await command.run(['typecheck'], ctx);
	assert.match(printed[0] as string, /^Typechecking 2 suites/);
	assert.match(printed[1] as string, /^✔ host typecheck · /);
	assert.match(printed.at(-1) as string, /^Typecheck: 2\/2 passed · 0 failed · /);
});

test('with printStyled the typecheck lines are styled blocks, aligned for the human and plain-identical', async () => {
	const styled: StyledBlock[][] = [];
	const spansOf = (b: StyledBlock | undefined): StyledSpan[] => (b?.kind === 'line' ? b.spans.map(s => (typeof s === 'string' ? {text: s} : s)) : []);
	const command = createDevCommand({root, loadUi: noUi, spawn: failingTsc});
	const {printed, ctx} = context({printStyled: blocks => void styled.push([...blocks])});
	await command.run(['check'], ctx);
	assert.deepEqual(printed, ['Typechecking 2 suites...']);
	const suiteLines = styled.slice(0, 2).map(b => plainLines(b));
	assert.ok(suiteLines.every(l => /^✖ (host|a) typecheck · 1 error · \S+$/.test(l[0] as string)));
	assert.ok(suiteLines.every(l => l[1] === '  a.ts(1,1): error TS1005: oops'));
	const a = styled.slice(0, 2).find(b => plainLines(b)[0]?.startsWith('✖ a '))!;
	assert.match(renderStyled(a, 80, {color: false}).replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g'), '').split('\n')[0] as string, /^✖ a {4}typecheck · /);
	const head = spansOf(a[0]);
	assert.equal(head[0]?.tone, 'error');
	assert.equal(head.find(s => s.text === 'a')?.bold, true);
	assert.equal(head.find(s => s.text === '1 error')?.tone, 'error');
	assert.equal(head.find(s => s.decor === true)?.text, '   ');
	assert.equal(spansOf(a[1]).some(s => s.tone !== undefined), false);
	const total = styled[2]!;
	assert.match(plainLines(total)[0] as string, /^Typecheck: 0\/2 passed · 2 failed · \S+$/);
	assert.equal(spansOf(total[0])[0]?.bold, true);
	assert.equal(spansOf(total[0]).find(s => s.text === '0/2 passed')?.tone, 'ok');
	assert.equal(spansOf(total[0]).find(s => s.text === '2 failed')?.tone, 'error');
	assert.deepEqual(plainLines(styled[3]), ['Tests skipped: the typecheck did not pass']);
	assert.equal(spansOf(styled[3]![0])[0]?.tone, 'warn');
});

test('check runs the tests only after a passing typecheck', async () => {
	const order: string[] = [];
	const tracking: SpawnFn = async (args, options) => {
		order.push(isTsc(args) ? 'tsc' : 'test');
		return spawn(args, options);
	};
	const command = createDevCommand({root, loadUi: noUi, spawn: tracking});
	const {printed, ctx} = context();
	await command.run(['check', 'a'], ctx);
	assert.equal(order[0], 'tsc');
	assert.ok(order.includes('test'));
	assert.match(printed.at(-1) as string, /^Tests: 2\/2 passed/);

	order.length = 0;
	const failing = createDevCommand({root, loadUi: noUi, spawn: failingTsc});
	const second = context();
	await failing.run(['check', 'a'], second.ctx);
	assert.match(second.printed.join('\n'), /Tests skipped: the typecheck did not pass/);
	assert.ok(!second.printed.join('\n').includes('Running'));
});

test('headless failures throw after the summary, the UI keeps printing only', async () => {
	const command = createDevCommand({root, loadUi: noUi, spawn: failingTsc});
	const headless = context({headless: true});
	await assert.rejects(async () => command.run(['typecheck', 'a'], headless.ctx), {message: '1 suite failed'});
	assert.match(headless.printed.at(-1) as string, /^Typecheck: 0\/1 passed · 1 failed/);
	const ui = context();
	await command.run(['typecheck', 'a'], ui.ctx);

	const failingTest: SpawnFn = async (args, options) => (args.some(a => a.endsWith('discover.ts')) ? spawn(args, options) : {...done, code: 1});
	const tests = createDevCommand({root, loadUi: noUi, spawn: failingTest});
	const run = context({headless: true});
	await assert.rejects(async () => tests.run(['test', 'a'], run.ctx), /suites? failed$/);
	assert.match(run.printed.at(-1) as string, /^Tests:/);
	await tests.run(['test', 'a'], context().ctx);

	await assert.rejects(async () => command.run(['check', 'a'], context({headless: true}).ctx), {message: '1 suite failed'});
	await createDevCommand({root, loadUi: noUi, spawn}).run(['test', 'a'], context({headless: true}).ctx);
});

test('signal handlers exist only during a headless run and abort it', async () => {
	const counts = (): number[] => ['SIGINT', 'SIGTERM', 'SIGHUP'].map(s => process.listenerCount(s));
	const before = counts();
	let during: number[] = [];
	let sawAbort = false;
	const watching: SpawnFn = async (args, options) => {
		if (!isTsc(args)) return spawn(args, options);
		during = counts();
		process.emit('SIGHUP');
		sawAbort = options.signal?.aborted === true;
		return {...done, code: null, aborted: true};
	};
	const command = createDevCommand({root, loadUi: noUi, spawn: watching});
	await assert.rejects(async () => command.run(['typecheck', 'a'], context({headless: true}).ctx), /failed$/);
	assert.deepEqual(during, before.map(n => n + 1));
	assert.equal(sawAbort, true);
	assert.deepEqual(counts(), before);

	let uiDuring: number[] = [];
	const uiWatch: SpawnFn = async () => {
		uiDuring = counts();
		return done;
	};
	await createDevCommand({root, loadUi: noUi, spawn: uiWatch}).run(['typecheck', 'a'], context().ctx);
	assert.deepEqual(uiDuring, before);
});

test('the run lock is shared by typecheck and check and released after a refused or failed start', async () => {
	let release: () => void = () => {};
	const gate = new Promise<void>(resolve => (release = resolve));
	const slow: SpawnFn = async (args, options) => {
		await gate;
		return spawn(args, options);
	};
	const command = createDevCommand({root, loadUi: noUi, spawn: slow});
	const first = command.run(['typecheck', 'a'], context().ctx);
	for (const sub of ['test', 'check', 'typecheck']) {
		await assert.rejects(async () => command.run([sub, 'a'], context().ctx), {message: 'A dev run is already in progress'}, sub);
	}
	release();
	await Promise.resolve(first).catch(() => undefined);
	await assert.rejects(async () => command.run(['typecheck', 'nope'], context().ctx), /Unknown test suite/);
	await assert.rejects(async () => command.run(['check', 'nope'], context().ctx), /Unknown test suite/);
});

test('each subcommand shows its own usage', () => {
	const usages = createDevCommand({root, loadUi: noUi, spawn}).subcommands!.map(s => s.usage);
	assert.deepEqual(usages, [
		'dev test [suite…] [--file <path>]… [--name <pattern>] [--failed] [--changed] [--at <folder>]',
		'dev typecheck [suite…] [--changed] [--at <folder>]',
		'dev check [suite…] [--file <path>]… [--name <pattern>] [--failed] [--changed] [--at <folder>]',
	]);
});

test('--failed runs again only what failed, until it passes', async () => {
	mkdirSync(path.join(root, 'modules', 'a', 't'), {recursive: true});
	writeFileSync(path.join(root, 'modules', 'a', 't', 'again.test.ts'), '');
	let fails = true;
	const seen: string[][] = [];
	const flaky: SpawnFn = async (args, options) => {
		if (args.some(a => a.endsWith('discover.ts'))) return done;
		seen.push(args);
		options.onLine(JSON.stringify({dev: 1, kind: fails ? 'fail' : 'pass', name: 'again (1)', file: 't/again.test.ts', ms: 1, error: 'first', detail: '+ 1\n- 2\nat t/again.test.ts:3:4'}));
		options.onLine(JSON.stringify({dev: 1, kind: 'output', file: 't/again.test.ts', text: 'printed'}));
		return {...done, code: fails ? 1 : 0};
	};
	const command = createDevCommand({root, loadUi: noUi, spawn: flaky});
	const go = async (...args: string[]): Promise<string> => {
		const c = context();
		await command.run(args, c.ctx);
		return c.printed.join('\n');
	};
	assert.equal(await go('test', '--failed'), 'No failed tests to run again');
	const out = await go('test', 'a');
	assert.match(out, /› again \(1\)\n {2}first\n {4}\+ 1\n {4}- 2\n {4}at t\/again\.test\.ts:3:4\n {2}printed by t\/again\.test\.ts:\n {4}printed/);
	fails = false;
	await go('check', '--failed');
	assert.deepEqual(seen.at(-1)!.slice(-2), ['--test-name-pattern=(?:^| )(?:again \\(1\\))$', 't/again.test.ts']);
	assert.equal(await go('test', '--failed'), 'No failed tests to run again');
	await assert.rejects(go('typecheck', '--failed'), /apply to tests/);
});

test('--at checks another checkout and says which', async () => {
	const other = realpathSync(mkdtempSync(path.join(tmpdir(), 'dev-at-')));
	writeFileSync(path.join(other, 'package.json'), JSON.stringify({scripts: {test: 'node --test "t/*.test.ts"'}}));
	const cwds: string[] = [];
	const command = createDevCommand({root, at: f => (assert.equal(f, 'web'), other), loadUi: noUi, spawn: (args, o) => (cwds.push(o.cwd), spawn(args, o))});
	const {printed, ctx} = context();
	await command.run(['test', '--at', 'web'], ctx);
	assert.equal(printed[0], `Checking ${other}`);
	assert.ok(cwds.every(d => d === other));
	rmSync(other, {recursive: true, force: true});
	await assert.rejects(async () => createDevCommand({root, loadUi: noUi, spawn}).run(['test', '--at', 'x'], context().ctx), /--at is not available/);
});

test('several suites run in one go, in suite order', async () => {
	const cwds: string[] = [];
	const tracking: SpawnFn = async (args, options) => {
		if (!args.some(a => a.endsWith('discover.ts'))) cwds.push(options.cwd);
		return spawn(args, options);
	};
	const command = createDevCommand({root, loadUi: noUi, spawn: tracking, parallel: () => undefined});
	await command.run(['test', 'a', 'host', 'a'], context().ctx);
	assert.deepEqual(cwds, [root, path.join(root, 'modules', 'a')]);
});

test('--file runs only the given files in the suite that holds them, --name filters by test name', async () => {
	mkdirSync(path.join(root, 'modules', 'a', 't'), {recursive: true});
	writeFileSync(path.join(root, 'modules', 'a', 't', 'one.test.ts'), '');
	const runs: {cwd: string; args: string[]}[] = [];
	let discovered = 0;
	const tracking: SpawnFn = async (args, options) => {
		if (args.some(a => a.endsWith('discover.ts'))) discovered++;
		else runs.push({cwd: options.cwd, args});
		return spawn(args, options);
	};
	const command = createDevCommand({root, loadUi: noUi, spawn: tracking});
	await command.run(['test', '--file', 'modules/a/t/one.test.ts'], context().ctx);
	assert.equal(runs.length, 1);
	assert.equal(runs[0]!.cwd, path.join(root, 'modules', 'a'));
	assert.deepEqual(runs[0]!.args.slice(-1), [path.join('t', 'one.test.ts')]);
	assert.ok(!runs[0]!.args.includes('t/*.test.ts'));

	runs.length = 0;
	await command.run(['test', 'a', '--file=t/one.test.ts', '--name', 'only this'], context().ctx);
	assert.ok(runs[0]!.args.includes('--test-name-pattern=only this'));
	assert.equal(discovered, 1);

	await assert.rejects(async () => command.run(['test', 'host', '--file', 'modules/a/t/one.test.ts'], context().ctx), {message: 'modules/a/t/one.test.ts is not in suite host'});
	await assert.rejects(async () => command.run(['test', '--file', 'nope.test.ts'], context().ctx), {message: 'No such test file: nope.test.ts'});
	await assert.rejects(async () => command.run(['test', '--file', 'package.json'], context().ctx), {message: 'Not a test file: package.json'});
});

test('runs through the console bridge (ctx.signal) print the summary without bars', async () => {
	const command = createDevCommand({root, loadUi: noUi, spawn});
	const bridged = context({signal: new AbortController().signal});
	await command.run(['test', 'a'], bridged.ctx);
	const plain = context();
	await command.run(['test', 'a'], plain.ctx);
	const braille = /[\u2800-\u28ff]/;
	assert.ok(!braille.test(bridged.printed.at(-1) as string));
	assert.ok(braille.test(plain.printed.at(-1) as string));
	// The yena app's runs carry a signal (Esc stops them) and still show the bars.
	const app = context({signal: new AbortController().signal, origin: 'ui'});
	await command.run(['test', 'a'], app.ctx);
	assert.ok(braille.test(app.printed.at(-1) as string));
});

test('a root given as a function is asked on every run, and its error ends the run cleanly', async () => {
	let calls = 0;
	let fail = true;
	const command = createDevCommand({
		root: () => {
			calls++;
			if (fail) throw new Error('No yena working copy in /workplace/yena');
			return root;
		},
		loadUi: noUi,
		spawn,
	});
	await assert.rejects(async () => command.run(['test', 'a'], context().ctx), /No yena working copy in \/workplace\/yena/);
	fail = false;
	const {printed, ctx} = context();
	await command.run(['test', 'a'], ctx);
	assert.equal(calls, 2);
	assert.match(printed.at(-1) as string, /^Tests: 2\/2 passed/);
});

test('a --name that matches no test prints a warning, the exit status is unchanged', async () => {
	const none: SpawnFn = async (args, options) => (args.some(a => a.endsWith('discover.ts')) ? spawn(args, options) : done);
	const command = createDevCommand({root, loadUi: noUi, spawn: none});
	const matched = context();
	await command.run(['test', 'a', '--name', 'zzz'], matched.ctx);
	assert.ok(matched.printed.some(p => p.includes('No test matched --name zzz')));
	const plain = context();
	await createDevCommand({root, loadUi: noUi, spawn}).run(['test', 'a', '--name', 'zzz'], plain.ctx);
	assert.ok(!plain.printed.some(p => p.includes('No test matched')));
});

test('a dev run reports its activity in order and works without a bus', async () => {
	const reports: ActivityReport[] = [];
	const events = {emit: (_topic: string, payload: unknown) => void reports.push(payload as ActivityReport)} as unknown as EventBus;
	const command = createDevCommand({root, loadUi: noUi, spawn, events});
	await command.run(['check', 'a'], context().ctx);
	assert.ok(reports.length >= 3);
	assert.ok(reports.every(r => r.source === 'dev' && r.id === 'run' && r.label === 'dev check'));
	assert.equal(reports[0]?.state, 'running');
	assert.deepEqual(
		reports.filter(r => r.detail === 'typecheck').map(r => r.done),
		[0, 1],
	);
	assert.ok(reports.some(r => r.detail === 'tests' && r.done === 2 && r.total === 2));
	assert.equal(reports.at(-1)?.state, 'ok');
	await createDevCommand({root, loadUi: noUi, spawn}).run(['test', 'a'], context().ctx);
});

test('a failing run ends as failed', async () => {
	const reports: ActivityReport[] = [];
	const events = {emit: (_topic: string, payload: unknown) => void reports.push(payload as ActivityReport)} as unknown as EventBus;
	const bad: SpawnFn = async () => {
		throw new Error('spawn failed');
	};
	await Promise.resolve(createDevCommand({root, loadUi: noUi, spawn: bad, events}).run(['test', 'a'], context().ctx)).catch(() => {});
	assert.equal(reports.at(-1)?.state, 'failed');
});

test('dev activity reports never carry the arguments of the run', async () => {
	const reports: ActivityReport[] = [];
	const events = {emit: (_topic: string, payload: unknown) => void reports.push(payload as ActivityReport)} as unknown as EventBus;
	await createDevCommand({root, loadUi: noUi, spawn, events}).run(['test', 'a', '--name', 'hunter2-pattern'], context().ctx);
	assert.ok(reports.length > 0);
	assert.equal(/hunter2/.test(JSON.stringify(reports)), false);
});

test('a cargo suite skipped without cargo does not fail the run', async () => {
	mkdirSync(path.join(root, 'modules', 'rusty', 'host'), {recursive: true});
	writeFileSync(path.join(root, 'modules', 'rusty', 'host', 'Cargo.toml'), '[package]\n');
	writeFileSync(path.join(root, 'modules', 'rusty', 'package.json'), JSON.stringify({scripts: {test: 'node --test "t/*.test.ts"', 'test:cargo': 'cargo test --locked --manifest-path host/Cargo.toml'}}));
	const saved = process.env['PATH'];
	process.env['PATH'] = '';
	try {
		const command = createDevCommand({root, loadUi: noUi, spawn});
		const {printed, ctx} = context();
		await command.run(['test', 'rusty'], {...ctx, headless: true});
		assert.match(printed.join('\n'), /cargo not found/);
	} finally {
		process.env['PATH'] = saved;
		rmSync(path.join(root, 'modules', 'rusty'), {recursive: true, force: true});
	}
});

test('in a yena app the test view asks the run\'s state by calls; the run waits for it to see the end', async () => {
	let calls: Record<string, (arg: unknown) => unknown> | undefined;
	const command = createDevCommand({root, loadUi: noUi, spawn, registerUi: c => void (calls = c)});
	const phases: string[] = [];
	let token = '';
	const {printed, ctx} = context({
		view: async spec => {
			const data = spec.data as {module: string; view: string; props: {run: string}};
			assert.deepEqual([data.module, data.view], ['dev', 'tests']);
			token = data.props.run;
			for (;;) {
				const s = calls!['state']!({run: token}) as {phase: string; suites: {dots: string}[]};
				phases.push(s.phase);
				if (s.phase === 'done' || s.phase === 'cancelled') return;
				await new Promise(r => setTimeout(r, 5));
			}
		},
	});
	await command.run(['test', 'a'], ctx);
	assert.equal(phases.at(-1), 'done');
	assert.match(printed.at(-1) as string, /^Tests: 2\/2 passed/);
	assert.throws(() => calls!['state']!({run: token}), /over/);
	assert.throws(() => calls!['stop']!({run: 5}), /Invalid/);
});
