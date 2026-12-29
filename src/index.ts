import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {ModulePlugin} from '../../../src/api.js';
import {createDevCommand, type DevUi} from './commands.js';
import {noopLog} from './deps/host.js';
import {atRoot, ownRootOf, targetRoot} from './root.js';
import {failedStore} from './failed.js';
import {killAll} from './spawn.js';
import {removeLiveTempDirs} from './tmp.js';

let exitHook: (() => void) | undefined;

const cleanUp = (): void => {
	killAll();
	removeLiveTempDirs();
};

const loadUi = (): Promise<DevUi> => import('./ui/mount.js').then(m => ({buildTestView: m.buildTestView}));

const plugin: ModulePlugin = host => {
	const log = host.log ?? noopLog;
	const moduleDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
	log.debug('plugin loaded');
	// A reload (mod reload): a run of this copy stops (its children and temp dirs go) and its exit hook too.
	host.onDispose?.(() => {
		cleanUp();
		if (exitHook) process.off('exit', exitHook);
		exitHook = undefined;
	});
	return [
		createDevCommand({
			// Found at each run, so a checkout that appears later (or a host that names one) is used.
			root: () => targetRoot(ownRootOf(moduleDir, host.build), host.build),
			at: folder => atRoot(folder, '/workplace'),
			failed: failedStore(host.dataDir, log),
			log,
			loadUi,
			events: host.events,
			...(host.registerUi && {registerUi: host.registerUi}),
			onRun: () => {
				if (exitHook) return;
				exitHook = cleanUp;
				process.once('exit', exitHook);
			},
		}),
	];
};

export default plugin;
