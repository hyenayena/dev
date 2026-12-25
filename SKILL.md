---
name: dev
description: Typecheck and test yena itself and its modules with the dev console command. Use after changing code of the yena host or a module, to run one suite, one test file or the tests of one name, instead of npm test, node --test or tsc.
---

# Checking yena's code

`dev` (console tool `mcp__yena__run_command`) runs the suites of a yena checkout. A suite is `host` or the name of a
module; without one, all of them run. The user is asked for each run.

- While working: `dev test <suite> --file tests/x.test.ts --name "<pattern>"`. `--file` repeats; its path is absolute, or
  relative to the one named suite or to the yena root. `--name` is a regular expression.
- Before you call it done: `dev check <suite>…`, the typecheck and then the tests. Name every suite the change touches,
  and the modules that import what you changed. `dev typecheck <suite>…` is the typecheck alone.
- Everything (`dev check`) takes long: for changes of the host or of core.

## Reading the result
- **Failed tests do not make the command fail.** Read the summary: the counts and the failures under it.
- `No test matched --name …`: nothing ran, so nothing was checked.
- `skipped` for a `(cargo)` suite: there is no cargo here, so its Rust tests did not run. Say so.
- When `dev check` finds type errors, the tests do not run.
- One run at a time: `A dev run is already in progress` means wait, not another way.
- Long output is shortened: read the rest with `mcp__yena__read_output`.

It checks the checkout yena runs from, or the working copy when yena runs from its image; that copy needs its own
installed packages. It is for yena and its modules only: other projects have their own test commands.
