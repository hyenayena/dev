import {mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import type {Logger} from '../../../src/api.js';
import {noopLog} from './log.js';
import {isCargo, type Suite} from './suites.js';
import type {RunState} from './store.js';

/** The failed tests of the last runs, per checkout, for `--failed`. A file: every `./yenapi dev …` is a process of its own. */

/** `name` left out: the whole file (it did not load, or the failure is not a test's own). */
export type FailedTest = {suite: string; file: string; name?: string};

const FILE = 'failed.json';
const MAX_ROOTS = 20;
const MAX_TESTS = 500;
const MAX_NAMES = 50;

const isTest = (v: unknown): v is FailedTest => {
	const t = v as Partial<FailedTest> | null;
	return typeof t === 'object' && t !== null && typeof t.suite === 'string' && typeof t.file === 'string' && (t.name === undefined || typeof t.name === 'string');
};

export type FailedStore = {get(root: string): FailedTest[]; set(root: string, tests: FailedTest[]): void};

export function failedStore(dataDir: string | undefined, log: Logger = noopLog): FailedStore {
	const memory = new Map<string, FailedTest[]>();
	const file = dataDir === undefined ? undefined : path.join(dataDir, FILE);
	const load = (): Map<string, FailedTest[]> => {
		if (file === undefined) return memory;
		try {
			const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
			return new Map(Object.entries(raw).flatMap(([root, list]) => (Array.isArray(list) ? [[root, list.filter(isTest)] as [string, FailedTest[]]] : [])));
		} catch {
			return new Map(memory);
		}
	};
	return {
		get: root => memory.get(root) ?? load().get(root) ?? [],
		set(root, tests) {
			const all = load();
			all.delete(root);
			all.set(root, tests.slice(0, MAX_TESTS));
			// This process's own word counts even when the file cannot be written (the chat's sandbox).
			if (file === undefined) return void memory.set(root, tests.slice(0, MAX_TESTS));
			try {
				mkdirSync(path.dirname(file), {recursive: true});
				const tmp = `${file}.${process.pid}.tmp`;
				writeFileSync(tmp, JSON.stringify(Object.fromEntries([...all].slice(-MAX_ROOTS))), {mode: 0o600});
				renameSync(tmp, file);
				memory.delete(root);
			} catch (err) {
				log.debug('failed tests not saved', {err});
				memory.set(root, tests.slice(0, MAX_TESTS));
			}
		},
	};
}

const TEST_FILE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;

/** What stays failed after a run: a run of whole files says everything about them, one narrowed by name only adds. */
export function afterRun(before: readonly FailedTest[], suites: readonly Suite[], state: RunState, narrowed: boolean): FailedTest[] {
	const ran = new Map(suites.filter(s => !isCargo(s)).map(s => [s.name, s]));
	const found: FailedTest[] = [];
	for (const s of state.suites) {
		if (!ran.has(s.name)) continue;
		for (const f of s.failures) if (TEST_FILE.test(f.file)) found.push({suite: s.name, file: f.file, ...(f.name !== f.file && {name: f.name})});
	}
	const kept = before.filter(t => {
		const suite = ran.get(t.suite);
		if (!suite) return true;
		// A suite that did not run to its end says nothing about what it did not report.
		if (narrowed || state.suites.find(s => s.name === t.suite)?.status === 'error') return !found.some(f => f.suite === t.suite && f.file === t.file && f.name === t.name);
		return suite.files !== undefined && !suite.files.includes(t.file);
	});
	return [...kept, ...found];
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** The suites with only their failed files, and only the failed tests of them while every one is known by name. */
export function failedSuites(suites: readonly Suite[], failed: readonly FailedTest[], exists: (file: string) => boolean): Suite[] {
	return suites.flatMap(suite => {
		if (isCargo(suite)) return [];
		const own = failed.filter(t => t.suite === suite.name && exists(path.join(suite.dir, t.file)));
		if (own.length === 0) return [];
		const names = [...new Set(own.map(t => t.name))];
		const byName = names.length <= MAX_NAMES && names.every((n): n is string => n !== undefined && n.length < 500);
		// A nested test is matched by its parents' names and its own, so only the end is tied.
		return [{...suite, files: [...new Set(own.map(t => t.file))], ...(byName && {namePattern: `(?:^| )(?:${(names as string[]).map(escape).join('|')})$`})}];
	});
}
