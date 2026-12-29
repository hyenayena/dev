import React, {useEffect, useRef} from 'react';
import type {UiModule, UiViewProps} from '../../../../src/api.js';
import {fromWire, mirrorStore, type WireState} from '../remote.js';
import {TestView} from './TestView.js';

const POLL_MS = 200;

/** dev's test view in a yena app: the run's state asked from the service while it runs; Esc stops it there. */
function RemoteTests({props, call, control}: UiViewProps) {
	const {run} = props as {run: string};
	const store = useRef(mirrorStore({phase: 'discovering', startedAt: Date.now(), suites: []})).current;
	useEffect(() => {
		let alive = true;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const poll = () => {
			call('state', {run}).then(
				w => {
					if (!alive) return;
					const state = fromWire(w as WireState, Date.now());
					store.set(state);
					if (state.phase === 'done' || state.phase === 'cancelled') return control.close();
					timer = setTimeout(poll, POLL_MS);
				},
				() => alive && control.close(),
			);
		};
		poll();
		return () => {
			alive = false;
			if (timer) clearTimeout(timer);
		};
	}, []);
	// quiet: the run has ended
	return <TestView store={store} abort={() => void call('stop', {run}).catch(() => {})} {...(control.host ? {host: control.host} : {})} />;
}

const ui: UiModule = {views: {tests: p => <RemoteTests {...p} />}};

export default ui;
