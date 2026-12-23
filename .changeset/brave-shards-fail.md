---
"@nsxbet/jest-orchestrator": minor
---

`run-shard` now fails when tests fail, and it keeps your `setupFilesAfterEnv`.

**Behavior change:** `run-shard` exits with code `1` when a test fails, a suite fails to run, or Jest fails for another reason such as an unmet `coverageThreshold` or a reporter that sets a failing exit code. Before, it exited with `0` and CI stayed green, so a pipeline that hid failing tests can now turn red. The timing artifact and the report are written first. Give the steps after `run-shard` the condition `if: success() || failure()` so that they still run. A difference between the assigned and the executed tests still exits with `2`, and all differences are now listed instead of only the first. A Jest run that cannot complete now also exits with `2` instead of `1`.

**Fix:** the `setupFilesAfterEnv` files from your Jest config, presets, and `projects` now run in `run-shard`. Before, the selection shim replaced them. If you passed `--setupFilesAfterEnv` through `--jest-args` as a workaround, it still works and runs each file once, but you can remove it.

**Fix:** the CLI now works on Node.js 20, the minimum version in `engines`. Before, `discover` and `run-shard` failed there with `Promise.withResolvers is not a function`.

**Fix:** `run-shard` now works with native ES modules (`"type": "module"` with `--experimental-vm-modules`). Before, every suite failed with `require is not defined`.
