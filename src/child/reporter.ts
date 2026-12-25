import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {inspect} from 'node:util';

type TestEvent = {
	type: string;
	data?: {
		name?: unknown;
		file?: unknown;
		nesting?: unknown;
		skip?: unknown;
		todo?: unknown;
		message?: unknown;
		details?: {type?: unknown; duration_ms?: unknown; error?: {message?: unknown; cause?: unknown}};
	};
};

const MAX_ERROR = 500;
const MAX_DETAIL = 3000;
const MAX_DETAIL_LINES = 40;
const MAX_FRAMES = 4;
const MAX_VALUE = 400;
const MAX_OUTPUT = 3000;
const MAX_OUTPUT_LINES = 20;

function firstLine(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	const line = value.split('\n')[0] as string;
	return line.slice(0, MAX_ERROR);
}

function relativeFile(file: unknown): string {
	if (typeof file !== 'string') return '';
	const abs = file.startsWith('file:') ? fileURLToPath(file) : file;
	return path.relative(process.cwd(), abs);
}

type Frame = {file: string; line: number; column: number; call: string};

const FRAME = /^\s*at (?:(.*?) \()?((?:file:\/\/)?\/[^()]*?):(\d+):(\d+)\)?$/;

/** The frames of the project's own code: no node internals, no packages. */
function frames(stack: unknown): Frame[] {
	if (typeof stack !== 'string') return [];
	const out: Frame[] = [];
	for (const l of stack.split('\n')) {
		const m = FRAME.exec(l);
		if (!m || (m[2] as string).includes('/node_modules/')) continue;
		out.push({file: relativeFile(m[2]), line: Number(m[3]), column: Number(m[4]), call: m[1] ?? ''});
		if (out.length === MAX_FRAMES) break;
	}
	return out;
}

function sourceLine(frame: Frame): string {
	try {
		return (readFileSync(path.resolve(frame.file), 'utf8').split('\n')[frame.line - 1] ?? '').trim().slice(0, 200);
	} catch {
		return '';
	}
}

const value = (v: unknown): string => {
	const text = inspect(v, {depth: 4, breakLength: 100, maxArrayLength: 20, maxStringLength: 300});
	return text.length > MAX_VALUE ? `${text.slice(0, MAX_VALUE)}…` : text;
};

/** Why a test failed, beyond the first line of its message: the rest of it (assert's diff), the values, the code line and the calls. */
export function failureDetail(cause: unknown): string | undefined {
	if (typeof cause !== 'object' || cause === null) return undefined;
	const e = cause as {message?: unknown; stack?: unknown; expected?: unknown; actual?: unknown; generatedMessage?: unknown; code?: unknown};
	const lines: string[] = [];
	if (typeof e.message === 'string') {
		const rest = e.message.split('\n').slice(1);
		while (rest[0]?.trim() === '') rest.shift();
		while (rest.at(-1)?.trim() === '') rest.pop();
		if (rest.length > MAX_DETAIL_LINES) rest.splice(MAX_DETAIL_LINES, Infinity, `… ${rest.length - MAX_DETAIL_LINES} more lines`);
		lines.push(...rest);
	}
	// A message of the test's own replaces assert's diff; the values then say it.
	if (e.code === 'ERR_ASSERTION' && e.generatedMessage === false && lines.length === 0 && ('actual' in e || 'expected' in e)) lines.push(`actual:   ${value(e.actual)}`, `expected: ${value(e.expected)}`);
	const at = frames(e.stack);
	const top = at[0];
	const code = top && sourceLine(top);
	if (code) lines.push(`> ${code}`);
	for (const f of at) lines.push(`at ${f.call ? `${f.call} ` : ''}${f.file}:${f.line}:${f.column}`);
	const text = lines.join('\n');
	return text === '' ? undefined : text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}…` : text;
}

export default async function* reporter(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
	// What the test files print, kept short; told only for a file with a failure (node does not say which test printed it).
	const output = new Map<string, string>();
	const failed = new Set<string>();
	for await (const event of source) {
		if ((event.type === 'test:stdout' || event.type === 'test:stderr') && typeof event.data?.message === 'string') {
			const file = relativeFile(event.data.file);
			output.set(file, `${output.get(file) ?? ''}${event.data.message}`.slice(-MAX_OUTPUT));
			continue;
		}
		if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
		const data = event.data;
		if (!data || data.details?.type === 'suite') continue;
		// A --test-name-pattern that matches nothing in a file still reports the file itself as passed.
		if (event.type === 'test:pass' && data.nesting === 0 && String(data.name) === relativeFile(data.file)) continue;
		const kind =
			event.type === 'test:fail' ? 'fail' : data.skip !== undefined && data.skip !== false ? 'skip' : data.todo !== undefined && data.todo !== false ? 'todo' : 'pass';
		const record: Record<string, unknown> = {
			dev: 1,
			kind,
			name: String(data.name ?? ''),
			file: relativeFile(data.file),
			ms: typeof data.details?.duration_ms === 'number' ? Math.round(data.details.duration_ms) : 0,
		};
		if (kind === 'fail') {
			const cause = data.details?.error?.cause;
			const error = firstLine((cause as {message?: unknown} | null | undefined)?.message) ?? firstLine(cause) ?? firstLine(data.details?.error?.message);
			if (error !== undefined) record.error = error;
			const detail = failureDetail(cause);
			if (detail !== undefined) record.detail = detail;
			failed.add(relativeFile(data.file));
		}
		yield `${JSON.stringify(record)}\n`;
	}
	for (const file of failed) {
		const text = (output.get(file) ?? '').trimEnd().split('\n').slice(-MAX_OUTPUT_LINES).join('\n');
		if (text !== '') yield `${JSON.stringify({dev: 1, kind: 'output', file, text})}\n`;
	}
}
