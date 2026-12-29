# dev

Runs the tests and type checks of a yena checkout, for the host and for every module, with live progress in the console.

| | |
|---|---|
| Category | `dev` |
| Commands | `dev` (assistant policy `confirm`) |
| Skill | [skills/dev/SKILL.md](skills/dev/SKILL.md), how an assistant uses it |
| Depends on | `core` |
| Data | `failed.json`: the failed tests of the last runs, for `--failed` |

**More detail:** [docs/internals.md](docs/internals.md): how suites are found and run, temp folders, cargo, the code layout, residual risks.

## Commands

| Command | What it does |
|---|---|
| `dev test [suite…]` | Runs every test suite, or the named ones |
| `dev typecheck [suite…]` | Typechecks the host and every module with a `typecheck` script, or the named suites; at most 20 diagnostics per suite |
| `dev check [suite…]` | Typechecks, then runs the tests only if the typecheck passed |
| `dev`, `dev help` | The generated help, with every argument and option (`help dev test`) |

The summary lists `host` first, then each `modules/*` that has a `test` script; named suites in the order given, repeats dropped. Up to 3 suites run side by side, the biggest first.

### Options of every subcommand

**`--changed`** checks only what a change touches; it takes no suites and no `--file`.

- Changed: the host or a module whose repository has uncommitted files, or commits its remotes do not have. `.md` files do not count.
- Also checked: the modules that depend on a changed one directly (`yena.json`), and the host. A change in the host's `src/` checks every module.

**`--at <folder>`** checks another checkout: a stage (`/stage/…`) or a git worktree in `/workplace`. A relative path starts at `/workplace`; a folder inside the checkout will do. That checkout needs its own `node_modules` (a link will do). A worktree of yenapi has no `modules/`, so only the host is checked there; a worktree of one module's repository alone is not a checkout.

### Options of `dev test` and `dev check`

`dev typecheck` refuses them.

**`--file <path>`** (repeatable, up to 50) runs only those test files instead of the script's globs, keeping its flags.

- The path is absolute, relative to the one named suite, or relative to the yena root.
- It must be an existing `.ts/.tsx/.mts/.cts/.js/.mjs/.cjs` file. It goes to the deepest suite that holds it (a file under `modules/` never runs in `host`).
- Only the suites of the files run, and `dev check` typechecks only those.

**`--name <pattern>`** passes `--test-name-pattern` (a regular expression, 1 to 200 characters) to node.

- Discovery is skipped, so the bar grows as results arrive.
- A pattern that matches no test prints the warning `No test matched --name <pattern>`; the exit code is unchanged. The file-level pass that node reports never counts as a passed test.

**`--failed`** runs again only the tests that failed last time in this checkout.

- A test leaves the list when a run of its file, or `--failed` itself, passes it. A file that did not load runs whole.
- `dev check --failed` typechecks only the suites of those tests. It goes without `--file`, `--name` and `--changed`; suites may be named.

### Examples

```
dev check --changed
dev test --failed
dev check --changed --at yenapi/.worktrees/my-task
dev check claude scheduler
dev test claude --file tests/policy.test.ts
dev check --file modules/claude/tests/config.test.ts --file tests/pm/run.test.ts
```

## Reading a run

- **Progress** shows in the console side panel as a braille bar per suite: one dot per test, eight per cell.
- **Cancel** with `Esc` or `Ctrl+C` in the panel. The command context's `signal` cancels too: an assistant run that times out or is aborted ends the test run, and a signal already aborted cancels it at once.
- **The summary** (counts, bars, failures) is printed into the transcript at the end. Without a UI that can mount views it is still printed. A run through the console bridge (the assistant, a scheduler job) gets it without the bars.
- **A failure** shows its message, assert's diff or the actual and expected values, the code line and the calls in the project's files. What the test file printed follows its last failure. A summary holds at most 200 such lines.
- **One run at a time:** a second one is refused with `A dev run is already in progress`.

| Where it runs | What a failure does |
|---|---|
| In the UI | The command does not fail; the summary reports the failures |
| From the terminal (`./yena dev …`, `ctx.headless`) | Prints the summary and exits 1 (`<n> suite(s) failed`; a cancelled suite counts as failed) |

## Which checkout is tested

`targetRoot` in `src/root.ts` decides on every run:

1. The module's own root (`modules/dev/../..`), unless it is on a read-only filesystem (`EROFS`: the image at `/app`). In dev mode the module already runs from the working copy, so this is that copy.
2. Otherwise the working copy the host names in `BuildInfo.root.workCopy` (`/workplace/yenapi` by default, `mode dev [path]`). It must hold `package.json` and `modules/`, else: `No yena working copy in <path>`. An older host without the field gives `… names no working copy; update the host`.

Suites, `--file` paths, the children's cwd and `tsc` (the root's `node_modules/typescript`) all follow that root, so a working copy needs its own `./yena install`.

## Development

`npm test` in this directory. The tests also run inside `dev test`, so those that spawn `node --test` rely on `spawnNode` removing `NODE_TEST_CONTEXT`. Fixtures in `tests/fixtures/` are named `*.fixture.ts` so the module's own glob does not pick them up.
