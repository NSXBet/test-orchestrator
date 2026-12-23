# Playwright Orchestrator Example

This is a minimal Playwright project for testing the orchestrator's test distribution capabilities.

## Test Structure

The tests have predictable, controlled durations:

| File                 | Tests   | Total Duration |
| -------------------- | ------- | -------------- |
| `short.spec.ts`      | 4 tests | ~1 minute      |
| `medium.spec.ts`     | 4 tests | ~2 minutes     |
| `long.spec.ts`       | 3 tests | ~3 minutes     |
| `extra-long.spec.ts` | 3 tests | ~5 minutes     |

**Total: 14 tests, ~11 minutes**

## Usage

### Install dependencies

```bash
cd examples/basic
npm install
npx playwright install chromium
```

### Run all tests

```bash
npm test
```

### List tests (for orchestrator discovery)

```bash
npm run test:list
```

### Run with orchestrator (from project root)

```bash
# Build the orchestrator
bun run build

# Generate a Playwright test list from the example directory
cd examples/basic
npx playwright test --list --reporter=json > test-list.json
cd ../..

# Assign tests to shards
./packages/playwright-orchestrator/bin/run.js assign --test-list ./examples/basic/test-list.json --shards 3

# Write a shard's test list and run it
./packages/playwright-orchestrator/bin/run.js assign --test-list ./examples/basic/test-list.json --shards 3 --output-format json > assignment.json
jq -r '.testListFiles."1"' assignment.json > shard-1.txt
cd examples/basic && npx playwright test --test-list ../../shard-1.txt
```

## Expected Optimal Distribution (3 shards)

With optimal distribution across 3 shards, each shard should have ~3.7 minutes of tests.

Example optimal assignment:

- **Shard 1**: extra-long test 2 (120s) + quick test 4 (15s) = ~135s (~2.25min)
- **Shard 2**: extra-long test 1 (90s) + medium test 2 (45s) = ~135s (~2.25min)
- **Shard 3**: extra-long test 3 (90s) + medium test 1 (30s) + quick test 1 (10s) = ~130s (~2.17min)

(Actual distribution may vary based on algorithm optimization)

## Jest fixture

The same directory also contains an independent Jest fixture under `jest-tests/`.
It has 14 controlled-duration tests, including exact-selection hostile names such
as pipes, dollar signs, backslashes, parentheses, and case variants.

```bash
cd examples/basic
npm install
npm run test:jest

# From the repository root, discover, assign, and run one Jest shard.
bun run build -- --filter=@nsxbet/jest-orchestrator
./packages/jest-orchestrator/bin/run.js discover --root examples/basic --output jest-tests.json
./packages/jest-orchestrator/bin/run.js assign --manifest jest-tests.json --shards 2 --output jest-assignment.json
./packages/jest-orchestrator/bin/run.js run-shard --root examples/basic --assignment jest-assignment.json --shard 1 --output shard-timing-1.json
```

Run `mise run act-e2e-jest` to exercise the complete cached-timing GitHub Actions pipeline locally.
