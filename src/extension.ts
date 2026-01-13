import * as path from "path";
import * as vscode from "vscode";
import {
  LanguageClient,
  LanguageClientOptions,
  ServerOptions,
  TransportKind,
  Trace,
} from "vscode-languageclient/node";
import { LockfileWatcher, LockfileInfo } from "./lockfileWatcher";
import { TimelineViewProvider } from "./timelineViewProvider";
import { DebugServerClient } from "./debugServerClient";

// Language Server client
let client: LanguageClient | undefined;

// Debug adapter state
let lockfileWatcher: LockfileWatcher | null = null;
let currentDebugSession: vscode.DebugSession | null = null;
let outputChannel: vscode.OutputChannel;
let timelineViewProvider: TimelineViewProvider | null = null;
let timelineClient: DebugServerClient | null = null;

function log(message: string) {
  const msg = `[AO Debugger] ${message}`;
  console.log(msg);
  outputChannel.appendLine(msg);
}

export async function activate(context: vscode.ExtensionContext) {
  // === Output channels ===
  outputChannel = vscode.window.createOutputChannel("AO Debugger");
  context.subscriptions.push(outputChannel);

  const lspOutputChannel = vscode.window.createOutputChannel("CSL Language Tools");
  const traceChannel = vscode.window.createOutputChannel("CSL LSP Trace");

  log("Extension is now active");

  // === Language Server Client Setup ===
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
  try {
    await client.setTrace(Trace.Verbose);
    lspOutputChannel.appendLine("[client] trace set to verbose");
  } catch (err: unknown) {
    lspOutputChannel.appendLine(`[client] setTrace failed: ${String(err)}`);
  }

  // === Debug Adapter Setup ===

  // Register the debug adapter descriptor factory
  const factory = new AODebugAdapterDescriptorFactory();
  context.subscriptions.push(
    vscode.debug.registerDebugAdapterDescriptorFactory("ao", factory)
  );

  // Register debug configuration provider
  const configProvider = new AODebugConfigurationProvider();
  context.subscriptions.push(
    vscode.debug.registerDebugConfigurationProvider("ao", configProvider)
  );

  // Start the lockfile watcher for auto-attach
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  lockfileWatcher = new LockfileWatcher(workspaceRoot);

  lockfileWatcher.on("serverFound", (info: LockfileInfo) => {
    handleServerFound(info);
  });

  lockfileWatcher.on("serverLost", () => {
    handleServerLost();
  });

  lockfileWatcher.start();

  // Register the manual auto-attach command
  const autoAttachCommand = vscode.commands.registerCommand("ao.autoAttach", async () => {
    await manualAutoAttach();
  });
  context.subscriptions.push(autoAttachCommand);

  // Register the Timeline view provider
  timelineViewProvider = new TimelineViewProvider(context.extensionUri);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      TimelineViewProvider.viewType,
      timelineViewProvider
    )
  );

  // Track debug session lifecycle
  context.subscriptions.push(
    vscode.debug.onDidStartDebugSession(async (session: vscode.DebugSession) => {
      if (session.type === "ao") {
        currentDebugSession = session;
        log("Debug session started");

        // Set context for timeline visibility
        vscode.commands.executeCommand("setContext", "ao.debugActive", true);

        // Get server URL from session configuration and create timeline client
        const serverUrl = session.configuration.serverUrl as string;
        if (serverUrl && timelineViewProvider) {
          timelineClient = new DebugServerClient(serverUrl);
          timelineViewProvider.setClient(timelineClient);
          log(`Timeline connected to ${serverUrl}`);

          // Reveal the timeline panel
          try {
            await vscode.commands.executeCommand("ao.timeline.focus");
          } catch (error) {
            log(`Failed to focus timeline panel: ${error}`);
          }
        }

        // Log current breakpoints when session starts
        const breakpoints = vscode.debug.breakpoints;
        log(`Current breakpoints at session start: ${breakpoints.length}`);
        for (const bp of breakpoints) {
          if (bp instanceof vscode.SourceBreakpoint) {
            log(`  - ${bp.location.uri.fsPath}:${bp.location.range.start.line + 1}`);
          }
        }
      }
    })
  );

  context.subscriptions.push(
    vscode.debug.onDidTerminateDebugSession((session: vscode.DebugSession) => {
      if (session === currentDebugSession) {
        currentDebugSession = null;
        log("Debug session terminated");

        // Clear context for timeline visibility
        vscode.commands.executeCommand("setContext", "ao.debugActive", false);

        // Disconnect timeline client
        if (timelineClient) {
          timelineClient.disconnect();
          timelineClient = null;
        }
        if (timelineViewProvider) {
          timelineViewProvider.setClient(null);
        }
      }
    })
  );

  // Track breakpoint changes
  context.subscriptions.push(
    vscode.debug.onDidChangeBreakpoints((event: vscode.BreakpointsChangeEvent) => {
      log("=== BREAKPOINTS CHANGED ===");

      for (const bp of event.added) {
        if (bp instanceof vscode.SourceBreakpoint) {
          log(`  ADDED: ${bp.location.uri.fsPath}:${bp.location.range.start.line + 1}`);
        } else {
          log(`  ADDED: (function breakpoint or other)`);
        }
      }

      for (const bp of event.removed) {
        if (bp instanceof vscode.SourceBreakpoint) {
          log(`  REMOVED: ${bp.location.uri.fsPath}:${bp.location.range.start.line + 1}`);
        } else {
          log(`  REMOVED: (function breakpoint or other)`);
        }
      }

      for (const bp of event.changed) {
        if (bp instanceof vscode.SourceBreakpoint) {
          log(`  CHANGED: ${bp.location.uri.fsPath}:${bp.location.range.start.line + 1}`);
        } else {
          log(`  CHANGED: (function breakpoint or other)`);
        }
      }

      // Log total count
      log(`Total breakpoints now: ${vscode.debug.breakpoints.length}`);
    })
  );

  // Clean up watcher on deactivate
  context.subscriptions.push({
    dispose: () => {
      if (lockfileWatcher) {
        lockfileWatcher.stop();
        lockfileWatcher = null;
      }
    },
  });
}

export async function deactivate(): Promise<void> {
  log("Extension deactivated");

  // Stop language client
  if (client) {
    await client.stop();
    client = undefined;
  }

  // Stop debug-related resources
  if (lockfileWatcher) {
    lockfileWatcher.stop();
    lockfileWatcher = null;
  }
  if (timelineViewProvider) {
    timelineViewProvider.dispose();
    timelineViewProvider = null;
  }
  if (timelineClient) {
    timelineClient.disconnect();
    timelineClient = null;
  }
}

/**
 * Handle when a debug server is found via lockfile
 */
async function handleServerFound(info: LockfileInfo): Promise<void> {
  // Don't auto-attach if already in a debug session
  if (currentDebugSession) {
    log("Server found but already in debug session");
    return;
  }

  log(`Auto-attaching to server on port ${info.port}`);

  // Show a notification
  vscode.window.showInformationMessage(`AO Debug server detected on port ${info.port}. Attaching...`);

  await startDebugSession(info.port);
}

/**
 * Handle when the debug server is lost
 */
function handleServerLost(): void {
  if (currentDebugSession) {
    log("Server lost, terminating debug session");
    vscode.window.showWarningMessage("AO Debug server disconnected");

    // Terminate the debug session
    vscode.debug.stopDebugging(currentDebugSession);
  }
}

/**
 * Manual auto-attach command handler
 */
async function manualAutoAttach(): Promise<void> {
  if (currentDebugSession) {
    vscode.window.showInformationMessage("Already attached to a debug session");
    return;
  }

  if (!lockfileWatcher) {
    vscode.window.showErrorMessage("Lockfile watcher not initialized");
    return;
  }

  // Force a check of the lockfile
  const info = lockfileWatcher.checkNow();

  if (info) {
    vscode.window.showInformationMessage(`Found AO Debug server on port ${info.port}. Attaching...`);
    await startDebugSession(info.port);
  } else {
    vscode.window.showWarningMessage("No AO Debug server found. Make sure the game is running with debugging enabled.");
  }
}

/**
 * Start a debug session with the given server port
 */
async function startDebugSession(port: number): Promise<void> {
  const config: vscode.DebugConfiguration = {
    type: "ao",
    request: "attach",
    name: "AO Debugger (Auto)",
    serverUrl: `http://localhost:${port}`,
  };

  try {
    const success = await vscode.debug.startDebugging(undefined, config);
    if (!success) {
      vscode.window.showErrorMessage("Failed to start debug session");
    }
  } catch (error) {
    vscode.window.showErrorMessage(`Failed to start debug session: ${error}`);
  }
}

/**
 * Factory that creates the debug adapter executable
 */
class AODebugAdapterDescriptorFactory implements vscode.DebugAdapterDescriptorFactory {
  createDebugAdapterDescriptor(
    session: vscode.DebugSession,
    executable: vscode.DebugAdapterExecutable | undefined
  ): vscode.ProviderResult<vscode.DebugAdapterDescriptor> {
    // Use the debug adapter defined in package.json
    // The adapter will be spawned as a separate process
    if (executable) {
      return executable;
    }

    // Fallback: create executable manually
    const adapterPath = path.join(__dirname, "debugAdapter.js");
    return new vscode.DebugAdapterExecutable("node", [adapterPath]);
  }
}

/**
 * Provider for debug configurations
 */
class AODebugConfigurationProvider implements vscode.DebugConfigurationProvider {
  resolveDebugConfiguration(
    folder: vscode.WorkspaceFolder | undefined,
    config: vscode.DebugConfiguration,
    token?: vscode.CancellationToken
  ): vscode.ProviderResult<vscode.DebugConfiguration> {
    // If no configuration is provided, create a default one
    if (!config.type && !config.request && !config.name) {
      config.type = "ao";
      config.name = "Launch AO Debugger";
      config.request = "launch";
      config.serverUrl = "http://localhost:3334";
      config.stopOnEntry = true;
    }

    // Validate required fields
    if (!config.serverUrl) {
      return vscode.window
        .showInformationMessage("Cannot start debugging: serverUrl is required")
        .then(() => undefined);
    }

    return config;
  }
}
