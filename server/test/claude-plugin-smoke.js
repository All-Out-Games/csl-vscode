/* eslint-disable no-console */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { URI } = require("vscode-uri");
const { LspClient, positionOf } = require("./integration");

function newestInstalledCompiler() {
  const allOut = path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "AllOut");
  if (!fs.existsSync(allOut)) return null;
  return fs.readdirSync(allOut, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(allOut, entry.name, "AllOutClient.exe"))
    .filter((file) => fs.existsSync(file))
    .map((file) => ({ file, modified: fs.statSync(file).mtimeMs }))
    .sort((left, right) => right.modified - left.modified)[0]?.file ?? null;
}

function resolvePluginValue(value, pluginRoot) {
  return value.replaceAll("${CLAUDE_PLUGIN_ROOT}", pluginRoot);
}

async function main() {
  const repo = path.resolve(__dirname, "..", "..");
  const pluginRoot = process.env.CSL_CLAUDE_PLUGIN_ROOT || path.join(repo, "claude-plugin");
  const config = JSON.parse(fs.readFileSync(path.join(pluginRoot, ".lsp.json"), "utf8")).csl;
  const command = resolvePluginValue(config.command, pluginRoot);
  const args = config.args.map((arg) => resolvePluginValue(arg, pluginRoot));
  const compiler = newestInstalledCompiler();
  const project = process.env.CSL_TEST_PROJECT ||
    "C:\\allout-working-dir\\csl_tests\\class_inheritance";
  const sourceFile = path.join(project, "test.csl");

  assert.ok(compiler, "No deployed AllOutClient.exe was found under %APPDATA%\\AllOut.");
  assert.ok(fs.existsSync(sourceFile), `Real CSL test project not found: ${sourceFile}`);

  const source = fs.readFileSync(sourceFile, "utf8");
  const uri = URI.file(sourceFile).toString();
  const rootUri = URI.file(project).toString();
  const environment = { ...process.env };
  delete environment.CSL_COMPILER_PATH;
  const client = new LspClient(command, args, { cwd: repo, env: environment });

  try {
    const initialized = await client.request("initialize", {
      processId: process.pid,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: "claude-plugin-smoke" }],
      capabilities: {},
      initializationOptions: config.initializationOptions,
    }, config.startupTimeout);
    assert.equal(initialized.capabilities.definitionProvider, true);
    assert.equal(initialized.capabilities.referencesProvider, true);

    const compilerLog = client.waitFor(
      "window/logMessage",
      (params) => params.message?.includes("[server] compiler:"),
      30_000,
    );
    client.notify("initialized", {});
    client.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "csl", version: 1, text: source },
    });

    const log = await compilerLog;
    assert.ok(
      path.resolve(log.message.slice(log.message.indexOf(":") + 1).trim()) === path.resolve(compiler),
      `Claude plugin selected an unexpected compiler: ${log.message}`,
    );

    const definition = await client.request("textDocument/definition", {
      textDocument: { uri },
      position: positionOf(source, "get_x", 2, 2),
    }, 30_000);
    const location = Array.isArray(definition) ? definition[0] : definition;
    assert.equal(location.uri, uri);
    assert.equal(location.range.start.line, 7);

    const hover = await client.request("textDocument/hover", {
      textDocument: { uri },
      position: positionOf(source, "get_x", 2, 2),
    });
    assert.match(hover.contents.value, /get_x :: proc\(class Base\) -> s64/);

    const invalid = source.replace("return x;", "return claude_plugin_missing_symbol;");
    const diagnosticsWait = client.waitFor(
      "textDocument/publishDiagnostics",
      (params) => params.uri === uri && params.diagnostics.some(
        (diagnostic) => diagnostic.message.includes("claude_plugin_missing_symbol"),
      ),
      30_000,
    );
    client.notify("textDocument/didChange", {
      textDocument: { uri, version: 2 },
      contentChanges: [{ text: invalid }],
    });
    const diagnostics = await diagnosticsWait;
    assert.ok(diagnostics.diagnostics.some((diagnostic) => diagnostic.source === "csl-compiler"));

    console.log(`Claude plugin smoke test passed with ${compiler}.`);
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
