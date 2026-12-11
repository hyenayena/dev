import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {ModulePlugin} from '../../../src/api.js';
import {createDevCommand, type DevUi} from './commands.js';
import {noopLog} from './log.js';
import {ownRootOf, targetRoot} from './root.js';
import {killAll} from './spawn.js';
import {removeLiveTempDirs} from './tmp.js';

let exitHookInstalled = false;

const loadUi = (): Promise<DevUi> => import('./ui/mount.js').then(m => ({buildTestView: m.buildTestView}));

const plugin: ModulePlugin = host => {
	const log = host.log ?? noopLog;
	const moduleDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
	log.debug('plugin loaded');
	return [
		createDevCommand({
			// Found at each run, so a checkout that appears later (or a host that names one) is used.
			root: () => targetRoot(ownRootOf(moduleDir, host.build), host.build),
			log,
			loadUi,
			events: host.events,
			...(host.registerUi && {registerUi: host.registerUi}),
			onRun: () => {
				if (exitHookInstalled) return;
				exitHookInstalled = true;
				process.once('exit', () => {
					killAll();
					removeLiveTempDirs();
				});
			},
		}),
	];
};

export default plugin;
