# How dev works

Suites, processes, temp folders, code layout and risks. Usage is in the [README](../README.md).

## A test run, step by step

### 1. Parse the script

Each suite's `package.json` `test` script is parsed (`src/script.ts`), never run through a shell. Only `node [flags] --test [--test-* flags] <globs>` is accepted. Shell metacharacters, unquoted globs and `--test-reporter*` are rejected (`Unsupported test script in <suite>`).

### 2. Discover the tests

`src/child/discover.ts` gives the planned total before the first real test runs.

- Up to 4 suites in parallel, each in a child that replaces `node:test` with a counting stub (`src/child/test-shim.ts`) and imports every test file without running a test body.
- A file counts as `max(1, registered tests)`; a file that fails to import counts as 1.
- The child has a private `TMPDIR` that dev deletes afterwards.
- If discovery fails, the bar grows as results arrive (`(unplanned)`).

### 3. Run

Suites run with the script's own flags plus `src/child/reporter.ts`, which prints one NDJSON record per test, and one with the end of the output of each file that had a failure (node does not say which test printed it). Anything else on stdout is ignored.

Up to 3 suites run side by side, sharing two test files per CPU between them (`parallelFor` in `src/runner.ts`, passed as `--test-concurrency`). One suite, or fewer than 7 CPUs, runs with node's own default. More files at once make tests that wait on a clock fail at random.

## Typecheck

`dev typecheck` parses each suite's `typecheck` script (`src/typecheck.ts`), never through a shell. Only `tsc` steps with `--noEmit` and `-p/--project <path>`, joined by `&&`, are accepted. The tsc realpath must be inside the root or its `node_modules`; `--noEmit` is appended. Diagnostics are sanitized.

## Cargo suites

`src/cargo.ts`. A module gets a second suite, shown as `<name> (cargo)`, when its `package.json` has exactly this script:

```
"test:cargo": "cargo test --locked --manifest-path <dir>/Cargo.toml"
```

The manifest must be a `Cargo.toml` inside the module: no `..`, no absolute path.

- **When:** after the node suites, with no discovery pass.
- **With what:** the first executable `cargo` on an absolute `PATH` entry, with `--color never`, `CARGO_TERM_COLOR=never`, `CARGO_TARGET_DIR=<real tmp>/yena-cargo/<suite>` (kept between runs, not swept) and the suite's own `TMPDIR`.
- **Results:** the libtest lines (`test x ... ok|FAILED|ignored`); the failure details are the `---- x stdout ----` blocks.
- **Without cargo:** the suite is `skipped` (`cargo not found; the Rust tests run in CI`), which does not fail the run.
- **A non-zero exit with no failed test** is an `error` with the last 20 stderr lines.
- **Selecting:** a suite name selects both suites of a module. `--file` assigns files to node suites only, `--name` skips the cargo suites, and `dev typecheck` ignores them (cargo test compiles).

Logs: `suite finished {suite, kind: 'cargo', total, passed, failed, ms, code}` or `{outcome: 'skipped'}`. A bad `test:cargo` script logs `cargo suite skipped` and leaves the node suite.

## Temp folders

`src/tmp.ts`. Each suite's discovery and real run get their own `yena-dev-*` `TMPDIR`, removed when the suite ends (success, failure, cancel, timeout or start error). The exit hook removes the ones still live.

At each run start dev also sweeps old `yena-dev-*` folders of the real tmpdir. A folder is removed only when it is:

- a real directory, not a symlink, owned by our uid;
- not live in this process (live folders get an mtime heartbeat every 60 s);
- untouched for 15 minutes.

A pid check is not used, because the chat's sandboxed Bash runs in its own pid namespace.

## Activity row

A run reports one row (`dev test|typecheck|check`) to the console panel through core's `reportActivity` on the host bus: progress by suite (typecheck) or by test, then `ok`, `failed` or `cancelled`. No test or file name goes into the label.

## Code layout

| File in `src/` | What it holds |
|---|---|
| `index.ts`, `commands.ts`, `args.ts` | The plugin, the command, its options |
| `root.ts` | Which checkout is tested |
| `changed.ts`, `failed.ts` | `--changed` and `--failed` |
| `suites.ts`, `script.ts`, `typecheck.ts`, `cargo.ts` | Finding suites and parsing their scripts |
| `runner.ts`, `spawn.ts` | The run; `spawn.ts` is the only place that spawns |
| `tmp.ts` | The temp folders: make, remove, sweep, heartbeat |
| `store.ts` | The run's state, outside React so the panel toggle keeps it |
| `layout.ts`, `summary.ts`, `format.ts` | Output |
| `child/` | The code that runs in the children |
| `ui/` | The view, loaded lazily (`TestView.tsx`, `mount.ts`) |

`deps/core.ts` and `deps/core-ui.ts` are the only files that import core (yena checks it: `mod check dev`). `index.ts` never reaches react, ink or the kit UI statically (`tests/kit-boundary.test.ts`).

## Residual risks

- **Full rights:** test scripts and test files of the other modules run with full rights, as they would from a shell. These variables are removed from the child environment, the others are inherited: `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `NODE_TEST_CONTEXT` and `YENA_DEV_CHILD` (set in the yena process the dev launcher started; inherited, it would turn the host's overlay off in the tests).
- **`--at` runs the code of a stage or a worktree with the same full rights,** outside the chat's sandbox. The folder must resolve into `/workplace` or `/stage`, and the command asks (`confirm`).
- **Discovery imports test files,** so their top-level code runs. Temp files go to the private `TMPDIR`; other side effects are not contained. Tests registered asynchronously or as subtests are not in the plan; the bar grows when more results arrive than planned.
- **Children** run in their own process group. Cancel sends SIGTERM to the group and SIGKILL after 3 s, and an exit hook sends SIGKILL to live groups. SIGINT/SIGTERM/SIGHUP handlers stop the children in headless mode only; in the UI none are installed, so SIGTERM/SIGKILL on yena itself can leave a run alive until it ends.
- **`-p` in a `typecheck` script** may point outside the suite dir (tsc only reads that tsconfig); low risk.
- **Temp folders:** a run paused for more than 15 minutes can be swept by a concurrent run. SIGKILL of yena leaves its folders until the next sweep. The files of one suite share that suite's `TMPDIR` (node:test runs them in parallel).
- **Flaky tests** of other modules show up as failures.
