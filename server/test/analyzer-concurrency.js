/* eslint-disable no-console */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { CompilerAnalyzer } = require("../../dist/compilerAnalyzer");

async function main() {
  const repo = path.resolve(__dirname, "..", "..");
  const engine = process.env.CSL_COMPILER_PATH ||
    "C:\\allout-working-dir\\build_client\\Debug\\AllOutClient.exe";
  const testsRoot = process.env.CSL_TESTS_ROOT || "C:\\allout-working-dir\\csl_tests";
  const projects = [
    path.join(testsRoot, "class_inheritance"),
    path.join(testsRoot, "global_variables"),
    path.join(testsRoot, "procedure_of_call"),
  ];
  const paintgame = process.env.CSL_PAINTGAME_PROJECT ||
    path.resolve(repo, "..", "games", "paintgame", "scripts");
  if (fs.existsSync(path.join(paintgame, "main.csl"))) {
    projects.push(paintgame);
  }
  assert.ok(fs.existsSync(engine), `Compiler not found: ${engine}`);
  for (const project of projects) {
    assert.ok(
      fs.existsSync(path.join(project, "test.csl")) ||
        fs.existsSync(path.join(project, "main.csl")),
      `CSL project not found: ${project}`,
    );
  }

  const analyzer = new CompilerAnalyzer(async () => engine, {
    log: () => {},
    error: (message) => console.error(message),
  });
  try {
    const snapshots = await Promise.all(
      projects.map((project) => analyzer.analyze(project, [])),
    );
    for (const snapshot of snapshots) {
      assert.equal(snapshot.success, true);
      assert.ok(snapshot.declarations.length > 0);
      assert.ok(snapshot.occurrences.length > 0);
    }
    const overloadSnapshot = snapshots[2];
    const fooDeclarations = overloadSnapshot.declarations.filter(
      (declaration) => declaration.name === "foo" && declaration.file.endsWith("test.csl"),
    );
    assert.equal(fooDeclarations.length, 3);
    const fooIds = new Set(fooDeclarations.map((declaration) => declaration.id));
    const callTargets = new Set(
      overloadSnapshot.occurrences
        .filter(
          (occurrence) =>
            occurrence.name === "foo" &&
            occurrence.line >= 49 &&
            fooIds.has(occurrence.target),
        )
        .map((occurrence) => occurrence.target),
    );
    assert.equal(callTargets.size, 3, "Each overload call should resolve to its concrete procedure.");
    console.log("Concurrent compiler analysis test passed.");
  } finally {
    await analyzer.dispose();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
