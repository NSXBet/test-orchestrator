## Purpose

Defines exact, timing-aware distribution of Jest tests across CI shards without regex-based test selection ambiguity.

## ADDED Requirements

### Requirement: Jest test discovery and exact shard execution

The system SHALL provide `@nsxbet/jest-orchestrator` as a public npm package that discovers Jest 30+ tests, assigns them to shards, and executes each shard using exact `(file, fullName)` selection. The package SHALL verify after execution that every assigned test executed and no unassigned test executed.

#### Scenario: Tests with ambiguous names

- **GIVEN** a Jest suite contains test titles with shared prefixes, differing case, duplicate full names, or regular-expression metacharacters
- **WHEN** an assigned Jest shard executes
- **THEN** only its exact assigned test occurrences SHALL execute
- **AND** an execution mismatch SHALL fail rather than silently selecting a different test

#### Scenario: Jest version support

- **GIVEN** a consumer configures Jest 30 or later with the default jest-circus runner
- **WHEN** the consumer runs the orchestrator pipeline
- **THEN** discovery and exact shard execution SHALL be supported

#### Scenario: Supported runtimes

- **GIVEN** Node.js 20 or later, and a project that uses CommonJS or native ES modules
- **WHEN** the consumer runs `discover`, `assign`, and `run-shard`
- **THEN** every command SHALL work

#### Scenario: Project setup files

- **GIVEN** a Jest project configures `setupFilesAfterEnv` directly, through a preset, per entry of `projects`, or through the Jest arguments
- **WHEN** a Jest shard executes
- **THEN** each resolved setup file of that project SHALL run once per test file, in its configured order
- **AND** the selection shim SHALL run before them

### Requirement: Jest shard exit code

`run-shard` SHALL report the outcome of the whole shard, over all Jest batches, through its exit code. When Jest completes, it SHALL write the timing artifact and the requested report before it exits.

#### Scenario: Test failure

- **GIVEN** a shard executes exactly its assigned tests
- **WHEN** a test fails, a suite fails to run, or Jest reports failure for another reason in its report or its exit code
- **THEN** `run-shard` SHALL exit with code `1`

#### Scenario: Execution mismatch

- **WHEN** the executed tests differ from the assigned tests, with or without test failures
- **THEN** `run-shard` SHALL list every mismatch and every test failure
- **AND** it SHALL exit with code `2`

#### Scenario: Incomplete Jest run

- **WHEN** Jest cannot start or does not complete with a valid report
- **THEN** `run-shard` SHALL exit with code `2` without a timing artifact

#### Scenario: Shard without tests

- **GIVEN** a shard plan has no tests
- **WHEN** `run-shard` executes it
- **THEN** it SHALL exit with code `0` without starting Jest

### Requirement: Jest assignment granularity and timing learning

The Jest orchestrator SHALL support file-level assignment by default and test-level assignment on request. It SHALL use historical per-test timings when present, estimate unknown durations consistently with the repository's orchestration behavior, and merge shard timings with EMA smoothing.

#### Scenario: File-level assignment

- **GIVEN** a consumer requests file-level assignment
- **WHEN** the orchestrator creates shard plans
- **THEN** all discovered tests in an individual file SHALL be assigned to one shard

#### Scenario: First execution without timings

- **GIVEN** no Jest timing file exists
- **WHEN** tests are assigned and executed
- **THEN** the orchestrator SHALL assign tests using estimates
- **AND** merged shard artifacts SHALL produce timing data for later assignments

### Requirement: Jest GitHub Actions integration

The repository SHALL expose root composite Actions named `setup-jest-orchestrator`, `jest-orchestrate`, `jest-get-shard`, and `jest-merge-timing` for consumers to install the CLI and create, retrieve, and merge Jest shard plans. `run-shard` SHALL execute the plan and emit its timing artifact from the Jest report it controls. These Actions SHALL be distinct from the existing Playwright action paths.

#### Scenario: Existing Playwright Actions

- **GIVEN** an existing consumer references a Playwright action at `.github/actions/orchestrate`, `.github/actions/get-shard`, or `.github/actions/merge-timing`
- **WHEN** the Jest integration is added
- **THEN** the existing Playwright action path and contract SHALL remain available

#### Scenario: Setup Jest CLI in an external workflow

- **GIVEN** a GitHub Actions workflow references `setup-jest-orchestrator`
- **WHEN** the setup Action runs with a released version or an omitted version
- **THEN** it SHALL install the requested or latest Jest CLI from npm, cache the global installation, and add it to `PATH`

#### Scenario: Jest workflow pipeline

- **GIVEN** a GitHub Actions workflow uses the Jest-prefixed Actions with a discovered project root and shard count
- **WHEN** the workflow runs its orchestrate, shard, and merge phases
- **THEN** it SHALL exchange a shard assignment artifact and timing artifacts without a storage backend dependency
- **AND** `run-shard` SHALL produce the timing artifact while executing and verifying its selected Jest tests
