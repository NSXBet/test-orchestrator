# Jest Orchestrator External Integration

`@nsxbet/jest-orchestrator` distributes Jest 30+ tests across CI shards using
historical timings. It uses **file-level sharding by default**: all tests in a
file run on one shard, and each file's estimated duration is the sum of its
per-test history. Pass `level: test` only when you explicitly need a large file
to be split.

Unlike Playwright, Jest does not provide a native test-list filter. The Jest
orchestrator's `run-shard` command loads an exact allowlist shim before test
execution. It selects `(file, fullName)` pairs exactly, then verifies after the
run that every assigned test occurrence ran and no unassigned occurrence did.

> **Requirements:** Jest 30+ with the default jest-circus runner, Node 22+, and
> a project-local Jest installation.

The [README](../README.md#jest) has the same flow as plain commands, for any CI. This
page has a complete workflow for GitHub Actions, every action, and the cases that need
more.

The actions are at `@v0.2.1`, the last release. The release workflow can move a tag:
to get a version that never changes, use the commit
`27dc8c7bb966f7f65a9027a6812148a072880016`. The tag does not choose the version of
the CLI: `setup-jest-orchestrator` installs the newest one, unless you pass `version`.

## Actions

| Action                    | Purpose                                                        |
| ------------------------- | -------------------------------------------------------------- |
| `setup-jest-orchestrator` | Install and cache the npm CLI in an external repository        |
| `jest-orchestrate`        | Discover tests and create an assignment + manifest artifact    |
| `jest-get-shard`          | Validate an assignment and retrieve a shard's plan path        |
| `jest-merge-timing`       | Merge per-shard timing artifacts with EMA and optional pruning |

The Actions are storage-agnostic: they neither restore caches nor upload
actions artifacts. Your workflow owns those operations.

## Complete workflow

This workflow follows the same three-phase shape as the Playwright integration:
create one plan, run a matrix of shard jobs, then merge timings. It uses a
branch-specific timing cache with `main` fallback.

```yaml
name: Jest tests with orchestrator

on:
  push:
    branches: [main]
  pull_request:

env:
  SHARDS: 4
  TIMING_FILE: jest-timing.json

jobs:
  orchestrate:
    runs-on: ubuntu-24.04
    outputs:
      matrix: ${{ steps.matrix.outputs.matrix }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci

      - uses: NSXBet/test-orchestrator/.github/actions/setup-jest-orchestrator@v0.2.1
        with:
          version: "" # latest; pin a released version in production

      - uses: actions/cache/restore@v4
        with:
          path: ${{ env.TIMING_FILE }}
          key: jest-timing-${{ github.ref_name }}
          restore-keys: |
            jest-timing-${{ github.ref_name }}-
            jest-timing-main-

      - id: matrix
        run: |
          MATRIX=$(seq 1 "$SHARDS" | jq -R . | jq -sc '{shard: .}')
          echo "matrix=$MATRIX" >> "$GITHUB_OUTPUT"

      - id: orchestrate
        uses: NSXBet/test-orchestrator/.github/actions/jest-orchestrate@v0.2.1
        with:
          root: .
          timing-file: ${{ env.TIMING_FILE }}
          shards: ${{ env.SHARDS }}
          # level defaults to file; set test only to split files

      - uses: actions/upload-artifact@v4
        with:
          name: jest-assignment
          path: .orchestration/
          include-hidden-files: true
          retention-days: 1

  test:
    needs: orchestrate
    runs-on: ubuntu-24.04
    strategy:
      fail-fast: false
      matrix: ${{ fromJSON(needs.orchestrate.outputs.matrix) }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci

      - uses: NSXBet/test-orchestrator/.github/actions/setup-jest-orchestrator@v0.2.1

      - uses: actions/download-artifact@v4
        with:
          name: jest-assignment
          path: .orchestration

      - id: shard
        uses: NSXBet/test-orchestrator/.github/actions/jest-get-shard@v0.2.1
        with:
          assignment-file: .orchestration/assignment.json
          shard-index: ${{ matrix.shard }}

      # run-shard is the Jest equivalent of both test execution and
      # Playwright's extract-timing action: it emits the timing artifact from
      # the report it controls and validates exact selected coverage.
      - name: Run assigned Jest shard and extract timing
        run: |
          jest-orchestrator run-shard \
            --root . \
            --assignment .orchestration/assignment.json \
            --shard ${{ matrix.shard }} \
            --output shard-timing-${{ matrix.shard }}.json \
            --report-output shard-report-${{ matrix.shard }}.json

      # run-shard exits with 0 when a test fails, so read the report.
      # A shard without tests writes no report.
      - name: Fail the job when a test failed
        run: |
          REPORT=shard-report-${{ matrix.shard }}.json
          if [ -f "$REPORT" ]; then
            jest-orchestrator annotate --report "$REPORT" \
              --assignment .orchestration/assignment.json \
              --shard ${{ matrix.shard }} \
              --summary-append "$GITHUB_STEP_SUMMARY"
            jq -e .success "$REPORT"
          fi

      - uses: actions/upload-artifact@v4
        if: success() || failure()
        with:
          name: jest-timing-shard-${{ matrix.shard }}
          path: shard-timing-${{ matrix.shard }}.json
          if-no-files-found: error
          retention-days: 1

  merge-timing:
    needs: [orchestrate, test]
    if: success() || failure()
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22

      - uses: NSXBet/test-orchestrator/.github/actions/setup-jest-orchestrator@v0.2.1

      - uses: actions/cache/restore@v4
        with:
          path: ${{ env.TIMING_FILE }}
          key: jest-timing-${{ github.ref_name }}
          restore-keys: jest-timing-main-

      - uses: actions/download-artifact@v4
        with:
          name: jest-assignment
          path: .orchestration

      - uses: actions/download-artifact@v4
        with:
          pattern: jest-timing-shard-*
          merge-multiple: true
          path: timing-artifacts

      - uses: NSXBet/test-orchestrator/.github/actions/jest-merge-timing@v0.2.1
        with:
          existing-file: ${{ env.TIMING_FILE }}
          new-files: timing-artifacts/shard-timing-*.json
          output-file: ${{ env.TIMING_FILE }}
          manifest: .orchestration/manifest.json

      - uses: actions/cache/save@v4
        with:
          path: ${{ env.TIMING_FILE }}
          key: jest-timing-${{ github.ref_name }}-${{ github.run_id }}
```

## Action reference

### `setup-jest-orchestrator`

Installs and caches the `jest-orchestrator` CLI from npm.

```yaml
- uses: NSXBet/test-orchestrator/.github/actions/setup-jest-orchestrator@v0.2.1
  with:
    version: "" # optional package version; latest when blank
```

### `jest-orchestrate`

Discovers every registered Jest test then assigns it to a shard plan. A missing
or corrupt timing file is a cold start, not an error: assignments use a
10-second fallback estimate and the first shard run creates history. Once timing
exists, new tests use the same-file average, then the global average, before
falling back to 10 seconds.

```yaml
- uses: NSXBet/test-orchestrator/.github/actions/jest-orchestrate@v0.2.1
  with:
    root: . # required Jest project root
    timing-file: jest-timing.json # required path; may not exist yet
    shards: 4 # required total shard count
    level: file # optional; this is the default
    jest-args: "--jest-args=--config=jest.ci.config.js" # optional, see below
```

The Action adds `jest-args` to the `discover` command as it is, so the value must
use the `--jest-args=` flag of the CLI. A plain `--config jest.ci.config.js` fails with
`Nonexistent flag: --config`. Give the same arguments to `run-shard`:

```sh
jest-orchestrator run-shard --root . \
  --assignment .orchestration/assignment.json \
  --shard 1 \
  --output shard-timing-1.json \
  --jest-args "--config jest.ci.config.js"
```

Outputs:

- `assignment-file`: generated `.orchestration/assignment.json` path;
- `total-tests`: count from the discovery manifest.

### `jest-get-shard`

Validates the downloaded assignment artifact and selected one-based shard index.
It returns `assignment-file` as a convenience for the subsequent `run-shard`
command.

```yaml
- uses: NSXBet/test-orchestrator/.github/actions/jest-get-shard@v0.2.1
  with:
    assignment-file: .orchestration/assignment.json
    shard-index: 1
```

### `run-shard` timing extraction

There is no separate Jest `extract-timing` Action. `run-shard` must launch Jest
to install its exact selection shim, so it owns the resulting JSON report. It
simultaneously executes the assigned tests, verifies exact coverage, and writes
the per-shard timing artifact.

- Test failures do not change the exit code: `run-shard` exits with `0` when every
  planned test ran, passed or failed. Read `success` in the `--report-output` file to
  fail the job, as the workflow above does.
- A planned test that did not run, or one outside the plan that did, exits with `2`.
- A shard without tests exits with `0`, and writes the timing artifact but no report.
- Static `test.skip` and `test.todo` entries remain in the plan but do not add a
  timing measurement because Jest does not execute them.

### Setup files

`run-shard` starts Jest with `--setupFilesAfterEnv` to load its selection file. That
option replaces the `setupFilesAfterEnv` of your Jest config, so your own setup does
not run. Pass your files again, and Jest loads both:

```sh
jest-orchestrator run-shard --root . \
  --assignment .orchestration/assignment.json \
  --shard 1 \
  --output shard-timing-1.json \
  --jest-args "--setupFilesAfterEnv ./jest.setup.js"
```

### `annotate`

Pass the assignment file and shard number with the report to distinguish
selected `test.skip`/`test.todo` entries from assertions filtered into another
shard:

```bash
jest-orchestrator annotate \
  --report shard-report-1.json \
  --assignment .orchestration/assignment.json \
  --shard 1 \
  --summary-append "$GITHUB_STEP_SUMMARY"
```

`annotate` exits with `0` even when the report has failures.

### `jest-merge-timing`

Merges timing artifacts with EMA (default alpha `0.3`). Supply the discovery
manifest to prune identities removed from the current suite, and the ones that did
not run in the last 30 days. Without it, nothing is pruned.

```yaml
- uses: NSXBet/test-orchestrator/.github/actions/jest-merge-timing@v0.2.1
  with:
    existing-file: jest-timing.json # optional
    new-files: "timing-artifacts/shard-timing-*.json"
    output-file: jest-timing.json
    manifest: .orchestration/manifest.json # optional stale-entry pruning
```

## Monorepo usage

Set `root` to the directory containing the target Jest configuration, and run
`run-shard --root` from that same directory. Jest reports normalized absolute
file paths in the manifest, so the assignment artifact stays valid across the
orchestrate and matrix jobs. The timings use the same absolute paths, so a file
measured in another folder or on your machine does not match.

```yaml
- uses: NSXBet/test-orchestrator/.github/actions/jest-orchestrate@v0.2.1
  with:
    root: apps/web
    timing-file: jest-timing.json
    shards: 4
```

## Failure behavior and troubleshooting

The Jest integration intentionally fails loudly rather than falling back to a
native Jest shard flag, because native file sharding cannot preserve an exact
test-level plan.

- **Jest 29 or a non-circus runner:** upgrade to Jest 30+ using jest-circus.
- **An expected test was not executed:** ensure the same source revision,
  project root, Jest config, and `jest-args` are used for discovery and shard
  execution.
- **An unexpected test executed:** inspect the `--report-output` report and
  make sure no runner configuration overrides the selection shim.
- **No timing history:** expected on the first run; a successful merge supplies
  it for later runs.

## Cache strategy for pull requests

GitHub lets a pull request restore the caches of `main`, but `main` cannot restore the
ones of a pull request. Let the workflow run on each push to `main`, as the one above
does: that run saves the timings that new pull requests start from. The
[Playwright guide](external-integration.md#cache-strategy-for-prs) has the details.

If you have more than one Jest config, use one cache key for each.

Use `if: success() || failure()` for timing artifact upload and merge steps so
failed test reports still improve timing data, but cancellation does not run
post-test operations.
