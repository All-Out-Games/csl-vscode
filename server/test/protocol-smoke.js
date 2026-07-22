/* eslint-disable no-console */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { URI } = require("vscode-uri");
const { LspClient } = require("./integration");

async function main() {
  const repo = path.resolve(__dirname, "..", "..");
  const server = path.join(repo, "dist", "server.js");
  assert.ok(fs.existsSync(server), `Production server bundle not found: ${server}`);

  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "csl-lsp-protocol-"));
  const client = new LspClient(process.execPath, [server, "--stdio"], { cwd: repo });
  try {
    const initialized = await client.request("initialize", {
      processId: process.pid,
      rootUri: URI.file(workspace).toString(),
      workspaceFolders: [{ uri: URI.file(workspace).toString(), name: "empty" }],
      capabilities: {},
      initializationOptions: { analysisDebounceMs: 300 },
    });
    assert.equal(initialized.capabilities.definitionProvider, true);
    assert.equal(initialized.capabilities.hoverProvider, true);
    assert.equal(initialized.capabilities.completionProvider.triggerCharacters.includes("."), true);
    assert.equal(initialized.capabilities.semanticTokensProvider.full, true);
    console.log("Bundled language-server protocol smoke test passed.");
  } finally {
    await client.close();
    fs.rmSync(workspace, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
