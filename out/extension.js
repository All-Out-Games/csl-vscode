"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.activate = activate;
exports.deactivate = deactivate;
const path = __importStar(require("path"));
const vscode = __importStar(require("vscode"));
const node_1 = require("vscode-languageclient/node");
const lockfileWatcher_1 = require("./lockfileWatcher");
const timelineViewProvider_1 = require("./timelineViewProvider");
const debugServerClient_1 = require("./debugServerClient");
// Language Server client
let client;
// Debug adapter state
let lockfileWatcher = null;
let currentDebugSession = null;
let outputChannel;
let timelineViewProvider = null;
let timelineClient = null;
function log(message) {
    const msg = `[AO Debugger] ${message}`;
    console.log(msg);
    outputChannel.appendLine(msg);
}
async function activate(context) {
    // === Output channels ===
    outputChannel = vscode.window.createOutputChannel("AO Debugger");
    context.subscriptions.push(outputChannel);
    const lspOutputChannel = vscode.window.createOutputChannel("CSL Language Tools");
    const traceChannel = vscode.window.createOutputChannel("CSL LSP Trace");
    log("Extension is now active");
    // === Language Server Client Setup ===
    const serverModule = context.asAbsolutePath(path.join("server", "out", "server.js"));
    const serverOptions = {
        run: { module: serverModule, transport: node_1.TransportKind.ipc },
        debug: {
            module: serverModule,
            transport: node_1.TransportKind.ipc,
            options: {
                execArgv: ["--nolazy", "--inspect=6009"],
            },
        },
    };
    const clientOptions = {
        documentSelector: [{ scheme: "file", language: "csl" }],
        synchronize: {
            fileEvents: vscode.workspace.createFileSystemWatcher("**/*.csl"),
        },
        // Core libraries are now auto-discovered from the AllOut compiler's res/csl folder
        outputChannel: lspOutputChannel,
        traceOutputChannel: traceChannel,
    };
    client = new node_1.LanguageClient("cslLanguageServer", "CSL Language Server", serverOptions, clientOptions);
    // LanguageClient is disposable; register it so VS Code stops it automatically.
    context.subscriptions.push(client);
    // Help diagnose issues: verbose LSP trace + lifecycle logging.
    lspOutputChannel.appendLine("[client] activating CSL language client…");
    client.onDidChangeState((e) => {
        lspOutputChannel.appendLine(`[client] state: ${e.oldState} -> ${e.newState}`);
        if (e.newState === 2 /* Running */) {
            lspOutputChannel.appendLine("[client] server is running");
        }
    });
    context.subscriptions.push(vscode.workspace.onDidOpenTextDocument((doc) => {
        if (doc.languageId === "csl") {
            lspOutputChannel.appendLine(`[client] opened CSL doc: ${doc.uri.toString()}`);
        }
    }));
    await client.start();
    lspOutputChannel.appendLine("[client] start() completed");
    try {
        await client.setTrace(node_1.Trace.Verbose);
        lspOutputChannel.appendLine("[client] trace set to verbose");
    }
    catch (err) {
        lspOutputChannel.appendLine(`[client] setTrace failed: ${String(err)}`);
    }
    // === Debug Adapter Setup ===
    // Register the debug adapter descriptor factory
    const factory = new AODebugAdapterDescriptorFactory();
    context.subscriptions.push(vscode.debug.registerDebugAdapterDescriptorFactory("ao", factory));
    // Register debug configuration provider
    const configProvider = new AODebugConfigurationProvider();
    context.subscriptions.push(vscode.debug.registerDebugConfigurationProvider("ao", configProvider));
    // Start the lockfile watcher for auto-attach
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    lockfileWatcher = new lockfileWatcher_1.LockfileWatcher(workspaceRoot);
    lockfileWatcher.on("serverFound", (info) => {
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
    timelineViewProvider = new timelineViewProvider_1.TimelineViewProvider(context.extensionUri);
    context.subscriptions.push(vscode.window.registerWebviewViewProvider(timelineViewProvider_1.TimelineViewProvider.viewType, timelineViewProvider));
    // Track debug session lifecycle
    context.subscriptions.push(vscode.debug.onDidStartDebugSession(async (session) => {
        if (session.type === "ao") {
            currentDebugSession = session;
            log("Debug session started");
            // Set context for timeline visibility
            vscode.commands.executeCommand("setContext", "ao.debugActive", true);
            // Get server URL from session configuration and create timeline client
            const serverUrl = session.configuration.serverUrl;
            if (serverUrl && timelineViewProvider) {
                timelineClient = new debugServerClient_1.DebugServerClient(serverUrl);
                timelineViewProvider.setClient(timelineClient);
                log(`Timeline connected to ${serverUrl}`);
                // Reveal the timeline panel
                try {
                    await vscode.commands.executeCommand("ao.timeline.focus");
                }
                catch (error) {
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
    }));
    context.subscriptions.push(vscode.debug.onDidTerminateDebugSession((session) => {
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
    }));
    // Track breakpoint changes
    context.subscriptions.push(vscode.debug.onDidChangeBreakpoints((event) => {
        log("=== BREAKPOINTS CHANGED ===");
        for (const bp of event.added) {
            if (bp instanceof vscode.SourceBreakpoint) {
                log(`  ADDED: ${bp.location.uri.fsPath}:${bp.location.range.start.line + 1}`);
            }
            else {
                log(`  ADDED: (function breakpoint or other)`);
            }
        }
        for (const bp of event.removed) {
            if (bp instanceof vscode.SourceBreakpoint) {
                log(`  REMOVED: ${bp.location.uri.fsPath}:${bp.location.range.start.line + 1}`);
            }
            else {
                log(`  REMOVED: (function breakpoint or other)`);
            }
        }
        for (const bp of event.changed) {
            if (bp instanceof vscode.SourceBreakpoint) {
                log(`  CHANGED: ${bp.location.uri.fsPath}:${bp.location.range.start.line + 1}`);
            }
            else {
                log(`  CHANGED: (function breakpoint or other)`);
            }
        }
        // Log total count
        log(`Total breakpoints now: ${vscode.debug.breakpoints.length}`);
    }));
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
async function deactivate() {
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
async function handleServerFound(info) {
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
function handleServerLost() {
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
async function manualAutoAttach() {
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
    }
    else {
        vscode.window.showWarningMessage("No AO Debug server found. Make sure the game is running with debugging enabled.");
    }
}
/**
 * Start a debug session with the given server port
 */
async function startDebugSession(port) {
    const config = {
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
    }
    catch (error) {
        vscode.window.showErrorMessage(`Failed to start debug session: ${error}`);
    }
}
/**
 * Factory that creates the debug adapter executable
 */
class AODebugAdapterDescriptorFactory {
    createDebugAdapterDescriptor(session, executable) {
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
class AODebugConfigurationProvider {
    resolveDebugConfiguration(folder, config, token) {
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
//# sourceMappingURL=extension.js.map