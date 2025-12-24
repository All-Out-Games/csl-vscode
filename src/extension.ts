import * as path from "path";
import * as vscode from "vscode";
import {
  LanguageClient,
  LanguageClientOptions,
  ServerOptions,
  TransportKind,
  Trace,
} from "vscode-languageclient/node";

let client: LanguageClient | undefined;

export async function activate(context: vscode.ExtensionContext) {
  const outputChannel = vscode.window.createOutputChannel("CSL Language Tools");
  const traceChannel = vscode.window.createOutputChannel("CSL LSP Trace");

  const serverModule = context.asAbsolutePath(
    path.join("server", "out", "server.js"),
  );

  const serverOptions: ServerOptions = {
    run: { module: serverModule, transport: TransportKind.ipc },
    debug: {
      module: serverModule,
      transport: TransportKind.ipc,
      options: {
        execArgv: ["--nolazy", "--inspect=6009"],
      },
    },
  };

  const clientOptions: LanguageClientOptions = {
    documentSelector: [{ scheme: "file", language: "csl" }],
    synchronize: {
      fileEvents: vscode.workspace.createFileSystemWatcher("**/*.csl"),
    },
    // Core libraries are now auto-discovered from the AllOut compiler's res/csl folder
    outputChannel,
    traceOutputChannel: traceChannel,
  };

  client = new LanguageClient(
    "cslLanguageServer",
    "CSL Language Server",
    serverOptions,
    clientOptions,
  );

  // LanguageClient is disposable; register it so VS Code stops it automatically.
  context.subscriptions.push(client);

  // Help diagnose issues: verbose LSP trace + lifecycle logging.
  outputChannel.appendLine("[client] activating CSL language client…");

  client.onDidChangeState((e) => {
    outputChannel.appendLine(`[client] state: ${e.oldState} -> ${e.newState}`);
    if (e.newState === 2 /* Running */) {
      outputChannel.appendLine("[client] server is running");
    }
  });

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((doc) => {
      if (doc.languageId === "csl") {
        outputChannel.appendLine(`[client] opened CSL doc: ${doc.uri.toString()}`);
      }
    }),
  );

  await client.start();
  outputChannel.appendLine("[client] start() completed");
  try {
    await client.setTrace(Trace.Verbose);
    outputChannel.appendLine("[client] trace set to verbose");
  } catch (err: unknown) {
    outputChannel.appendLine(`[client] setTrace failed: ${String(err)}`);
  }
}

export async function deactivate(): Promise<void> {
  if (!client) return;
  await client.stop();
  client = undefined;
}


