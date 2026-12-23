import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import RunShard from "../src/commands/run-shard.js";
import { assignShards } from "../src/core/assign.js";
import { discoverTests } from "../src/core/discovery.js";
import { runShard } from "../src/core/runner.js";
import type { JestJsonReport, ShardTimingArtifact } from "../src/core/types.js";

// These tests run the real Jest in a temporary project.
const packageRoot = fileURLToPath(new URL("..", import.meta.url));
let root: string;

setDefaultTimeout(60_000);

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "run-shard-test-")));
  fs.symlinkSync(path.join(packageRoot, "node_modules"), path.join(root, "node_modules"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  // oclif sets it when a command fails, which would fail this test process.
  process.exitCode = 0;
});

function write(files: Record<string, string>): void {
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
}

async function planShard(jestArgs: string[] = []) {
  const { tests } = await discoverTests({ root, jestArgs });
  const assignment = assignShards({
    tests: tests.map((t) => ({ ...t, duration: 1 })),
    timings: null,
    shards: 1,
  });
  const plan = assignment.shards[0];
  if (!plan) throw new Error("no shard plan");
  return { assignment, plan };
}

/** Run the command on shard 1; `afterPlan` changes the project after discovery. */
async function runCommand(options: { jestArgs?: string[]; afterPlan?: () => void } = {}) {
  const { jestArgs = [], afterPlan } = options;
  const { assignment } = await planShard(jestArgs);
  afterPlan?.();
  const file = (name: string) => path.join(root, name);
  fs.writeFileSync(file("assignment.json"), JSON.stringify(assignment));
  const argv = ["--root", root, "--assignment", file("assignment.json"), "--shard", "1"];
  argv.push("--output", file("timing.json"), "--report-output", file("report.json"));
  for (const arg of jestArgs) argv.push(`--jest-args=${arg}`);

  let exitCode = 0;
  let message = "";
  try {
    await RunShard.run(argv, packageRoot);
  } catch (error) {
    const oclifError = error as Error & { oclif?: { exit?: number } };
    exitCode = oclifError.oclif?.exit ?? 1;
    message = oclifError.message;
  }
  const readJson = (name: string): unknown =>
    fs.existsSync(file(name)) ? JSON.parse(fs.readFileSync(file(name), "utf8")) : undefined;
  return {
    exitCode,
    message,
    timing: readJson("timing.json") as ShardTimingArtifact | undefined,
    report: readJson("report.json") as JestJsonReport | undefined,
  };
}

const PASSING = `test("passes", () => {});`;
const FAILING = `test("fails", () => { throw new Error("boom"); });`;

describe("run-shard exit code", () => {
  test("is 0 when every test passes", async () => {
    write({ "jest.config.js": "module.exports = {};", "a.test.js": PASSING });
    expect((await runCommand()).exitCode).toBe(0);
  });

  test.each([1, 3])(
    "is 1 when a test fails, after the artifacts are written (testFailureExitCode %d)",
    async (testFailureExitCode) => {
      write({
        "jest.config.js": `module.exports = { testFailureExitCode: ${testFailureExitCode} };`,
        "a.test.js": PASSING,
        "b.test.js": FAILING,
      });
      const { exitCode, message, timing, report } = await runCommand();
      expect(exitCode).toBe(1);
      expect(message).toContain('test failed: "fails"');
      expect(timing?.measurements.map((m) => m.fullName).sort()).toEqual(["fails", "passes"]);
      expect(report?.numFailedTests).toBe(1);
    },
  );

  test("is 1 when a suite fails to run", async () => {
    write({ "jest.config.js": "module.exports = {};", "a.test.js": PASSING, "b.test.js": PASSING });
    const { exitCode, message, timing } = await runCommand({
      afterPlan: () => write({ "b.test.js": `throw new Error("broken import");` }),
    });
    expect(exitCode).toBe(1);
    expect(message).toContain("test suite failed to run");
    expect(message).toContain("broken import");
    expect(message).not.toContain("NOT executed");
    expect(timing?.measurements).toHaveLength(1);
  });

  test("is 1 when Jest fails without a failed test", async () => {
    write({
      "jest.config.js": `module.exports = {
        collectCoverage: true,
        coverageReporters: ["json"],
        coverageThreshold: { global: { branches: 100 } },
      };`,
      "lib.js": "module.exports = (x) => { if (x) { return 1; } return 2; };",
      "a.test.js": `test("covers half", () => { require("./lib")(false); });`,
    });
    // Discovery runs no test body, so it cannot meet the threshold.
    const { plan } = await planShard(["--coverage=false"]);
    const result = await runShard({ root, plan });
    expect(result.ok).toBe(false);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toContain("without a failed test");
  });

  test("is 1 when only Jest's exit code reports the failure, in any batch", async () => {
    write({
      "jest.config.js": `module.exports = { reporters: ["./reporter.js"] };`,
      "reporter.js": `module.exports = class {
        onRunComplete(_contexts, results) {
          const ran = results.testResults.map((r) => r.testFilePath).join();
          if (results.numPassedTests > 0 && ran.includes("a.test.js")) process.exitCode = 1;
        }
      };`,
      "a.test.js": PASSING,
      "b.test.js": PASSING,
    });
    const { plan } = await planShard();
    const files = plan.files.toSorted();
    const result = await runShard({ root, plan: { ...plan, files }, batchSize: 1 });
    expect(result.report?.success).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.failures).toHaveLength(1);
    expect(result.measurements).toHaveLength(2);
  });

  test("is 2 and lists every problem when a mismatch and a failure happen together", async () => {
    write({
      "jest.config.js": "module.exports = {};",
      "a.test.js": `test("gone one", () => {}); test("gone two", () => {}); ${FAILING}`,
    });
    const { exitCode, message, timing } = await runCommand({
      afterPlan: () => write({ "a.test.js": FAILING }),
    });
    expect(exitCode).toBe(2);
    expect(message).toContain('NOT executed: "gone one"');
    expect(message).toContain('NOT executed: "gone two"');
    expect(message).toContain('test failed: "fails"');
    expect(timing?.measurements).toHaveLength(1);
  });

  test("is 2 when Jest itself cannot run", async () => {
    write({ "jest.config.js": "module.exports = {};", "a.test.js": PASSING });
    const { exitCode, timing } = await runCommand({
      afterPlan: () => write({ "jest.config.js": "throw new Error('bad config');" }),
    });
    expect(exitCode).toBe(2);
    expect(timing).toBeUndefined();
  });

  test("covers every batch, not only the last one", async () => {
    write({ "jest.config.js": "module.exports = {};", "a.test.js": FAILING, "b.test.js": PASSING });
    const { plan } = await planShard();
    const result = await runShard({ root, plan, batchSize: 1 });
    expect(result.ok).toBe(false);
    expect(result.failures).toHaveLength(1);
    expect(result.measurements).toHaveLength(2);
  });
});

describe("run-shard keeps the project's setupFilesAfterEnv", () => {
  // Each setup file records its name; the test passes only when exactly
  // the expected files ran, once each and in order.
  const record = (name: string) =>
    `globalThis.setupRuns = [...(globalThis.setupRuns ?? []), "${name}"];`;
  const expectRuns = (...names: string[]) =>
    `test("setup ran", () => { expect(globalThis.setupRuns).toEqual(${JSON.stringify(names)}); });`;

  const ALL_PASSED = { exitCode: 0, message: "", report: { success: true } };

  test("from the Jest config, with <rootDir> and a preset", async () => {
    write({
      "jest.config.js": `module.exports = {
        preset: "./preset/jest-preset.js",
        setupFilesAfterEnv: ["<rootDir>/setup.js"],
      };`,
      "preset/jest-preset.js": `module.exports = { setupFilesAfterEnv: ["./preset/setup.js"] };`,
      "preset/setup.js": record("preset"),
      "setup.js": record("config"),
      "a.test.js": expectRuns("preset", "config"),
    });
    expect(await runCommand()).toMatchObject(ALL_PASSED);
  });

  test("from package.json", async () => {
    write({
      "package.json": `{ "jest": { "setupFilesAfterEnv": ["./setup.js"] } }`,
      "setup.js": record("package"),
      "a.test.js": expectRuns("package"),
    });
    expect(await runCommand()).toMatchObject(ALL_PASSED);
  });

  test("from --config in the jest args, with an explicit --testRunner", async () => {
    write({
      "other.config.js": `module.exports = { setupFilesAfterEnv: ["./setup.js"] };`,
      "setup.js": record("other"),
      "a.test.js": expectRuns("other"),
    });
    const jestArgs = ["--config other.config.js --testRunner jest-circus/runner"];
    expect(await runCommand({ jestArgs })).toMatchObject(ALL_PASSED);
  });

  test("separately for each entry of projects", async () => {
    write({
      "jest.config.js": `module.exports = { projects: ["<rootDir>/one", "<rootDir>/two"] };`,
      "one/jest.config.js": `module.exports = { setupFilesAfterEnv: ["<rootDir>/setup.js"] };`,
      "one/setup.js": record("one"),
      "one/a.test.js": expectRuns("one"),
      "two/jest.config.js": `module.exports = { setupFilesAfterEnv: ["<rootDir>/setup.js"] };`,
      "two/setup.js": record("two"),
      "two/a.test.js": expectRuns("two"),
    });
    const result = await runCommand();
    expect(result).toMatchObject(ALL_PASSED);
    expect(result.timing?.measurements).toHaveLength(2);
  });

  test("when the jest args already pass --setupFilesAfterEnv", async () => {
    write({
      "jest.config.js": `module.exports = { setupFilesAfterEnv: ["./setup.js"] };`,
      "setup.js": record("config"),
      "a.test.js": expectRuns("config"),
    });
    const jestArgs = ["--setupFilesAfterEnv ./setup.js"];
    expect(await runCommand({ jestArgs })).toMatchObject(ALL_PASSED);
  });

  test("when a setup file mocks fs, and still selects exact tests", async () => {
    write({
      "jest.config.js": `module.exports = { setupFilesAfterEnv: ["./setup.js"] };`,
      "setup.js": `jest.mock("fs", () => ({}));`,
      "a.test.js": `${PASSING} ${FAILING}`,
    });
    const { plan } = await planShard();
    const selection = plan.selection.filter((s) => s.fullName === "passes");
    const result = await runShard({ root, plan: { ...plan, selection } });
    expect(result.failures).toEqual([]);
    expect(result.problems).toEqual([]);
    expect(result.measurements.map((m) => m.fullName)).toEqual(["passes"]);
  });
});

describe("run-shard keeps the project's testRunner", () => {
  const circusRunner = ["jest", "@jest/core", "jest-config", "jest-circus/runner"].reduce(
    (from, name) => createRequire(from).resolve(name),
    path.join(packageRoot, "package.json"),
  );
  const typescript = createRequire(import.meta.url).resolve("typescript");
  // `enum` needs a real transform: Node's type stripping rejects it.
  const typescriptProject = {
    "ts/jest.config.js": `module.exports = {
      testRunner: "<rootDir>/runner.ts",
      transform: { "\\\\.ts$": "<rootDir>/transform.js" },
    };`,
    "ts/transform.js": `const ts = require(${JSON.stringify(typescript)});
      const compilerOptions = { module: "commonjs", esModuleInterop: true };
      module.exports = {
        process: (code) => ({ code: ts.transpileModule(code, { compilerOptions }).outputText }),
      };`,
    "ts/runner.ts": `import circus from ${JSON.stringify(circusRunner)};
      enum Label { Name = "typescript" }
      export default async (...args: unknown[]) => {
        (args[2] as any).global.runnerName = Label.Name;
        return (circus as any)(...args);
      };`,
    "ts/a.test.js": `test("custom", () => { expect(globalThis.runnerName).toBe("typescript"); });`,
  };
  const plainProject = {
    "jest.config.js": `module.exports = {
      projects: ["<rootDir>/plain", "<rootDir>/ts"],
      testSequencer: "<rootDir>/sequencer.js",
    };`,
    // The project without a transform always loads the test runner first.
    "sequencer.js": `module.exports = class {
      sort(tests) { return [...tests].sort((a, b) => (a.path < b.path ? -1 : 1)); }
      cacheResults() {}
    };`,
    "plain/jest.config.js": "module.exports = { transform: {} };",
    "plain/a.test.js": PASSING,
  };

  test("when it needs the transform of its own project", async () => {
    write({ ...typescriptProject, ...plainProject });
    const { plan } = await planShard();
    const result = await runShard({ root, plan, jestArgs: ["--runInBand"] });
    expect(result).toMatchObject({ ok: true, failures: [], problems: [] });
    expect(result.measurements).toHaveLength(2);
  });

  test("and a broken one fails only its own project", async () => {
    write({ ...typescriptProject, ...plainProject });
    const { plan } = await planShard();
    write({ "ts/runner.ts": `throw new Error("broken runner");` });
    const result = await runShard({ root, plan, jestArgs: ["--runInBand"] });
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toContain("broken runner");
    expect(result.problems).toEqual([]);
    expect(result.measurements).toHaveLength(1);
  });

  test("when it is an ES module with top-level await", async () => {
    write({
      "jest.config.js": `module.exports = { testRunner: "<rootDir>/runner.mjs" };`,
      "runner.mjs": `const circus = await import(${JSON.stringify(circusRunner)});
        export default (...args) => circus.default.default(...args);`,
      "a.test.js": PASSING,
    });
    const { plan } = await planShard();
    expect(await runShard({ root, plan })).toMatchObject({ ok: true, failures: [] });
  });
});

test("run-shard works with native ES modules", async () => {
  const nodeOptions = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = "--experimental-vm-modules";
  try {
    write({
      "package.json": `{ "type": "module" }`,
      "jest.config.js": `export default { transform: {}, setupFilesAfterEnv: ["./setup.js"] };`,
      "setup.js": "globalThis.setupRan = true; export {};",
      "a.test.js": `import fs from "node:fs";
        test("esm", () => { expect(globalThis.setupRan && !!fs).toBe(true); });`,
    });
    expect(await runCommand()).toMatchObject({ exitCode: 0, message: "" });
  } finally {
    if (nodeOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = nodeOptions;
  }
});
