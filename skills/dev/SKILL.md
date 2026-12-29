---
name: dev
description: Typecheck and test yena itself and its modules with the dev console command. Use after changing code of the yena host or a module, to run one suite, one test file or the tests of one name, instead of npm test, node --test or tsc.
commands: dev
---

# Checking yena's code

`dev` (console tool `mcp__yena__run_command`) runs the suites of a yena checkout. A suite is `host` or the name of a
module; without one, all of them run. The user is asked for each run.

- While working: `dev test <suite> --file tests/x.test.ts --name "<pattern>"`. `--file` repeats; its path is absolute, or
  relative to the one named suite or to the yena root. `--name` is a regular expression.
- After a fix: `dev test --failed` runs again only what failed last time.
- Before you call it done: `dev check --changed`, the typecheck and then the tests of what is changed (uncommitted or not
  pushed), of the modules that depend on it directly, and of the host. Or name the suites: `dev check <suite>…`.
  `dev typecheck <suite>…` is the typecheck alone.
- Working in a stage or a git worktree: add `--at <its folder>`, else the main checkout is checked, not your change.
- Everything (`dev check`) takes over a minute, with up to 3 suites side by side: for changes of the host or of core.

## Reading the result
- **Failed tests do not make the command fail.** Read the summary: the counts and the failures under it.
- Under a failure: the diff or the values, the code line (`>`), the calls (`at file:line`), and what the test file printed.
  Read them before you run anything again.
- `No test matched --name …`: nothing ran, so nothing was checked.
- `skipped` for a `(cargo)` suite: there is no cargo here, so its Rust tests did not run. Say so.
- When `dev check` finds type errors, the tests do not run.
- One run at a time: `A dev run is already in progress` means wait, not another way.
- Long output is shortened: read the rest with `mcp__yena__read_output`.

Without `--at` it checks the checkout yena runs from, or the working copy when yena runs from its image. Each checkout
needs its own installed packages. It is for yena and its modules only: other projects have their own test commands.
