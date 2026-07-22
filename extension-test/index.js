const assert = require("node:assert/strict");
const path = require("node:path");
const vscode = require("vscode");

async function eventually(action, predicate, description, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  let value;
  while (Date.now() < deadline) {
    value = await action();
    if (predicate(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.fail(`${description}. Last value: ${JSON.stringify(value)}`);
}

async function run() {
  const extension = vscode.extensions.getExtension("AllOut.csl-language-tools");
  assert.ok(extension, "The production extension manifest was not discovered.");
  await extension.activate();
  assert.equal(extension.isActive, true);

  const commands = new Set(await vscode.commands.getCommands(true));
  for (const command of [
    "csl.selectCompiler",
    "csl.restartLanguageServer",
    "csl.showOutput",
    "ao.autoAttach",
  ]) {
    assert.ok(commands.has(command), `Expected command to be registered: ${command}`);
  }

  await vscode.commands.executeCommand("csl.showOutput");

  const project = process.env.CSL_EXTENSION_HOST_PROJECT;
  if (project) {
    const uri = vscode.Uri.file(path.join(project, "test.csl"));
    const document = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(document);
    const source = document.getText();
    const first = source.indexOf("get_x");
    const second = source.indexOf("get_x", first + 1);
    assert.ok(second >= 0, "Expected a get_x call in the real test project.");
    const definitions = await eventually(
      () =>
        vscode.commands.executeCommand(
          "vscode.executeDefinitionProvider",
          uri,
          document.positionAt(second + 2),
        ),
      (locations) => Array.isArray(locations) && locations.length > 0,
      "Compiler-backed definition did not become available",
    );
    assert.equal(definitions[0].uri.fsPath.toLowerCase(), uri.fsPath.toLowerCase());
    assert.equal(definitions[0].range.start.line, 7);

    const returnOffset = source.indexOf("return x;");
    assert.ok(returnOffset >= 0);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      uri,
      new vscode.Range(
        document.positionAt(returnOffset),
        document.positionAt(returnOffset + "return x;".length),
      ),
      "return definitely_missing_extension_host_symbol;",
    );
    assert.equal(await vscode.workspace.applyEdit(edit), true);
    await eventually(
      () => vscode.languages.getDiagnostics(uri),
      (diagnostics) =>
        diagnostics.some((diagnostic) =>
          diagnostic.message.includes("definitely_missing_extension_host_symbol"),
        ),
      "Compiler diagnostic for an unsaved editor buffer did not become available",
    );
    await vscode.commands.executeCommand("workbench.action.files.revert");

    await vscode.commands.executeCommand("csl.restartLanguageServer");
    const definitionsAfterRestart = await eventually(
      () =>
        vscode.commands.executeCommand(
          "vscode.executeDefinitionProvider",
          uri,
          document.positionAt(second + 2),
        ),
      (locations) => Array.isArray(locations) && locations.length > 0,
      "Compiler-backed definition did not recover after a language-server restart",
    );
    assert.equal(
      definitionsAfterRestart[0].range.start.line,
      7,
      "Restarted language server returned the wrong definition.",
    );
  }

  console.log("Extension-host activation smoke test passed.");
}

module.exports = { run };
