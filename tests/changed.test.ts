import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {findChanged} from '../src/changed.js';
import {spawnNode} from '../src/spawn.js';

const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'dev-changed-')));
after(() => rmSync(root, {recursive: true, force: true}));
const git = (dir: string, ...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {cwd: dir, encoding: 'utf8'});
const put = (file: string, text: string): void => {
	mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
	writeFileSync(path.join(root, file), text);
};
const commit = (dir: string): void => {
	git(dir, 'add', '-A');
	git(dir, 'commit', '-qm', 'c');
};
const names = ['core', 'chat', 'claude', 'web'];
const deps: Record<string, string[]> = {core: [], chat: ['core'], claude: ['chat', 'core'], web: ['claude']};
put('.gitignore', 'modules/\n*.git/\n');
put('src/a.ts', '');
put('lock.json', '');
const dirOf = (name: string): string => (name === 'host' ? root : path.join(root, 'modules', name));
for (const n of names) {
	put(`modules/${n}/yena.json`, JSON.stringify({dependencies: Object.fromEntries((deps[n] as string[]).map(d => [d, {}]))}));
	put(`modules/${n}/src/x.ts`, '');
}
for (const n of ['host', ...names]) {
	git(dirOf(n), 'init', '-q', '-b', 'main');
	commit(dirOf(n));
	git(root, 'init', '-q', '--bare', path.join(root, `${n}.git`));
	git(dirOf(n), 'remote', 'add', 'origin', path.join(root, `${n}.git`));
	git(dirOf(n), 'push', '-q', 'origin', 'main');
}
const suites = ['host', ...names].map(name => ({name, dir: dirOf(name), script: ''}));
const changed = () => findChanged(suites, spawnNode, new AbortController().signal);

test('changed modules, those that depend on them directly, and the host; .md files do not count', async () => {
	assert.deepEqual(await changed(), {changed: [], dependents: []});
	put('modules/core/README.md', 'x');
	assert.deepEqual(await changed(), {changed: [], dependents: []});
	put('modules/chat/src/new.ts', '');
	assert.deepEqual(await changed(), {changed: ['chat'], dependents: ['host', 'claude']});
});

test('a commit counts until it is pushed', async () => {
	commit(dirOf('chat'));
	assert.deepEqual((await changed()).changed, ['chat']);
	git(dirOf('chat'), 'push', '-q', 'origin', 'main');
	assert.deepEqual((await changed()).changed, []);
});

test("the host's src reaches every module, its other files only the host", async () => {
	put('lock.json', '1');
	assert.deepEqual(await changed(), {changed: ['host'], dependents: []});
	put('src/a.ts', '1');
	assert.deepEqual(await changed(), {changed: ['host'], dependents: names});
});
