/* eslint-disable no-console */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { URI } = require("vscode-uri");
const { LspClient, positionOf } = require("./integration");

async function main() {
  const repo = path.resolve(__dirname, "..", "..");
  const engine = process.env.CSL_COMPILER_PATH ||
    "C:\\allout-working-dir\\build_client\\Debug\\AllOutClient.exe";
  const scripts = process.env.CSL_LARGE_PROJECT ||
    path.resolve(repo, "..", "games", "random-roles", "scripts");
  const sourceFile = path.join(scripts, "main.csl");
  assert.ok(fs.existsSync(engine), `Compiler not found: ${engine}`);
  assert.ok(fs.existsSync(sourceFile), `Large CSL project not found: ${sourceFile}`);

  const source = fs.readFileSync(sourceFile, "utf8");
  const uri = URI.file(sourceFile).toString();
  const rootUri = URI.file(path.dirname(scripts)).toString();
  const client = new LspClient(
    process.execPath,
    [process.env.CSL_SERVER_PATH || path.join(repo, "dist", "server.js"), "--stdio"],
    {
      cwd: repo,
      env: { ...process.env, CSL_COMPILER_PATH: engine },
    },
  );

  try {
    await client.request("initialize", {
      processId: process.pid,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: "large-real-game" }],
      capabilities: {},
      initializationOptions: { compilerPath: engine },
    }, 30_000);
    client.notify("initialized", {});
    client.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: "csl", version: 1, text: source },
    });

    const started = Date.now();
    const methodUse = positionOf(source, "this.setup_spine_animator", 1, "this.".length + 3);
    const definition = await client.request("textDocument/definition", {
      textDocument: { uri },
      position: methodUse,
    }, 60_000);
    const location = Array.isArray(definition) ? definition[0] : definition;
    assert.equal(location.uri, uri);
    assert.equal(
      location.range.start.line,
      positionOf(source, "setup_spine_animator ::", 1).line,
    );

    const hover = await client.request("textDocument/hover", {
      textDocument: { uri },
      position: methodUse,
    }, 30_000);
    assert.match(hover.contents.value, /setup_spine_animator :: proc\(class Door\)/);

    const symbols = await client.request("textDocument/documentSymbol", {
      textDocument: { uri },
    }, 30_000);
    assert.ok(symbols.length > 75, `Expected a substantial source symbol index, got ${symbols.length}`);
    assert.ok(symbols.some((symbol) => symbol.name === "Door"));
    const sourceLines = source.split(/\r?\n/);
    for (const symbol of symbols) {
      const line = sourceLines[symbol.location.range.start.line];
      const sourceName = line.slice(
        symbol.location.range.start.character,
        symbol.location.range.end.character,
      );
      assert.equal(
        sourceName,
        symbol.name,
        `Document symbol ${symbol.name} does not point at source text.`,
      );
    }

    const workspaceSymbols = await client.request("workspace/symbol", {
      query: "Door_Unlock_Interactable",
    }, 30_000);
    assert.ok(workspaceSymbols.length >= 1);

    const tokens = await client.request("textDocument/semanticTokens/full", {
      textDocument: { uri },
    }, 30_000);
    assert.ok(tokens.data.length > 1_000, `Expected rich semantic tokens, got ${tokens.data.length}`);

    const elapsed = Date.now() - started;
    assert.ok(elapsed < 15_000, `Large-project first analysis took ${elapsed}ms`);
    console.log(`Large real-project LSP smoke test passed in ${elapsed}ms.`);
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
