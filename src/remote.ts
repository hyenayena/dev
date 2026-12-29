// The test view's state between yena's service and a yena app: no node modules here (the app bundles this file).
import type {DotState} from './deps/core.js';
import type {RunState, RunStore, SuiteStatus} from './store.js';

const DOT: Record<DotState, string> = {pending: '.', pass: 'p', fail: 'f', skip: 's'};
const FROM: Record<string, DotState> = {'.': 'pending', p: 'pass', f: 'fail', s: 'skip'};
const MAX_FAILURES = 20;
const MAX_ERROR = 1500;

/** A run's state as it rides a call: each suite's dots one character each, times as ages (the clocks differ). */
export type WireState = {
	phase: RunState['phase'];
	age: number;
	ended?: number;
	suites: {name: string; planned: number; dots: string; status: SuiteStatus; failures: {file: string; name: string; error?: string}[]; ms?: number; note?: string}[];
};

export function toWire(s: RunState, now: number): WireState {
	return {
		phase: s.phase,
		age: now - s.startedAt,
		...(s.endedAt !== undefined && {ended: now - s.endedAt}),
		suites: s.suites.map(x => ({
			name: x.name,
			planned: x.planned,
			dots: x.states.map(d => DOT[d]).join(''),
			status: x.status,
			failures: x.failures.slice(0, MAX_FAILURES).map(f => ({file: f.file, name: f.name, ...(f.error !== undefined && {error: f.error.slice(0, MAX_ERROR)})})),
			...(x.ms !== undefined && {ms: x.ms}),
			...(x.note !== undefined && {note: x.note}),
		})),
	};
}

export function fromWire(w: WireState, now: number): RunState {
	return {
		phase: w.phase,
		startedAt: now - w.age,
		...(w.ended !== undefined && {endedAt: now - w.ended}),
		suites: w.suites.map(x => ({
			name: x.name,
			planned: x.planned,
			states: [...x.dots].map(c => FROM[c] ?? 'pending'),
			status: x.status,
			failures: x.failures,
			...(x.ms !== undefined && {ms: x.ms}),
			...(x.note !== undefined && {note: x.note}),
		})),
	};
}

/** A store the app's test view reads: filled from the service's answers. */
export function mirrorStore(initial: RunState): RunStore & {set(state: RunState): void} {
	let state = initial;
	const listeners = new Set<() => void>();
	return {
		get: () => state,
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		update(mutate) {
			mutate(state);
		},
		flush() {},
		set(next) {
			state = next;
			for (const l of [...listeners]) l();
		},
	};
}
