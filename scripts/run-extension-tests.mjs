import path from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runTests } from "@vscode/test-electron";

const here = path.dirname(fileURLToPath(import.meta.url));
const extensionDevelopmentPath = path.resolve(here, "..");
const extensionTestsPath = path.resolve(
  extensionDevelopmentPath,
  "extension-test",
  "index.js",
);
const defaultProject = "C:\\allout-working-dir\\csl_tests\\class_inheritance";
const realProject = process.env.CSL_TEST_PROJECT ?? defaultProject;
const launchArgs = ["--disable-gpu", "--disable-updates"];
if (process.env.CSL_COMPILER_PATH && existsSync(realProject)) {
  launchArgs.push(realProject);
  process.env.CSL_EXTENSION_HOST_PROJECT = realProject;
}

try {
  await runTests({
    version: process.env.VSCODE_TEST_VERSION ?? "1.91.1",
    extensionDevelopmentPath,
    extensionTestsPath,
    launchArgs,
  });
} catch (error) {
  console.error("Extension-host smoke test failed:", error);
  process.exitCode = 1;
}
