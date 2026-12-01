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
  const lspOutputChannel = vscode.window.createOutputChannel(
    "CSL Language Tools",
    { log: true },
  );
  const traceChannel = vscode.window.createOutputChannel("CSL LSP Trace", { log: true });
  const cslStatus = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Left,
    50,
  );
  cslStatus.name = "CSL Language Tools";
  cslStatus.text = "$(sync~spin) CSL";
  cslStatus.tooltip = "CSL language server is starting";
  cslStatus.command = "csl.showOutput";
  cslStatus.show();
  context.subscriptions.push(lspOutputChannel, traceChannel, cslStatus);

  // === Language Server Client Setup ===
  const serverModule = context.asAbsolutePath(
    path.join("dist", "server.js"),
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
    initializationOptions: {
      compilerPath: vscode.workspace
        .getConfiguration("csl.compiler")
        .get<string>("path"),
      analysisDebounceMs: vscode.workspace
        .getConfiguration("csl.analysis")
        .get<number>("debounceMs", 300),
    },
    synchronize: {
      fileEvents: vscode.workspace.createFileSystemWatcher("**/*.csl"),
    },
    // Core libraries are now auto-discovered from the AllOut compiler's res/csl folder
    outputChannel: lspOutputChannel,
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
  lspOutputChannel.appendLine("[client] activating CSL language client…");

  client.onDidChangeState((e: { oldState: number; newState: number }) => {
    lspOutputChannel.appendLine(`[client] state: ${e.oldState} -> ${e.newState}`);
    if (e.newState === 2 /* Running */) {
      lspOutputChannel.appendLine("[client] server is running");
      cslStatus.text = "$(check) CSL";
      cslStatus.tooltip = "CSL language server is running";
    }
  });

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((doc: vscode.TextDocument) => {
      if (doc.languageId === "csl") {
        lspOutputChannel.appendLine(`[client] opened CSL doc: ${doc.uri.toString()}`);
      }
    }),
  );

  await client.start();
  lspOutputChannel.appendLine("[client] start() completed");
  client.onNotification(
    "csl/analysisStatus",
    (status: { state: string; message: string; detail?: string }) => {
      const icons: Record<string, string> = {
        analyzing: "$(sync~spin)",
        ready: "$(check)",
        warning: "$(warning)",
        error: "$(error)",
      };
      cslStatus.text = `${icons[status.state] ?? "$(info)"} CSL`;
      cslStatus.tooltip = status.detail
        ? `${status.message}\n\n${status.detail}`
        : status.message;
      cslStatus.command =
        status.state === "error" ? "csl.selectCompiler" : "csl.showOutput";
    },
  );
  try {
    await client.setTrace(Trace.Off);
  } catch (err: unknown) {
    lspOutputChannel.appendLine(`[client] setTrace failed: ${String(err)}`);
  }

  const updateInitializationOptions = () => {
    clientOptions.initializationOptions = {
      compilerPath: vscode.workspace
        .getConfiguration("csl.compiler")
        .get<string>("path"),
      analysisDebounceMs: vscode.workspace
        .getConfiguration("csl.analysis")
        .get<number>("debounceMs", 300),
    };
  };

  context.subscriptions.push(
    vscode.commands.registerCommand("csl.showOutput", () => lspOutputChannel.show(true)),
    vscode.commands.registerCommand("csl.selectCompiler", async () => {
      const isMac = process.platform === "darwin";
      const selected = await vscode.window.showOpenDialog({
        canSelectFiles: true,
        canSelectFolders: isMac,
        canSelectMany: false,
        filters: isMac ? undefined : { "All Out Client": ["exe"] },
        openLabel: "Use CSL Compiler",
        title: isMac
          ? "Select AllOutEditor.app, AllOutClient.app, or the AllOutClient executable"
          : "Select analysis-enabled AllOutClient.exe",
      });
      const compiler = selected?.[0]?.fsPath;
      if (!compiler) return;
      await vscode.workspace
        .getConfiguration("csl.compiler")
        .update("path", compiler, vscode.ConfigurationTarget.Global);
      updateInitializationOptions();
      await client?.sendNotification("workspace/didChangeConfiguration", {
        settings: {
          csl: {
            compiler: { path: compiler },
            analysis: {
              debounceMs: vscode.workspace
                .getConfiguration("csl.analysis")
                .get<number>("debounceMs", 300),
            },
          },
        },
      });
      cslStatus.text = "$(sync~spin) CSL";
      cslStatus.tooltip = "Validating the selected CSL compiler";
      cslStatus.command = "csl.showOutput";
    }),
    vscode.commands.registerCommand("csl.restartLanguageServer", async () => {
      if (!client) return;
      cslStatus.text = "$(sync~spin) CSL";
      cslStatus.tooltip = "Restarting CSL language server";
      updateInitializationOptions();
      await client.stop();
      await client.start();
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration("csl.compiler.path") ||
        event.affectsConfiguration("csl.analysis.debounceMs")
      ) {
        updateInitializationOptions();
      }
    }),
  );
}

export async function deactivate(): Promise<void> {
  if (client) {
    await client.stop();
    client = undefined;
  }
}
