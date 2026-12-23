# @nsxbet/jest-orchestrator

## 0.3.0

### Minor Changes

- [#63](https://github.com/NSXBet/test-orchestrator/pull/63) [`a9044e5`](https://github.com/NSXBet/test-orchestrator/commit/a9044e540b8ab4c19e75b124bc38481c7f78c643) Thanks [@gtkatakura](https://github.com/gtkatakura)! - `run-shard` now fails when tests fail, and it keeps your `setupFilesAfterEnv`.

  **Behavior change:** `run-shard` exits with code `1` when a test fails, a suite fails to run, or Jest fails for another reason such as an unmet `coverageThreshold` or a reporter that sets a failing exit code. Before, it exited with `0` and CI stayed green, so a pipeline that hid failing tests can now turn red. The timing artifact and the report are written first. Give the steps after `run-shard` the condition `if: success() || failure()` so that they still run. A difference between the assigned and the executed tests still exits with `2`, and all differences are now listed instead of only the first. A Jest run that cannot complete now also exits with `2` instead of `1`.

  **Fix:** the `setupFilesAfterEnv` files from your Jest config, presets, and `projects` now run in `run-shard`. Before, the selection shim replaced them. If you passed `--setupFilesAfterEnv` through `--jest-args` as a workaround, it still works and runs each file once, but you can remove it.

  **Fix:** the CLI now works on Node.js 20, the minimum version in `engines`. Before, `discover` and `run-shard` failed there with `Promise.withResolvers is not a function`.

  **Fix:** `run-shard` now works with native ES modules (`"type": "module"` with `--experimental-vm-modules`). Before, every suite failed with `require is not defined`.

## 0.2.1

### Patch Changes

- [#55](https://github.com/NSXBet/test-orchestrator/pull/55) [`14d5160`](https://github.com/NSXBet/test-orchestrator/commit/14d5160a2a43ab027af32a428a029ef9b2a59462) Thanks [@gtkatakura](https://github.com/gtkatakura)! - Use 10-second fallback estimates and same-file/global timing fallbacks for Jest shard plans, and report selected skipped tests accurately.

- [#59](https://github.com/NSXBet/test-orchestrator/pull/59) [`a4d80af`](https://github.com/NSXBet/test-orchestrator/commit/a4d80af1d42f529cb9e6e502ba98b12564b72759) Thanks [@gtkatakura](https://github.com/gtkatakura)! - Format human-facing durations consistently as milliseconds, seconds, or composed minute/hour units, and improve E2E lifecycle summary tables.

## 0.2.0

### Minor Changes

- [#53](https://github.com/NSXBet/test-orchestrator/pull/53) [`a5bce3b`](https://github.com/NSXBet/test-orchestrator/commit/a5bce3bb7fd7b0b39e8ea3e63d780a77d0b9d218) Thanks [@gtkatakura](https://github.com/gtkatakura)! - Add exact per-test Jest sharding with timing-aware test- and file-level assignment, GitHub Actions helpers, and E2E fixtures.
