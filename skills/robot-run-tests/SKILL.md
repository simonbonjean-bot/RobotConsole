---
name: robot-run-tests
description: Run the project's existing tests relevant to changed files, then summarize failures and their causes. Use when asked to test a change or verify a fix in a RobotConsole workspace.
---

# Run relevant project tests

Read project instructions, package manifests, lockfiles, runner configurations and `.robot/tests.json` if present. Identify the actual workspace/package roots and test runners. Inspect the modified files and their closest existing tests; do not infer changes from an unbounded history scan or alter the worktree to discover them.

Choose the smallest existing command that covers the requested behavior. Combine relevant selectors in one runner where supported, using the project's configured package manager and scripts. Prefer non-watch execution. Examples such as `npm run test -- path/to/test`, `python -m pytest tests/test_module.py` or `go test ./package` are only valid when supported by the inspected project.

- Use Vitest/Jest/Playwright filters only if the configured script forwards them correctly.
- Distinguish node:test files from Electron, browser or custom wrapper scripts; do not run a UI harness with `node --test` unless it supports that invocation.
- Respect setup and service prerequisites documented by the project or suites' `requires` fields.
- Do not start services, install dependencies, change manifests or regenerate configuration without permission. If execution cannot proceed, report the missing prerequisite.
- Do not substitute an unrelated passing suite for the requested verification. Broaden testing when the initial run exposes dependent failures, not merely for more coverage.

Execute through the integrated terminal and capture the command, exit code, failures and relevant output. Summarize which behavior was covered, which failures are caused by the change, and which are environmental or pre-existing. Do not claim success if the runner failed or selected no tests. Avoid repeating a failing command without a changed hypothesis.

If the user also requests the Tests tab, use robot-task-layout to open an existing Tests tab or create one with `watch: false` supplied by the layout command. That opens the interface; it does not launch tests there or populate its results from a separate terminal run. Never claim that it did.

If asked to fix failing tests, investigate their cause and make focused changes, then rerun the relevant command. Otherwise report findings without changing the code.
