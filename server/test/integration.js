/* eslint-disable no-console */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { URI } = require("vscode-uri");

class LspClient {
  constructor(command, args, options) {
    this.nextId = 1;
    this.pending = new Map();
    this.waiters = [];
    this.buffer = Buffer.alloc(0);
    this.stderr = "";
    this.process = spawn(command, args, {
      ...options,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.process.stdout.on("data", (chunk) => this.onData(chunk));
    this.process.stderr.setEncoding("utf8");
    this.process.stderr.on("data", (chunk) => {
      this.stderr += chunk;
    });
  }

  send(message) {
    const body = Buffer.from(JSON.stringify(message), "utf8");
    this.process.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.process.stdin.write(body);
  }

  request(method, params, timeoutMs = 15_000) {
    const id = this.nextId++;
    this.send({ jsonrpc: "2.0", id, method, params });
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for ${method}. Server stderr: ${this.stderr}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timeout });
    });
  }

  notify(method, params) {
    this.send({ jsonrpc: "2.0", method, params });
  }

  waitFor(method, predicate = () => true, timeoutMs = 15_000) {
    return new Promise((resolve, reject) => {
      const waiter = {
        method,
        predicate,
        resolve,
        reject,
        timeout: setTimeout(() => {
          this.waiters = this.waiters.filter((candidate) => candidate !== waiter);
          reject(new Error(`Timed out waiting for notification ${method}.`));
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  async close() {
    try {
      await this.request("shutdown", null, 5_000);
      this.notify("exit");
    } finally {
      if (this.process.exitCode === null) this.process.kill();
    }
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const header = this.buffer.subarray(0, headerEnd).toString("ascii");
      const match = header.match(/Content-Length:\s*(\d+)/i);
      if (!match) throw new Error(`Invalid LSP header: ${header}`);
      const length = Number(match[1]);
      const messageEnd = headerEnd + 4 + length;
      if (this.buffer.length < messageEnd) return;
      const body = this.buffer.subarray(headerEnd + 4, messageEnd).toString("utf8");
      this.buffer = this.buffer.subarray(messageEnd);
      this.onMessage(JSON.parse(body));
    }
  }

  onMessage(message) {
    if (Object.prototype.hasOwnProperty.call(message, "id") && !message.method) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timeout);
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(JSON.stringify(message.error)));
      else pending.resolve(message.result);
      return;
    }

    if (message.method) {
      for (const waiter of [...this.waiters]) {
        if (waiter.method === message.method && waiter.predicate(message.params)) {
          clearTimeout(waiter.timeout);
          this.waiters = this.waiters.filter((candidate) => candidate !== waiter);
          waiter.resolve(message.params);
        }
      }
    }
  }
}

function positionOf(text, needle, occurrence = 1, offset = 0) {
  let index = -1;
  for (let count = 0; count < occurrence; count++) {
    index = text.indexOf(needle, index + 1);
    assert.notEqual(index, -1, `Could not find occurrence ${occurrence} of ${needle}`);
  }
  index += offset;
  const before = text.slice(0, index);
  const lines = before.split(/\r?\n/);
  return { line: lines.length - 1, character: lines.at(-1).length };
}

async function main() {
  const repo = path.resolve(__dirname, "..", "..");
  const engine = process.env.CSL_COMPILER_PATH ||
    "C:\\allout-working-dir\\build_client\\Debug\\AllOutClient.exe";
  const project = process.env.CSL_TEST_PROJECT ||
    "C:\\allout-working-dir\\csl_tests\\class_inheritance";
  const sourceFile = path.join(project, "test.csl");
  assert.ok(fs.existsSync(engine), `Compiler not found: ${engine}`);
  assert.ok(fs.existsSync(sourceFile), `Real CSL test project not found: ${sourceFile}`);

  const source = fs.readFileSync(sourceFile, "utf8");
  const uri = URI.file(sourceFile).toString();
  const rootUri = URI.file(project).toString();
  const client = new LspClient(
    process.execPath,
    [process.env.CSL_SERVER_PATH || path.join(repo, "dist", "server.js"), "--stdio"],
    {
      cwd: repo,
      env: { ...process.env, CSL_COMPILER_PATH: engine },
    },
  );

  try {
    const initialize = await client.request("initialize", {
      processId: process.pid,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: "class_inheritance" }],
      capabilities: {},
      initializationOptions: { compilerPath: engine },
    });
    assert.equal(initialize.capabilities.definitionProvider, true);
    assert.equal(initialize.capabilities.referencesProvider, true);
    assert.ok(initialize.capabilities.renameProvider);
    client.notify("initialized", {});
    client.notify("textDocument/didOpen", {
      textDocument: {
        uri,
        languageId: "csl",
        version: 1,
        text: source,
      },
    });

    // This is intentionally the first semantic request. Workspace-symbol must
    // wait for initial compiler analysis instead of racing the scheduled warm-up.
    const initialWorkspaceMember = await client.request("workspace/symbol", {
      query: "Base.x",
    });
    assert.ok(
      initialWorkspaceMember.some(
        (symbol) => symbol.name === "x" && symbol.containerName === "Base",
      ),
      "The first workspace-symbol request should await the initial snapshot.",
    );

    const getXUse = positionOf(source, "get_x", 2, 2);
    const definition = await client.request("textDocument/definition", {
      textDocument: { uri },
      position: getXUse,
    });
    const definitionLocation = Array.isArray(definition) ? definition[0] : definition;
    assert.equal(definitionLocation.uri, uri);
    assert.equal(definitionLocation.range.start.line, 7);

    const declarationPosition = positionOf(source, "get_x", 1, 2);
    const selfDefinition = await client.request("textDocument/definition", {
      textDocument: { uri },
      position: declarationPosition,
    });
    const selfDefinitionLocation = Array.isArray(selfDefinition)
      ? selfDefinition[0]
      : selfDefinition;
    assert.equal(
      selfDefinitionLocation.range.start.line,
      7,
      "Go to Definition on a declaration should resolve to that declaration.",
    );

    const importDefinition = await client.request("textDocument/definition", {
      textDocument: { uri },
      position: positionOf(source, "core:basic", 1, 2),
    });
    assert.ok(
      importDefinition.some((location) => location.uri.endsWith("/basic.csl")),
      "Expected core:basic import to resolve to the compiler's source folder.",
    );

    const hover = await client.request("textDocument/hover", {
      textDocument: { uri },
      position: getXUse,
    });
    assert.match(hover.contents.value, /get_x :: proc\(class Base\) -> s64/);

    const declarationHover = await client.request("textDocument/hover", {
      textDocument: { uri },
      position: declarationPosition,
    });
    assert.match(
      declarationHover.contents.value,
      /get_x :: proc\(class Base\) -> s64/,
      "Hover on a declaration should use its compiler signature rather than an unresolved occurrence.",
    );

    const fieldUse = positionOf(source, "b.x", 1, 2);
    const references = await client.request("textDocument/references", {
      textDocument: { uri },
      position: fieldUse,
      context: { includeDeclaration: true },
    });
    assert.ok(references.length >= 3, `Expected field references, got ${references.length}`);

    const completion = await client.request("textDocument/completion", {
      textDocument: { uri },
      position: positionOf(source, "b.x", 1, 2),
      context: { triggerKind: 2, triggerCharacter: "." },
    });
    const completionItems = Array.isArray(completion) ? completion : completion.items;
    assert.ok(completionItems.some((item) => item.label === "x"));
    assert.ok(completionItems.some((item) => item.label === "get_x"));

    const incompleteMember = source.replace(
      "    d := new(Derived);\n",
      "    d := new(Derived);\n    d.get_\n",
    );
    client.notify("textDocument/didChange", {
      textDocument: { uri, version: 2 },
      contentChanges: [{ text: incompleteMember }],
    });
    const incompleteCompletion = await client.request("textDocument/completion", {
      textDocument: { uri },
      position: positionOf(incompleteMember, "d.get_", 1, "d.get_".length),
      context: { triggerKind: 1 },
    });
    const incompleteItems = Array.isArray(incompleteCompletion)
      ? incompleteCompletion
      : incompleteCompletion.items;
    assert.ok(
      incompleteItems.some((item) => item.label === "get_x"),
      "A newly typed member expression should use the visible receiver declaration.",
    );
    assert.ok(
      incompleteItems.some((item) => item.label === "get_y"),
      "A newly typed member expression should include the receiver's own members.",
    );

    const outOfScopeMember = `${source}\nd.get_\n`;
    client.notify("textDocument/didChange", {
      textDocument: { uri, version: 3 },
      contentChanges: [{ text: outOfScopeMember }],
    });
    const outOfScopeCompletion = await client.request("textDocument/completion", {
      textDocument: { uri },
      position: positionOf(outOfScopeMember, "d.get_", 3, "d.get_".length),
      context: { triggerKind: 1 },
    });
    const outOfScopeItems = Array.isArray(outOfScopeCompletion)
      ? outOfScopeCompletion
      : outOfScopeCompletion.items;
    assert.equal(
      outOfScopeItems.length,
      0,
      "An unknown or out-of-scope receiver should not leak generic methods.",
    );

    const localCompletion = await client.request("textDocument/completion", {
      textDocument: { uri },
      position: positionOf(source, "bx := b.get_x();", 1, "bx := b.get_x();".length),
      context: { triggerKind: 1 },
    });
    const localItems = Array.isArray(localCompletion) ? localCompletion : localCompletion.items;
    assert.ok(localItems.some((item) => item.label === "b"));
    assert.ok(
      !localItems.some((item) => item.label === "v"),
      "A parameter from another procedure leaked into lexical completion.",
    );

    const signature = await client.request("textDocument/signatureHelp", {
      textDocument: { uri },
      position: positionOf(source, "get_x()", 1, "get_x(".length),
      context: { triggerKind: 2, triggerCharacter: "(" },
    });
    assert.match(signature.signatures[0].label, /get_x :: proc/);

    const documentSymbols = await client.request("textDocument/documentSymbol", {
      textDocument: { uri },
    });
    assert.ok(documentSymbols.some((symbol) => symbol.name === "Base"));
    assert.ok(documentSymbols.some((symbol) => symbol.name === "Derived"));

    const workspaceSymbols = await client.request("workspace/symbol", { query: "Leaf" });
    assert.ok(workspaceSymbols.some((symbol) => symbol.name === "Leaf"));

    const workspaceMethods = await client.request("workspace/symbol", {
      query: "Base.get_x",
    });
    assert.ok(
      workspaceMethods.some(
        (symbol) => symbol.name === "get_x" && symbol.containerName === "Base",
      ),
      "Targeted workspace-symbol queries should discover class methods.",
    );

    const workspaceFields = await client.request("workspace/symbol", { query: "Base.x" });
    assert.equal(
      workspaceFields[0]?.name,
      "x",
      "An exact qualified member match should rank ahead of fuzzy method matches.",
    );
    assert.ok(
      workspaceFields.some((symbol) => symbol.name === "x" && symbol.containerName === "Base"),
      "Targeted workspace-symbol queries should discover class fields.",
    );

    const inheritedWorkspaceFields = await client.request("workspace/symbol", {
      query: "Leaf.x",
    });
    assert.ok(
      inheritedWorkspaceFields.some(
        (symbol) =>
          symbol.name === "x" &&
          symbol.containerName === "Leaf" &&
          (symbol.uri ?? symbol.location?.uri) === uri,
      ),
      "Qualified workspace-symbol queries should resolve inherited fields to their source.",
    );
    assert.ok(
      inheritedWorkspaceFields.every((symbol) => symbol.containerName === "Leaf"),
      "A qualified query must not match a different container by suffix.",
    );

    const broadWorkspaceFields = await client.request("workspace/symbol", { query: "x" });
    assert.ok(
      !broadWorkspaceFields.some(
        (symbol) => symbol.name === "x" && symbol.containerName === "Leaf",
      ),
      "Unqualified workspace-symbol queries should not include synthetic inherited projections.",
    );

    const emptyWorkspaceSymbols = await client.request("workspace/symbol", { query: "" });
    assert.ok(emptyWorkspaceSymbols.some((symbol) => symbol.name === "Base"));
    assert.ok(
      !emptyWorkspaceSymbols.some(
        (symbol) => symbol.name === "x" && symbol.containerName === "Base",
      ),
      "Empty workspace-symbol queries should remain limited to top-level declarations.",
    );

    const semanticTokens = await client.request("textDocument/semanticTokens/full", {
      textDocument: { uri },
    });
    assert.ok(semanticTokens.data.length > 100);
    let semanticLine = 0;
    let semanticCharacter = 0;
    let previousLine = -1;
    let previousEnd = 0;
    for (let index = 0; index < semanticTokens.data.length; index += 5) {
      semanticLine += semanticTokens.data[index];
      semanticCharacter =
        semanticTokens.data[index] === 0
          ? semanticCharacter + semanticTokens.data[index + 1]
          : semanticTokens.data[index + 1];
      if (semanticLine === previousLine) {
        assert.ok(
          semanticCharacter >= previousEnd,
          `Semantic tokens overlap on line ${semanticLine + 1}.`,
        );
      }
      previousLine = semanticLine;
      previousEnd = semanticCharacter + semanticTokens.data[index + 2];
    }

    const prepareRename = await client.request("textDocument/prepareRename", {
      textDocument: { uri },
      position: fieldUse,
    });
    assert.equal(prepareRename.placeholder, "x");

    const rename = await client.request("textDocument/rename", {
      textDocument: { uri },
      position: fieldUse,
      newName: "renamed_x",
    });
    assert.ok(rename.changes[uri].length >= 3);

    const invalidRename = await client.request("textDocument/rename", {
      textDocument: { uri },
      position: fieldUse,
      newName: "not a CSL identifier",
    });
    assert.equal(invalidRename, null);

    const invalid = source.replace("return x;", "return definitely_missing_symbol;");
    const diagnosticWait = client.waitFor(
      "textDocument/publishDiagnostics",
      (params) =>
        params.uri === uri &&
        params.diagnostics.some((diagnostic) =>
          diagnostic.message.includes("definitely_missing_symbol"),
        ),
    );
    client.notify("textDocument/didChange", {
      textDocument: { uri, version: 4 },
      contentChanges: [{ text: invalid }],
    });
    const diagnostics = await diagnosticWait;
    assert.ok(diagnostics.diagnostics.some((item) => item.source === "csl-compiler"));

    const staleDefinition = await client.request("textDocument/definition", {
      textDocument: { uri },
      position: positionOf(invalid, "get_x", 2, 2),
    });
    const staleLocation = Array.isArray(staleDefinition) ? staleDefinition[0] : staleDefinition;
    assert.equal(staleLocation.range.start.line, 7);

    const unsavedSymbol = "\nunsaved_only :: proc() -> int {\n    return 123;\n}\n";
    const validUnsaved = source + unsavedSymbol;
    const generationWait = client.waitFor(
      "window/logMessage",
      (params) =>
        typeof params.message === "string" &&
        params.message.includes("[analyzer] generation") &&
        params.message.includes("0 diagnostics"),
    );
    client.notify("textDocument/didChange", {
      textDocument: { uri, version: 5 },
      contentChanges: [{ text: validUnsaved }],
    });
    await generationWait;

    const unsavedWorkspaceSymbols = await client.request("workspace/symbol", {
      query: "unsaved_only",
    });
    assert.equal(unsavedWorkspaceSymbols.length, 1);
    assert.equal(unsavedWorkspaceSymbols[0].uri ?? unsavedWorkspaceSymbols[0].location?.uri, uri);

    console.log("Compiler-backed LSP integration test passed.");
  } finally {
    await client.close();
  }
}

module.exports = { LspClient, positionOf };

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
