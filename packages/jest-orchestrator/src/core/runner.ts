import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyShardRun } from "./assign.js";
import { formatDuration } from "./format-duration.js";
import type { JestJsonReport, ShardPlan } from "./types.js";
import { splitJestArgs } from "./types.js";

/**
 * Shard execution via the exact-selection shim.
 *
 * The shard's (file, fullName) allowlist is written to a temp manifest,
 * passed to jest through the JEST_ORCHESTRATOR_SELECTION env var, and
 * consumed by the selection shim. A test runner wrapper adds the shim to
 * the setupFilesAfterEnv of each Jest project, keeping the user's files.
 * The shim marks non-allowlisted tests as 'skip' BEFORE execution —
 * no regex patterns anywhere.
 *
 * After each batch we verify executed == expected in both directions.
 */

export interface RunShardOptions {
  root: string;
  plan: Pick<ShardPlan, "files" | "selection" | "shard">;
  jestArgs?: string[];
  jestBin?: string;
  timeoutMs?: number;
  /** Max files per jest invocation (argv-limit guard) */
  batchSize?: number;
}

export interface ShardRunResult {
  shard: number;
  /** True when the coverage check and every test passed */
  ok: boolean;
  /** Coverage mismatches: the run did not execute exactly its plan */
  problems: string[];
  /** Failed tests, suites that failed to run, and other Jest failures */
  failures: string[];
  /** Extracted measurements for the timing store */
  measurements: Array<{ file: string; fullName: string; duration: number }>;
  report?: JestJsonReport;
}

/** Subset of `jest --showConfig` that we consume */
interface JestShowConfig {
  configs: Array<{ id: string; testRunner: string }>;
  globalConfig: { testFailureExitCode: number };
}

const DEFAULT_BATCH_SIZE = 400;
const TEST_RUNNER_PATH = fileURLToPath(new URL("../jest-runner/test-runner.cjs", import.meta.url));

export class ShardRunError extends Error {
  constructor(
    message: string,
    readonly stderrTail: string,
  ) {
    super(message);
    this.name = "ShardRunError";
  }
}

/**
 * Resolve the selection shim shipped with this package. The files in
 * jest-runner/ are plain JavaScript copied to dist by the build.
 */
export function selectionShimPath(): string {
  return fileURLToPath(new URL("../jest-runner/selection-shim.cjs", import.meta.url));
}

/**
 * Execute a shard and verify coverage. Throws ShardRunError on jest
 * infrastructure failures; test failures are NOT errors — they surface
 * in `failures` and the report, so callers can still save the timings.
 */
export async function runShard(opts: RunShardOptions): Promise<ShardRunResult> {
  const { shard, files, selection } = opts.plan;
  const batches = chunk(
    files.map((f) => path.resolve(opts.root, f)),
    opts.batchSize ?? DEFAULT_BATCH_SIZE,
  );
  const measurements: ShardRunResult["measurements"] = [];
  const problems: string[] = [];
  let mergedReport: JestJsonReport | undefined;

  const shimPath = selectionShimPath();
  // Files arrive in the plan as jest reported them (on Windows:
  // forward slashes from our normalization); resolve each to the
  // native form once and use it everywhere comparisons are made —
  // --runTestsByPath args, the shim allowlist, and verification.
  const resolveNative = (f: string) => path.resolve(opts.root, f);
  const jestArgs = splitJestArgs(opts.jestArgs ?? []);
  const manifest = {
    // Each project's own test runner, by Jest project id
    testRunners: {} as Record<string, string>,
    selection: selection.map((s) => ({
      file: resolveNative(s.file),
      fullName: s.fullName,
    })),
  };
  const manifestDir = fs.mkdtempSync(path.join(os.tmpdir(), "jest-orchestrator-"));
  const manifestPath = path.join(manifestDir, "selection.json");
  const runJest = async <T>(args: string[], exitCodes: number[]) => {
    const { code, stdout, stderr } = await spawnJestCapture(opts.root, args, {
      jestBin: opts.jestBin,
      timeoutMs: opts.timeoutMs ?? 30 * 60 * 1000,
      selectionManifestPath: manifestPath,
      shimPath,
    });
    if (!exitCodes.includes(code)) {
      throw new ShardRunError(
        `shard ${shard}: jest exited with code ${code}\n${tail(stderr, 2000)}`,
        tail(stderr, 2000),
      );
    }
    try {
      return { code, output: JSON.parse(stdout) as T };
    } catch {
      throw new ShardRunError(
        `shard ${shard}: jest did not emit valid JSON\n${tail(stderr, 2000)}`,
        tail(stderr, 2000),
      );
    }
  };
  let exitedNonzero = false;
  try {
    let testFailureExitCode = 1;
    if (batches.length > 0) {
      const { output } = await runJest<JestShowConfig>([...jestArgs, "--showConfig"], [0]);
      const { configs, globalConfig } = output;
      testFailureExitCode = globalConfig.testFailureExitCode;
      for (const config of configs) manifest.testRunners[config.id] = config.testRunner;
      fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    }
    for (const batch of batches) {
      const args = [
        ...withoutTestRunner(jestArgs),
        "--testRunner",
        TEST_RUNNER_PATH,
        "--runTestsByPath",
        ...batch,
        // Assertion locations power `annotate` file/line annotations.
        "--testLocationInResults",
        "--json",
      ];
      const { code, output: report } = await runJest<JestJsonReport>(args, [
        0,
        1,
        testFailureExitCode,
      ]);
      exitedNonzero ||= code !== 0;
      mergedReport = mergedReport
        ? {
            // Sum the aggregate counters and concatenate suites so the
            // report covers EVERY batch, not just the last one (annotate
            // and the E2E merge step read this report).
            numTotalTests: mergedReport.numTotalTests + report.numTotalTests,
            numPassedTests: mergedReport.numPassedTests + report.numPassedTests,
            numFailedTests: mergedReport.numFailedTests + report.numFailedTests,
            numPendingTests: mergedReport.numPendingTests + report.numPendingTests,
            numTodoTests: mergedReport.numTodoTests + report.numTodoTests,
            success: mergedReport.success && report.success,
            testResults: [...mergedReport.testResults, ...report.testResults],
          }
        : report;

      // A suite that failed to run executed nothing. It is reported as a
      // failure, not as one coverage problem for each of its tests.
      const notRun = new Set(report.testResults.filter(failedToRun).map((s) => s.name));
      const executed: Array<{ file: string; fullName: string }> = [];
      for (const suite of report.testResults) {
        for (const a of suite.assertionResults) {
          if (a.status === "passed" || a.status === "failed") {
            measurements.push({
              file: suite.name,
              fullName: a.fullName,
              duration: a.duration ?? 0,
            });
            if (!notRun.has(suite.name)) {
              executed.push({ file: suite.name, fullName: a.fullName });
            }
          }
        }
      }
      // Static skips/todos are in the selection (discovery sees them)
      // but never execute: circus reports them 'pending'/'todo'. They
      // are verified by presence in the report, not by measurement.
      const expectedAll = manifest.selection.filter(
        (s) => batch.includes(s.file) && !notRun.has(s.file),
      );
      const skipped = new Set(
        report.testResults.flatMap((s) =>
          s.assertionResults
            .filter((a) => a.status === "pending" || a.status === "todo")
            .map((a) => `${s.name}::${a.fullName}`),
        ),
      );
      const expectedExecutable = expectedAll.filter(
        (s) => !skipped.has(`${s.file}::${s.fullName}`),
      );
      problems.push(
        ...verifyShardRun({
          expected: expectedExecutable,
          executed,
          shard,
        }),
      );
    }
  } finally {
    fs.rmSync(path.dirname(manifestPath), { recursive: true, force: true });
  }

  const failures = mergedReport ? describeFailures(mergedReport, exitedNonzero, shard) : [];
  return {
    shard,
    ok: problems.length === 0 && failures.length === 0,
    measurements,
    problems,
    failures,
    report: mergedReport,
  };
}

type SuiteResult = JestJsonReport["testResults"][number];

function failedToRun(suite: SuiteResult): boolean {
  return suite.status === "failed" && suite.assertionResults.length === 0;
}

function describeFailures(report: JestJsonReport, exitedNonzero: boolean, shard: number): string[] {
  // Jest's own verdict: failed tests and suites, but also an unmet
  // coverageThreshold or a reporter error. A reporter can also set
  // process.exitCode, which only the exit code shows.
  if (report.success && !exitedNonzero) return [];
  const failures = report.testResults.flatMap((suite) => {
    const failed = suite.assertionResults.filter((a) => a.status === "failed");
    if (suite.status === "failed" && failed.length === 0) {
      return [`shard ${shard}: test suite failed to run: ${suite.name}\n${suite.message ?? ""}`];
    }
    return failed.map((a) => `shard ${shard}: test failed: "${a.fullName}" (${suite.name})`);
  });
  return failures.length > 0
    ? failures
    : [
        `shard ${shard}: jest reported a failure without a failed test (for example an unmet coverageThreshold or a reporter error)`,
      ];
}

/** Jest rejects a repeated --testRunner; --showConfig already resolved it. */
function withoutTestRunner(args: string[]): string[] {
  const index = args.findIndex((arg) => /^--(testRunner|test-runner)(=|$)/.test(arg));
  return index === -1 ? args : args.toSpliced(index, args[index]?.includes("=") ? 1 : 2);
}

function chunk<T>(arr: T[], size: number): T[][] {
  if (arr.length === 0) return [];
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function tail(s: string, n: number): string {
  return s.length <= n ? s : `...${s.slice(-n)}`;
}

function spawnJestCapture(
  cwd: string,
  args: string[],
  opts: {
    jestBin?: string;
    timeoutMs: number;
    selectionManifestPath: string;
    shimPath: string;
  },
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const bin = opts.jestBin ?? resolveJestBinFrom(cwd);
    const child = spawn(bin, args, {
      cwd,
      env: {
        ...process.env,
        JEST_ORCHESTRATOR_SELECTION: opts.selectionManifestPath,
        JEST_ORCHESTRATOR_SHIM: opts.shimPath,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new ShardRunError(`shard run timed out after ${formatDuration(opts.timeoutMs)}`, ""));
    }, opts.timeoutMs);
    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

function resolveJestBinFrom(cwd: string): string {
  const local = path.join(cwd, "node_modules", ".bin", "jest");
  if (fs.existsSync(local)) return local;
  return "jest";
}
