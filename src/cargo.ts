import {accessSync, constants, realpathSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {Logger} from '../../../src/api.js';
import {sanitizeText} from './deps/core.js';
import {noopLog} from './deps/host.js';
import type {ResultLine} from './runner.js';
import {METACHARACTERS, tokenize} from './script.js';
import type {SpawnFn, SpawnResult} from './spawn.js';
import type {SuiteState} from './store.js';
import type {Suite} from './suites.js';
import {makeTempDir, removeTempDir} from './tmp.js';

export const CARGO_MISSING_NOTE = 'cargo not found; the Rust tests run in CI';
export const CARGO_SKIPPED_BY_FILTER = 'skipped: --name selects node tests only';

const MAX_FAILURES = 200;
const DETAIL_MAX = 2048;
const ERROR_TAIL_LINES = 20;
const TEST_LINE = /^test (.+?) \.\.\. (ok|FAILED|ignored)(?:, .*)?$/;
const BLOCK_HEADER = /^---- (.+) stdout ----$/;

const inside = (root: string, target: string): boolean => target === root || target.startsWith(root + path.sep);

export function parseCargoScript(script: string, suiteDir: string): string {
	if (METACHARACTERS.test(script)) throw new Error('shell metacharacter');
	const tokens = tokenize(script);
	const head = ['cargo', 'test', '--locked', '--manifest-path'];
	if (tokens.length !== 5 || head.some((t, i) => tokens[i] !== t)) throw new Error('not cargo test --locked --manifest-path <file>');
	const rel = tokens[4] as string;
	if (path.isAbsolute(rel) || rel.split(/[\\/]/).includes('..') || path.basename(rel) !== 'Cargo.toml') throw new Error('unsupported manifest path');
	const dir = realpathSync(suiteDir);
	const manifest = realpathSync(path.resolve(dir, rel));
	if (!inside(dir, manifest) || !statSync(manifest).isFile()) throw new Error('manifest leaves the suite directory');
	return manifest;
}

export function findCargo(env: NodeJS.ProcessEnv = process.env): string | undefined {
	for (const entry of (env['PATH'] ?? '').split(path.delimiter)) {
		if (entry === '' || !path.isAbsolute(entry)) continue;
		const candidate = path.join(entry, 'cargo');
		try {
			if (!statSync(candidate).isFile()) continue;
			accessSync(candidate, constants.X_OK);
			return candidate;
		} catch {
			// quiet: not here
		}
	}
	return undefined;
}

export function parseCargoLine(line: string, file: string): ResultLine | undefined {
	const match = TEST_LINE.exec(line);
	if (!match) return undefined;
	const kind = match[2] === 'ok' ? 'pass' : match[2] === 'FAILED' ? 'fail' : 'skip';
	return {kind, name: (match[1] as string).slice(0, 500), file, ms: 0};
}

export function collectDetails(lines: readonly string[]): Map<string, string> {
	const details = new Map<string, string>();
	let name: string | undefined;
	let text: string[] = [];
	const close = (): void => {
		if (name !== undefined) details.set(name, sanitizeText(text.join('\n'), DETAIL_MAX));
		name = undefined;
		text = [];
	};
	for (const line of lines) {
		const header = BLOCK_HEADER.exec(line);
		if (header) {
			close();
			name = header[1] as string;
		} else if (line === 'failures:') close();
		else if (name !== undefined) text.push(line);
	}
	close();
	return details;
}

export type CargoRunDeps = {
	suite: Suite;
	label: string;
	cargo: string | undefined;
	signal: AbortSignal;
	spawn: SpawnFn;
	patch: (name: string, mutate: (s: SuiteState) => void) => void;
	log?: Logger;
};

export async function runCargo(deps: CargoRunDeps): Promise<void> {
	const {suite, label, cargo, signal, spawn, patch} = deps;
	const log = deps.log ?? noopLog;
	if (cargo === undefined) {
		patch(label, s => {
			s.status = 'skipped';
			s.note = CARGO_MISSING_NOTE;
		});
		log.info('suite finished', {suite: suite.name, kind: 'cargo', outcome: 'skipped'});
		return;
	}
	const manifest = suite.manifest as string;
	const file = path.basename(path.dirname(manifest));
	const started = Date.now();
	patch(label, s => {
		s.status = 'running';
	});
	let tmp: string;
	try {
		tmp = makeTempDir();
	} catch (err) {
		log.warn('temp dir creation failed', {suite: suite.name, err});
		patch(label, s => {
			s.status = 'error';
			s.note = 'could not create a temp dir';
		});
		return;
	}
	const output: string[] = [];
	let result: SpawnResult | undefined;
	let startError: unknown;
	try {
		result = await spawn(['test', '--locked', '--manifest-path', manifest, '--color', 'never'], {
			command: cargo,
			cwd: suite.dir,
			env: {TMPDIR: tmp, CARGO_TARGET_DIR: path.join(realpathSync(tmpdir()), 'yena-cargo', suite.name), CARGO_TERM_COLOR: 'never'},
			signal,
			onLine: line => {
				if (output.length < 20_000) output.push(line);
				const item = parseCargoLine(line, file);
				if (!item) return;
				patch(label, s => {
					s.states.push(item.kind === 'fail' ? 'fail' : item.kind === 'pass' ? 'pass' : 'skip');
					if (s.states.length > s.planned) s.planned = s.states.length;
					if (item.kind === 'fail' && s.failures.length < MAX_FAILURES) s.failures.push({file: item.file, name: item.name});
				});
			},
		});
	} catch (err) {
		startError = err;
	} finally {
		try {
			removeTempDir(tmp);
		} catch (err) {
			log.warn('temp dir cleanup failed', {suite: suite.name, err});
		}
	}
	const ms = Date.now() - started;
	const code = result?.code ?? null;
	const cancelled = result?.aborted === true || signal.aborted;
	const details = collectDetails(output);
	let passed = 0;
	let failed = 0;
	patch(label, s => {
		s.ms = ms;
		passed = s.states.filter(d => d === 'pass').length;
		failed = s.states.filter(d => d === 'fail').length;
		if (cancelled) {
			s.status = 'cancelled';
			return;
		}
		if (startError !== undefined) {
			s.status = 'error';
			s.note = 'could not start cargo';
			return;
		}
		for (const f of s.failures) {
			const detail = details.get(f.name);
			if (detail) f.error = detail;
		}
		if (failed > 0) s.status = 'failed';
		else if (code !== 0) {
			s.status = 'error';
			s.note = s.states.length === 0 ? 'cargo test did not run the tests' : `exited with code ${code}`;
			const tail = sanitizeText(result?.stderr.trim().split('\n').slice(-ERROR_TAIL_LINES).join('\n'), DETAIL_MAX);
			s.failures.push({file: suite.name, name: s.note, ...(tail ? {error: tail} : {})});
		} else s.status = 'passed';
	});
	log.info('suite finished', {suite: suite.name, kind: 'cargo', total: passed + failed, passed, failed, ms, code});
}
