import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {atRoot, isReadOnlyDir, ownRootOf, targetRoot} from '../src/root.js';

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

test('--at: a folder in a checkout of the workplace or the stages, never elsewhere', () => {
	const workplace = path.join(tmp, 'workplace');
	mkdirSync(path.join(copy, 'modules', 'x'), {recursive: true});
	mkdirSync(path.join(workplace, 'other'), {recursive: true});
	symlinkSync(image, path.join(workplace, 'link'));
	assert.equal(atRoot('yena', workplace, [workplace]), copy);
	assert.equal(atRoot(path.join(copy, 'modules', 'x'), workplace, [workplace]), copy);
	assert.throws(() => atRoot(image, workplace, [workplace]), /--at takes a folder in/);
	assert.throws(() => atRoot('link', workplace, [workplace]), /--at takes a folder in/);
	assert.throws(() => atRoot('other', workplace, [workplace]), /not in a yenapi checkout/);
	assert.throws(() => atRoot('nope', workplace, [workplace]), /no such folder/);
});

test('isReadOnlyDir: a writable or missing dir is not read-only', () => {
	assert.equal(isReadOnlyDir(tmp), false);
	assert.equal(isReadOnlyDir(path.join(tmp, 'nope')), false);
});
