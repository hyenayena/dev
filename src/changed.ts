import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import type {SpawnFn} from './spawn.js';
import type {Suite} from './suites.js';

/** Which suites a change touches: the changed repositories, the modules that depend on them directly, and the host. */

export type Changed = {changed: string[]; dependents: string[]};

const IGNORED = /(?:\.md|(?:^|\/)LICENSE)"?$/;
const GIT_TIMEOUT_MS = 30_000;

async function git(spawn: SpawnFn, dir: string, args: string[], signal: AbortSignal): Promise<string[]> {
	const lines: string[] = [];
	const r = await spawn(['-c', `safe.directory=${dir}`, '-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false', ...args], {
		command: 'git',
		cwd: dir,
		env: {GIT_OPTIONAL_LOCKS: '0'},
		signal,
		timeoutMs: GIT_TIMEOUT_MS,
		onLine: l => {
			if (l !== '') lines.push(l);
		},
	});
	if (r.aborted) throw new Error('Cancelled');
	if (r.code !== 0) throw new Error(`git ${args[0] ?? ''} failed in ${dir}: ${r.stderr.trim().split('\n').at(-1)?.slice(0, 200) ?? ''}`);
	return lines;
}

/** The files changed in a repository since what its remotes have: uncommitted ones and those of commits not pushed. */
async function changedFiles(spawn: SpawnFn, dir: string, signal: AbortSignal): Promise<string[]> {
	const status = await git(spawn, dir, ['status', '--porcelain', '--untracked-files=all', '--no-renames'], signal);
	const files = status.map(l => l.slice(3));
	if ((await git(spawn, dir, ['remote'], signal)).length > 0) files.push(...(await git(spawn, dir, ['log', '--format=', '--name-only', '--no-renames', 'HEAD', '--not', '--remotes'], signal)));
	return files.filter(f => !IGNORED.test(f));
}

function dependenciesOf(dir: string): string[] {
	try {
		const deps = (JSON.parse(readFileSync(path.join(dir, 'yena.json'), 'utf8')) as {dependencies?: unknown}).dependencies;
		return typeof deps === 'object' && deps !== null ? Object.keys(deps) : [];
	} catch {
		return [];
	}
}

export async function findChanged(suites: readonly Suite[], spawn: SpawnFn, signal: AbortSignal): Promise<Changed> {
	const host = suites.find(s => s.name === 'host');
	const modules = [...new Map(suites.filter(s => s.name !== 'host').map(s => [s.name, s])).values()];
	const own = modules.filter(m => existsSync(path.join(m.dir, '.git')));
	const changed = new Set<string>();
	const hostFiles = host && existsSync(path.join(host.dir, '.git')) ? await changedFiles(spawn, host.dir, signal) : [];
	// A module without a repository of its own is a part of the host's.
	for (const m of modules) if (!own.includes(m) && hostFiles.some(f => f.replace(/^"/, '').startsWith(`modules/${m.name}/`))) changed.add(m.name);
	const hostOwn = hostFiles.filter(f => !/^"?modules\//.test(f));
	const found = await Promise.all(own.map(async m => ((await changedFiles(spawn, m.dir, signal)).length > 0 ? m.name : undefined)));
	for (const name of found) if (name !== undefined) changed.add(name);
	const hostChanged = hostOwn.length > 0;
	// Every module is built on the host's src/.
	const all = hostOwn.some(f => /^"?src\//.test(f));
	const dependents = modules.filter(m => !changed.has(m.name) && (all || dependenciesOf(m.dir).some(d => changed.has(d)))).map(m => m.name);
	// The host's tests check the modules together (versions, boundaries).
	if (!hostChanged && host && changed.size > 0) dependents.unshift('host');
	return {changed: [...(hostChanged ? ['host'] : []), ...modules.filter(m => changed.has(m.name)).map(m => m.name)], dependents};
}
