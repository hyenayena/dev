import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {isReadOnlyDir, ownRootOf, targetRoot} from '../src/root.js';

const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'dev-root-')));
after(() => rmSync(tmp, {recursive: true, force: true}));
const image = path.join(tmp, 'app');
const copy = path.join(tmp, 'workplace', 'yena');
for (const dir of [image, copy]) {
	mkdirSync(path.join(dir, 'src'), {recursive: true});
	writeFileSync(path.join(dir, 'package.json'), '{}');
	writeFileSync(path.join(dir, 'src', 'cli.ts'), '');
}
const build = (workCopy?: string) => ({version: '0.1.0', modules: [], root: {mode: 'image' as const, path: image, ...(workCopy && {workCopy})}});

test('a writable own root is checked as is (a bind-mounted checkout, or the working copy in dev mode)', () => {
	assert.equal(targetRoot(image, build(copy), () => false), image);
});

test('the read-only image checks the working copy the host names', () => {
	assert.equal(targetRoot(image, build(copy), () => true), copy);
});

test('without a working copy, or on an old host, the read-only image is an error', () => {
	const none = path.join(tmp, 'none');
	assert.throws(() => targetRoot(image, build(path.join(tmp, 'missing')), () => true, none), /No yena working copy in .*missing/);
	assert.throws(() => targetRoot(image, build(), () => true, none), /no working copy \(dev mode\) and no checkout in .*none/);
	assert.throws(() => targetRoot(image, undefined, () => true, none), /update the host/);
});

test('the read-only image with no dev mode checks the container\'s checkout', () => {
	assert.equal(targetRoot(image, build(), () => true, copy), copy);
});

test('dev in the overlay starts from the host root; inside a checkout from that checkout', () => {
	const overlayDev = path.join(tmp, 'data', 'host', 'modules', 'dev');
	mkdirSync(overlayDev, {recursive: true});
	assert.equal(ownRootOf(overlayDev, build()), image);
	assert.equal(ownRootOf(path.join(copy, 'modules', 'dev'), build()), copy);
	assert.throws(() => ownRootOf(overlayDev, undefined), /finds no yena checkout/);
});

test('isReadOnlyDir: a writable or missing dir is not read-only', () => {
	assert.equal(isReadOnlyDir(tmp), false);
	assert.equal(isReadOnlyDir(path.join(tmp, 'nope')), false);
});
