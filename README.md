<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-hero-dark.svg">
  <img src=".github/assets/banner-hero-light.svg" alt="test-orchestrator: split tests across CI shards by time, not by file count. Each run measures the tests, and the next run plans with the times. For Playwright 1.56 or newer and Jest 30, in any CI, on npm. MIT license." width="100%">
</picture>

<p align="center">
  <a href="#does-it-fit"><b>Does it fit?</b></a>&nbsp;·&nbsp;
  <a href="#playwright"><b>Playwright</b></a>&nbsp;·&nbsp;
  <a href="#jest"><b>Jest</b></a>&nbsp;·&nbsp;
  <a href="#how-it-works">How it works</a>&nbsp;·&nbsp;
  <a href="#github-actions">GitHub Actions</a>&nbsp;·&nbsp;
  <a href="#development">Development</a>&nbsp;·&nbsp;
  <a href="#license">License</a>
</p>

# test-orchestrator

Two command-line tools, one for Playwright and one for Jest, that split a test suite across CI shards by how long each test took before. They are for teams whose slowest shard finishes long after the others.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/section-does-it-fit-dark.svg">
  <img src=".github/assets/section-does-it-fit-light.svg" alt="Does it fit?: test-orchestrator / requirements and limits" width="100%">
</picture>

## Does it fit?

| Your suite | Package                                                               | It needs                             | It splits by                                            | Status       |
| ---------- | --------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------- | ------------ |
| Playwright | [`@nsxbet/playwright-orchestrator`](packages/playwright-orchestrator) | Playwright 1.56 or newer, Node.js 20 | Test, and it tries to keep the tests of a file together | Stable       |
| Jest       | [`@nsxbet/jest-orchestrator`](packages/jest-orchestrator)             | Jest 30 with jest-circus, Node.js 22 | File, or test with `--level test`                       | Experimental |

Both packages are public on npmjs.com, so you can install them without a token or an account.

They work in any CI: every command reads and writes files. Your CI must provide parallel jobs, a number for each shard, a way to pass files between jobs, and a place to keep the timings file for the next run. The examples also use `jq`.

Check these limits first:

- **You store the timings.** The tools do not upload anything. Keep one JSON file between runs, in the cache of your CI for example.
- **The first run has no timings.** Each test counts as 30 seconds in Playwright and 10 seconds in Jest, so the split is by number of tests.
- **Playwright: plan one project at a time.** The plan does not record the project. With two projects in one list, the same test can go to two shards and run twice.
- **Jest: a failed test does not fail `run-shard`.** The command exits with 0. The [example](#jest) reads the report to fail the job.
- **Jest: your setup files and the path of the code need care.** The [notes below the example](#jest) say how.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/section-playwright-dark.svg">
  <img src=".github/assets/section-playwright-light.svg" alt="Playwright: test-orchestrator / list, assign, extract" width="100%">
</picture>

## Playwright

Write the JSON report to a file in your `playwright.config.ts`. Keep it outside `playwright-report/`, because the HTML reporter empties that folder:

```ts
reporter: [["json", { outputFile: "results.json" }], ["html"]],
```

Install the CLI with `npm install --save-dev @nsxbet/playwright-orchestrator`. Then the flow is three jobs:

```sh
# 1. One job makes the plan
npx playwright test --list --reporter=json --project=chromium > test-list.json
npx playwright-orchestrator assign --test-list test-list.json --timing-file timings.json --shards 4 > plan.json

# 2. Four parallel jobs, each with its own SHARD, from 1 to 4
jq -er ".testListFiles[\"$SHARD\"]" plan.json > shard.txt
npx playwright test --project=chromium --test-list shard.txt
npx playwright-orchestrator extract-timing --report-file results.json --project chromium --output-file times-$SHARD.json

# 3. One job updates the timings
npx playwright-orchestrator merge-timing --existing timings.json --new times-*.json --output timings.json
```

Job 2 needs `plan.json`, and job 3 needs every `times-*.json`. Run `extract-timing` even when a test failed, or the times of that shard are lost. A shard can get no tests: Playwright then runs none and passes.

The [Playwright guide](docs/external-integration.md) has `--last-failed` on a rerun, monorepos, and more than one project.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/section-jest-dark.svg">
  <img src=".github/assets/section-jest-light.svg" alt="Jest: test-orchestrator / discover, assign, verify" width="100%">
</picture>

## Jest

Install the CLI with `npm install --save-dev @nsxbet/jest-orchestrator`. The flow is the same three jobs:

```sh
# 1. One job makes the plan
npx jest-orchestrator discover --root . --output tests.json
npx jest-orchestrator assign --manifest tests.json --timings timings.json --shards 4 --output plan.json

# 2. Four parallel jobs, each with its own SHARD, from 1 to 4
npx jest-orchestrator run-shard --root . --assignment plan.json --shard $SHARD --output times-$SHARD.json --report-output report.json
test ! -f report.json || jq -e .success report.json

# 3. One job updates the timings
npx jest-orchestrator merge-timing --existing timings.json --new times-*.json --output timings.json
```

- **Keep the `jq` line.** `run-shard` exits with 0 when a test fails, and this line fails the job. A shard without tests writes no report, and passes.
- **Check out the code at the same path in every job.** The plan and the timings have absolute paths, so timings from your machine do not match the ones of the CI.
- **Pass your setup files again.** `run-shard` replaces the `setupFilesAfterEnv` of your config: [how to do it](docs/jest-external-integration.md#setup-files).

`run-shard` compares what Jest executed with the plan. It exits with 2 when a planned test did not run, or when another one did.

The [Jest guide](docs/jest-external-integration.md) has custom configs, monorepos, and how to show failures as GitHub annotations.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/section-how-it-works-dark.svg">
  <img src=".github/assets/section-how-it-works-light.svg" alt="How it works: test-orchestrator / learn, estimate, split" width="100%">
</picture>

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/diagram-timings-dark.svg">
  <img src=".github/assets/diagram-timings-light.svg" alt="The times of one run plan the next. The plan job reads the list of tests and the timings file of the last run, and gives tests to the shards by time, longest first. The shards run in parallel. In the example, four shards have two to four tests of different lengths, and all four take the same time. Each shard writes one file of times. The merge keeps 70% of the old time and adds 30% of the new one, and the result is saved as the timings file of the next run. The first run has no times, so every test counts the same." width="100%">
</picture>

One job makes the plan for all the shards. The shards run it and measure each test. The last job adds the measurements to the timings file, and the next run plans with it.

- **Learn.** The new time of a test is 30% of the last measurement and 70% of the old value. One slow run does not change the plan much. `--alpha` changes the 30%.
- **Estimate.** A test without history gets the average of its file, then the average of the suite.
- **Split.** Tests go from the longest to the shortest, each one to the shard with the least work. For small inputs, the tools also search for a better split, for up to 500 ms: up to 50 tests in Playwright, and `--level test` in Jest.
- **Keep files together.** In Playwright, opening a file in one more shard has a cost, so the tests of a file tend to stay together. `--no-file-affinity` turns this off.
- **Select.** Playwright gets the tests through its own `--test-list` option, so your config, fixtures and reports do not change. Jest has no such option: a setup file marks every test outside the plan as skipped, by exact name.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/section-github-actions-dark.svg">
  <img src=".github/assets/section-github-actions-light.svg" alt="GitHub Actions: test-orchestrator / the same steps as actions" width="100%">
</picture>

## GitHub Actions

The repository has public actions for the same steps, and each guide has a complete workflow to copy: [Playwright](docs/external-integration.md#complete-workflow) and [Jest](docs/jest-external-integration.md#complete-workflow). The guides also say [which version to use](docs/external-integration.md#versioning).

| Step                     | Playwright                                                                 | Jest                                                                 |
| ------------------------ | -------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Install the CLI          | [`setup-orchestrator`](.github/actions/setup-orchestrator)                 | [`setup-jest-orchestrator`](.github/actions/setup-jest-orchestrator) |
| Make the plan            | [`orchestrate`](.github/actions/orchestrate)                               | [`jest-orchestrate`](.github/actions/jest-orchestrate)               |
| Read the plan of a shard | [`get-shard`](.github/actions/get-shard)                                   | [`jest-get-shard`](.github/actions/jest-get-shard), optional         |
| Run and measure          | `playwright test`, then [`extract-timing`](.github/actions/extract-timing) | `jest-orchestrator run-shard`                                        |
| Update the timings       | [`merge-timing`](.github/actions/merge-timing)                             | [`jest-merge-timing`](.github/actions/jest-merge-timing)             |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/section-development-dark.svg">
  <img src=".github/assets/section-development-light.svg" alt="Development: test-orchestrator / build and test" width="100%">
</picture>

## Development

[Mise](https://mise.jdx.dev/) installs the pinned version of Bun and runs the tasks:

```sh
mise install
mise run setup
```

| Command                    | What it does                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------ |
| `mise run format-check`    | Checks the format with Oxfmt. `mise run format` fixes it                                   |
| `mise run lint`            | Runs Oxlint in each package                                                                |
| `mise run typecheck`       | Runs `tsc` in each package                                                                 |
| `mise run test`            | Runs the tests of both packages                                                            |
| `mise run build`           | Builds both packages                                                                       |
| `mise run package-dry-run` | Shows the files that each package would publish                                            |
| `mise run act-e2e`         | Runs the Playwright example workflow, with Docker and [act](https://github.com/nektos/act) |
| `mise run act-e2e-jest`    | Runs the Jest example workflow, with Docker and act                                        |

CI makes the first five checks on each pull request. It also publishes each changed package to a local registry and installs it. `mise tasks` lists every task. The `act` tasks need Docker, and download act on the first use.

Three rules guide a change:

- **Keep the frameworks apart.** Each package follows the discovery, selection and reports of its framework.
- **Work with files.** The packages and the actions never choose where the timings live.
- **Keep the action paths.** Other repositories call them. New Jest actions start with `jest-`.

Run `bun run changeset` when a change reaches the users of a package. After the merge to `main`, the release workflow opens a pull request named `chore: release`. Merging that one publishes to npm. Each package has its own version.

| Path                                  | What                                                                |
| ------------------------------------- | ------------------------------------------------------------------- |
| [`packages/`](packages)               | The two CLIs, with a changelog each                                 |
| [`.github/actions/`](.github/actions) | The public actions                                                  |
| [`examples/`](examples)               | Small projects that the end-to-end workflows run                    |
| [`docs/`](docs/README.md)             | The integration guides                                              |
| [`openspec/`](openspec)               | The requirements, and the changes in progress                       |
| [`AGENTS.md`](AGENTS.md)              | The internals of the Playwright package, and rules for contributors |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/section-license-dark.svg">
  <img src=".github/assets/section-license-light.svg" alt="License: test-orchestrator / MIT" width="100%">
</picture>

## License

MIT. See [LICENSE](LICENSE).
