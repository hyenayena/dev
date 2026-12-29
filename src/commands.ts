import {randomUUID} from 'node:crypto';
import {existsSync, realpathSync} from 'node:fs';
import type {Command, CommandContext, EventBus, Logger, MountControl, StyledBlock, StyledSpan, UiCalls, UiElement} from '../../../src/api.js';
import {parseDevArgs} from './args.js';
import {formatDuration} from './format.js';
import {line, printStyled, reportActivity, sanitizeText, span, stringCells, type ActivityState} from './deps/core.js';
import {findChanged} from './changed.js';
import {afterRun, failedStore, failedSuites, type FailedStore} from './failed.js';
import {type Parallel, parallelFor, runTests} from './runner.js';
import {spawnNode, type SpawnFn} from './spawn.js';
import {createRunStore, type RunStore} from './store.js';
import {assignFiles, findSuites, selectSuites, type Suite} from './suites.js';
import {countSpans, pad, SEP, summaryBlocks} from './summary.js';
import {runTypecheck, type TypecheckResult} from './typecheck.js';
import {noopLog} from './deps/host.js';
import {toWire} from './remote.js';

const VIEW_END_MS = 3000;

/** A test view's ask from a yena app: the run it names. */
const runOf = (arg: unknown): string => {
	const run = (arg as {run?: unknown} | null)?.run;
	if (typeof run !== 'string' || run.length > 64) throw new Error('Invalid test view call');
	return run;
};

export type DevUi = {
	buildTestView(store: RunStore, abort: () => void, control: MountControl): UiElement;
};

export type DevDeps = {
	root: string | (() => string);
	/** The checkout --at names. */
	at?: (folder: string) => string;
	failed?: FailedStore;
	parallel?: (suites: number) => Parallel | undefined;
	log?: Logger;
	loadUi: () => Promise<DevUi>;
	spawn?: SpawnFn;
	onRun?: () => void;
	events?: EventBus;
	/** Set in yena's service: the test view's calls from a yena app. */
	registerUi?: (calls: UiCalls) => void;
};

const ARGS = '[suite…] [--file <path>]… [--name <pattern>] [--failed] [--changed] [--at <folder>]';
const LINE = `dev test|typecheck|check ${ARGS}`;
const USAGE = 'dev <subcommand>';
const SUITE = {name: 'suite', description: 'host or a module name; none: all of them'};
const SHARED_OPTIONS = [
	{name: '--changed', description: 'Only the modules changed since the last push, those that depend on them directly, and the host'},
	{name: '--at', value: '<folder>', description: 'Check another checkout: a stage or a git worktree'},
];
const TEST_OPTIONS = [
	{name: '--file', value: '<path>', description: 'Run only this test file', repeatable: true},
	{name: '--name', value: '<pattern>', description: 'Run only the tests whose name matches (a regular expression)'},
	{name: '--failed', description: 'Run only the tests that failed last time'},
	...SHARED_OPTIONS,
];
const FILE_NOTE = '--file: absolute, relative to the one named suite, or relative to the yena root';
const NOTES = [
	'Suites: host and the module names; none means all of them',
	FILE_NOTE,
	'Called by the assistant or a job, the summary leaves out the progress bars',
];
const FALLBACK_COLUMNS = 80;
const SIGNALS: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const SUBCOMMANDS = ['test', 'typecheck', 'check'] as const;
type Sub = (typeof SUBCOMMANDS)[number];

const ACTIVITY_THROTTLE_MS = 250;

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

function typecheckBlocks(result: TypecheckResult, nameWidth: number): StyledBlock[] {
	const icon = result.status === 'ok' ? span('✔', {tone: 'ok'}) : result.status === 'cancelled' ? span('·', {tone: 'muted'}) : span('✖', {tone: 'error'});
	const name = sanitizeText(result.name, 64);
	const spans: (string | StyledSpan)[] = [icon, ' ', span(name, {bold: true}), ...pad(nameWidth - stringCells(name)), ' typecheck'];
	if (result.errors > 0) spans.push(SEP, span(plural(result.errors, 'error'), {tone: 'error'}));
	if (result.status === 'cancelled') spans.push(SEP, span('cancelled', {tone: 'warn'}));
	if (result.note) spans.push(SEP, span(sanitizeText(result.note, 300), {tone: 'warn'}));
	spans.push(SEP, span(formatDuration(result.ms), {tone: 'muted'}));
	const blocks = [line(...spans)];
	for (const l of result.lines) blocks.push(line(`  ${l}`));
	if (result.errors > result.lines.length) blocks.push(line('  ', span(`+${result.errors - result.lines.length} more errors`, {tone: 'warn'})));
	return blocks;
}

function abortOnSignals(controller: AbortController): () => void {
	const handler = (): void => controller.abort();
	for (const sig of SIGNALS) process.once(sig, handler);
	return () => {
		for (const sig of SIGNALS) process.off(sig, handler);
	};
}

export function createDevCommand(deps: DevDeps): Command {
	const log = deps.log ?? noopLog;
	// Runs shown in a yena app, by token: their state is asked, Esc there stops them.
	const runs = new Map<string, {store: RunStore; abort: () => void}>();
	const live = (arg: unknown) => {
		const r = runs.get(runOf(arg));
		if (!r) throw new Error('This test run is over');
		return r;
	};
	deps.registerUi?.({
		state: arg => toWire(live(arg).store.get(), Date.now()),
		stop: arg => void live(arg).abort(),
	});
	const failedTests = deps.failed ?? failedStore(undefined, log);
	const parallel = deps.parallel ?? parallelFor;
	let running = false;
	let runLabel = '';

	const report = (state: ActivityState, extra: {done?: number; total?: number; detail?: string} = {}): void =>
		reportActivity(deps.events, {source: 'dev', id: 'run', label: runLabel, state, ...extra});

	const typecheckPhase = async (suites: Suite[], controller: AbortController, ctx: CommandContext, root: string): Promise<number> => {
		ctx.print(`Typechecking ${plural(suites.length, 'suite')}...`);
		const started = Date.now();
		const nameWidth = Math.max(0, ...suites.map(s => stringCells(sanitizeText(s.name, 64))));
		let doneSuites = 0;
		report('running', {done: 0, total: suites.length, detail: 'typecheck'});
		const results = await runTypecheck({
			suites,
			root,
			signal: controller.signal,
			spawn: deps.spawn ?? spawnNode,
			log,
			onSuite: result => {
				printStyled(ctx, typecheckBlocks(result, nameWidth));
				report('running', {done: ++doneSuites, total: suites.length, detail: 'typecheck'});
			},
		});
		const passed = results.filter(r => r.status === 'ok').length;
		const cancelled = results.filter(r => r.status === 'cancelled').length;
		const failed = results.length - passed - cancelled;
		printStyled(ctx, [
			line(
				span('Typecheck:', {bold: true}),
				' ',
				...countSpans(passed, results.length, failed),
				...(cancelled ? [SEP, span(`${cancelled} cancelled`, {tone: 'warn'})] : []),
				SEP,
				span(formatDuration(Date.now() - started), {tone: 'muted'}),
			),
		]);
		return results.length - passed;
	};

	const testPhase = async (suites: Suite[], controller: AbortController, ctx: CommandContext, root: string, namePattern?: string): Promise<number> => {
		const store = createRunStore();
		let view: MountControl | undefined;
		let shown: Promise<void> | undefined;
		let token: string | undefined;
		if (!ctx.mount && ctx.view) {
			// A yena app's view asks the run's state while it runs and closes itself once it is over.
			token = randomUUID();
			runs.set(token, {store, abort: () => controller.abort()});
			shown = ctx.view({kind: 'module', data: {module: 'dev', view: 'tests', props: {run: token}}});
			shown.catch(err => log.warn('test view failed', {err}));
		} else if (ctx.mount) {
			const ui = await deps.loadUi();
			shown = ctx.mount(
				control => {
					view = control;
					return ui.buildTestView(store, () => controller.abort(), control);
				},
				{target: 'panel'},
			);
			shown.catch(err => log.warn('test view failed', {err}));
		} else {
			ctx.print(`Running ${plural(suites.length, 'test suite')}...`);
		}
		let lastReport = 0;
		const reportTests = (final: boolean): void => {
			const now = Date.now();
			if (!final && now - lastReport < ACTIVITY_THROTTLE_MS) return;
			lastReport = now;
			const all = store.get().suites;
			const total = all.reduce((n, s) => n + s.planned, 0);
			const done = Math.min(total, all.reduce((n, s) => n + s.states.length, 0));
			report('running', {done, total, detail: 'tests'});
		};
		reportTests(true);
		const unsubscribe = store.subscribe(() => reportTests(false));
		try {
			const side = parallel(suites.length);
			await runTests({suites, signal: controller.signal, store, log, spawn: deps.spawn ?? spawnNode, ...(side && {parallel: side}), ...(namePattern === undefined ? {} : {namePattern})});
		} finally {
			unsubscribe();
			reportTests(true);
			view?.close();
			// The app's view sees the end at its next ask; one that stopped asking is not waited for long.
			// quiet: the view was closed
			if (shown) await Promise.race([shown.catch(() => {}), new Promise(r => setTimeout(r, token ? VIEW_END_MS : 0x7fffffff).unref())]);
			if (token) runs.delete(token);
		}
		const columns = view?.host?.columns() ?? FALLBACK_COLUMNS;
		const state = store.get();
		if (state.phase !== 'cancelled') failedTests.set(root, afterRun(failedTests.get(root), suites, state, namePattern !== undefined));
		// The assistant's and jobs' runs (a signal, from the bridge) leave out the bars; the yena app's runs (a signal too) show them.
		printStyled(ctx, summaryBlocks(state, {columns, bars: ctx.signal === undefined || ctx.origin === 'ui'}));
		if (namePattern !== undefined && state.phase !== 'cancelled' && state.suites.every(s => s.states.length === 0)) {
			printStyled(ctx, [line(span(`No test matched --name ${sanitizeText(namePattern, 80)}`, {tone: 'warn'}))]);
		}
		// A skipped suite (a cargo suite without cargo) does not fail the run.
		const bad = state.suites.filter(s => s.status !== 'passed' && s.status !== 'skipped').length;
		return state.phase === 'cancelled' ? Math.max(1, bad) : bad;
	};

	return {
		name: 'dev',
		description: 'Typecheck and test yena and its modules',
		usage: USAGE,
		args: [{name: 'subcommand', description: 'What to do; see the subcommands'}],
		notes: NOTES,
		agent: 'confirm',
		subcommands: [
			{
				name: 'test',
				usage: `dev test ${ARGS}`,
				description: 'Run the test suites with a live progress bar',
				args: [SUITE],
				options: TEST_OPTIONS,
				notes: [FILE_NOTE],
				agent: 'confirm',
			},
			{name: 'typecheck', usage: 'dev typecheck [suite…] [--changed] [--at <folder>]', description: 'Typecheck the suites with tsc', args: [SUITE], options: SHARED_OPTIONS, agent: 'confirm'},
			{
				name: 'check',
				usage: `dev check ${ARGS}`,
				description: 'Typecheck, then run the tests if the typecheck passed',
				args: [SUITE],
				options: TEST_OPTIONS,
				notes: [FILE_NOTE, 'With --file, only the suites of the files are typechecked'],
				agent: 'confirm',
			},
		],
		async run(args, ctx) {
			const [sub, ...rest] = args;
			if (sub === undefined || sub === 'help') return ctx.showHelp ? ctx.showHelp() : ctx.print(USAGE);
			if (!(SUBCOMMANDS as readonly string[]).includes(sub)) throw new Error(`Unknown subcommand: ${sub.slice(0, 64)}. Usage: ${LINE}`);
			const mode = sub as Sub;
			const opts = parseDevArgs(rest);
			if (mode === 'typecheck' && (opts.files.length > 0 || opts.name !== undefined || opts.failed)) throw new Error('--file, --name and --failed apply to tests: use dev test or dev check');
			if (running) throw new Error('A dev run is already in progress');
			running = true;
			let removeSignals: (() => void) | undefined;
			try {
				let root: string;
				if (opts.at === undefined) root = typeof deps.root === 'function' ? deps.root() : deps.root;
				else if (deps.at) root = deps.at(opts.at);
				else throw new Error('--at is not available here');
				root = realpathSync(root);
				if (opts.at !== undefined) ctx.print(`Checking ${sanitizeText(root, 300)}`);
				if (opts.changed) {
					const every = [...findSuites(root, log), ...findSuites(root, log, 'typecheck')];
					const found = await findChanged(every, deps.spawn ?? spawnNode, ctx.signal ?? new AbortController().signal);
					if (found.changed.length === 0) return ctx.print('Nothing changed since the last push (.md files do not count)');
					ctx.print(`Changed: ${found.changed.join(', ')}${found.dependents.length > 0 ? ` · also checked: ${found.dependents.join(', ')}` : ''}`);
					opts.suites = [...found.changed, ...found.dependents];
				}
				const known = (key: 'test' | 'typecheck'): Suite[] => {
					const all = findSuites(root, log, key);
					// Of the changed ones a module may have no script of this kind.
					return opts.changed ? all.filter(s => opts.suites.includes(s.name)) : selectSuites(all, opts.suites);
				};
				let testSuites = mode === 'typecheck' ? [] : known('test');
				if (opts.failed) {
					testSuites = failedSuites(testSuites, failedTests.get(root), existsSync);
					if (testSuites.length === 0) return ctx.print('No failed tests to run again');
				}
				if (opts.files.length > 0) testSuites = assignFiles(testSuites, opts.files, root);
				const byTests = opts.files.length > 0 || opts.failed === true;
				const typecheckNames = byTests ? testSuites.map(s => s.name) : opts.suites;
				const typecheckSuites =
					mode === 'test'
						? []
						: (byTests ? findSuites(root, log, 'typecheck') : known('typecheck')).filter(
								s => typecheckNames.length === 0 || typecheckNames.includes(s.name),
							);
				if (mode !== 'test' && typecheckSuites.length === 0) throw new Error('No typecheck suites found');
				if (mode !== 'typecheck' && testSuites.length === 0) throw new Error('No test suites found');

				deps.onRun?.();
				runLabel = `dev ${mode}`;
				report('running');
				const controller = new AbortController();
				if (ctx.headless) removeSignals = abortOnSignals(controller);
				const onAbort = (): void => controller.abort();
				if (ctx.signal?.aborted) onAbort();
				else ctx.signal?.addEventListener('abort', onAbort, {once: true});

				let failed = 0;
				try {
					if (mode !== 'test') failed += await typecheckPhase(typecheckSuites, controller, ctx, root);
					if (mode !== 'typecheck') {
						if (failed > 0) printStyled(ctx, [line(span('Tests skipped: the typecheck did not pass', {tone: 'warn'}))]);
						else failed += await testPhase(testSuites, controller, ctx, root, opts.name);
					}
				} finally {
					ctx.signal?.removeEventListener('abort', onAbort);
				}
				report(controller.signal.aborted ? 'cancelled' : failed > 0 ? 'failed' : 'ok');
				if (ctx.headless && failed > 0) throw new Error(`${plural(failed, 'suite')} failed`);
			} catch (err) {
				if (runLabel !== '') report('failed');
				throw err;
			} finally {
				removeSignals?.();
				runLabel = '';
				running = false;
			}
		},
	};
}
