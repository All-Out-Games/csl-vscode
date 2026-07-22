import { readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export function findNewestCompiler() {
  if (process.env.CSL_COMPILER_PATH) return path.resolve(process.env.CSL_COMPILER_PATH);
  const appData = process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming");
  const allOut = path.join(appData, "AllOut");
  try {
    return readdirSync(allOut, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(allOut, entry.name, "AllOutClient.exe"))
      .filter((file) => {
        try {
          return statSync(file).isFile();
        } catch {
          return false;
        }
      })
      .map((file) => ({ file, modified: statSync(file).mtimeMs }))
      .sort((left, right) => right.modified - left.modified)[0]?.file ?? null;
  } catch {
    return null;
  }
}

export function resolveCslSourceRoot(projectRoot) {
  const root = path.resolve(projectRoot);
  try {
    const entries = readdirSync(root, { withFileTypes: true });
    if (entries.some((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".csl"))) {
      return root;
    }

    const scripts = path.join(root, "scripts");
    if (statSync(scripts).isDirectory()) return scripts;
  } catch {
    // Let the compiler report an actionable error for a missing or invalid root.
  }
  return root;
}

export function analyzeProject(projectRoot, compiler = findNewestCompiler()) {
  if (!compiler) throw new Error("No AllOutClient.exe found under %APPDATA%\\AllOut.");
  const sourceRoot = resolveCslSourceRoot(projectRoot);
  const result = spawnSync(
    compiler,
    ["-gui", "-csl", sourceRoot, "-csl_analysis_json"],
    {
      cwd: path.dirname(compiler),
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: 120_000,
      windowsHide: true,
    },
  );
  if (result.error) throw result.error;
  const start = result.stdout.indexOf('{"schema":');
  if (start < 0) {
    throw new Error(
      `Compiler produced no analysis JSON (exit ${result.status}): ` +
        (result.stderr || result.stdout).trim().slice(0, 2000),
    );
  }
  const analysis = JSON.parse(result.stdout.slice(start));
  return {
    compiler,
    sourceRoot,
    schema: analysis.schema,
    success: analysis.success,
    diagnostics: analysis.diagnostics,
    declarations: analysis.declarations.length,
    occurrences: analysis.occurrences.length,
  };
}

function compactResult(result, projectRoot) {
  return {
    schema: result.schema,
    success: result.success,
    diagnostics: result.diagnostics.slice(0, 50).map((diagnostic) => ({
      severity: diagnostic.severity,
      file: path.relative(projectRoot, diagnostic.file),
      line: diagnostic.line + 1,
      character: diagnostic.character + 1,
      message: diagnostic.message,
    })),
    declarations: result.declarations,
    occurrences: result.occurrences,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const projectRoot = path.resolve(process.argv[2] ?? process.cwd());
    const result = analyzeProject(projectRoot);
    console.log(JSON.stringify(compactResult(result, projectRoot), null, 2));
    if (!result.success) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
