/**
 * Jest test runner that adds the selection shim to each project's own
 * `setupFilesAfterEnv`, then hands over to the project's test runner.
 *
 * Passing `--setupFilesAfterEnv` on the command line would replace the
 * list from the Jest config. Here Jest has already resolved the config
 * (presets, `<rootDir>`, `projects`), so nothing in it is lost.
 */
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");

const { testRunners } = JSON.parse(
  fs.readFileSync(process.env.JEST_ORCHESTRATOR_SELECTION, "utf8"),
);

// Jest transforms a custom runner (such as TypeScript) only while it loads
// this module, so load them here. The current project is not known yet: keep
// an error for the project that uses the runner.
const loadedRunners = new Map();
for (const testRunner of new Set(Object.values(testRunners))) {
  try {
    loadedRunners.set(testRunner, { module: require(testRunner) });
  } catch (error) {
    loadedRunners.set(testRunner, { error });
  }
}
// Each project has its own transform: load this module again for the next one.
delete require.cache[__filename];

async function getRunner(testRunner) {
  const { module: loaded, error } = loadedRunners.get(testRunner);
  if (!error) return loaded.default ?? loaded;
  // Same fallback as Jest for a runner that is an ES module.
  if (error.code === "ERR_REQUIRE_ESM" || error.code === "ERR_REQUIRE_ASYNC_MODULE") {
    return (await import(pathToFileURL(testRunner).href)).default;
  }
  throw error;
}

module.exports = async (globalConfig, config, ...rest) => {
  const testRunner = testRunners[config.id];
  if (!testRunner) {
    throw new Error(
      `jest-orchestrator: no test runner known for the Jest project at ${config.rootDir} (id ${config.id})`,
    );
  }
  const run = await getRunner(testRunner);
  // The shim goes first: a user setup file may mock `fs` or replace
  // `expect`, and the shim needs the real ones to read the selection.
  const setupFilesAfterEnv = [process.env.JEST_ORCHESTRATOR_SHIM, ...config.setupFilesAfterEnv];
  return run(globalConfig, { ...config, setupFilesAfterEnv }, ...rest);
};
