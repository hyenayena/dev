import {accessSync, constants, existsSync, realpathSync} from 'node:fs';
import path from 'node:path';
import type {BuildInfo} from '../../../src/api.js';

export function isReadOnlyDir(dir: string): boolean {
	try {
		accessSync(dir, constants.W_OK);
		return false;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'EROFS';
	}
}

/** The container's own checkout of yena (the host's checkout, mounted from the machine). */
export const WORKPLACE_COPY = '/workplace/yenapi';

// A checkout on a server may have no modules/ (it is not tracked; the modules live in the image and the overlay).
export const isCheckout = (dir: string): boolean => existsSync(path.join(dir, 'package.json')) && existsSync(path.join(dir, 'src', 'cli.ts'));

/**
 * The yena root dev starts from: the checkout it sits in (modules/dev of a working copy or of the image), else the
 * host's root (dev installed in the overlay, <data>/host/modules/dev, as an import or mod install puts it).
 */
export function ownRootOf(moduleDir: string, build: BuildInfo | undefined): string {
	const around = path.resolve(moduleDir, '..', '..');
	if (isCheckout(around)) return realpathSync(around);
	const hostRoot = build?.root?.path;
	if (hostRoot !== undefined && isCheckout(hostRoot)) return realpathSync(hostRoot);
	throw new Error('dev finds no yena checkout: it is not inside one and the host names none; update the host');
}

/** Where another checkout may be given with --at: the projects, their worktrees and stages; the assistant writes there only while the project is isolated. */
export const AT_DIRS = ['/workplace', '/stage'];

/** The checkout a folder is or lies in (a stage, a git worktree), for --at. */
export function atRoot(folder: string, base: string, allowed: readonly string[] = AT_DIRS): string {
	let real: string;
	try {
		real = realpathSync(path.resolve(base, folder));
	} catch {
		throw new Error('--at: no such folder');
	}
	const top = allowed.flatMap(d => (existsSync(d) ? [realpathSync(d)] : [])).find(d => real.startsWith(d + path.sep));
	if (top === undefined) throw new Error(`--at takes a folder in ${allowed.join(' or ')}`);
	for (let dir = real; dir !== top; dir = path.dirname(dir)) if (isCheckout(dir)) return dir;
	throw new Error('--at: the folder is not in a yenapi checkout (package.json and src/cli.ts)');
}

/**
 * The root to check: the own root when it is writable; for the read-only image the working copy the host names
 * (dev mode), else the container's checkout (WORKPLACE_COPY) when there is one.
 */
export function targetRoot(ownRoot: string, build: BuildInfo | undefined, readOnly: (dir: string) => boolean = isReadOnlyDir, fallback: string = WORKPLACE_COPY): string {
	if (!readOnly(ownRoot)) return ownRoot;
	if (build?.root === undefined) throw new Error(`${ownRoot} is the read-only image and the host names no working copy; update the host`);
	const copy = build.root.workCopy ?? (isCheckout(fallback) ? fallback : undefined);
	if (!copy) throw new Error(`${ownRoot} is the read-only image, and there is no working copy (dev mode) and no checkout in ${fallback}`);
	if (!isCheckout(copy)) {
		throw new Error(`No yena working copy in ${copy}`);
	}
	return realpathSync(copy);
}
