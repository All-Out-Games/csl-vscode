import * as path from 'path';
import {
    LoggingDebugSession,
    InitializedEvent,
    StoppedEvent,
    Thread,
    StackFrame,
    Source,
    Scope,
    TerminatedEvent,
    OutputEvent,
} from '@vscode/debugadapter';
import { DebugProtocol } from '@vscode/debugprotocol';
import { DebugServerClient, DebugState, StopReason } from './debugServerClient';

/**
 * Launch request arguments
 */
interface LaunchRequestArguments extends DebugProtocol.LaunchRequestArguments {
    serverUrl: string;
    stopOnEntry?: boolean;
}

/**
 * Attach request arguments
 */
interface AttachRequestArguments extends DebugProtocol.AttachRequestArguments {
    serverUrl: string;
}

/**
 * AO Debug Adapter implementing the Debug Adapter Protocol
 */
class AODebugSession extends LoggingDebugSession {
    private static THREAD_ID = 1;
    private static POLL_INTERVAL_MS = 100;
    
    private client: DebugServerClient | null = null;
    private pollTimer: NodeJS.Timeout | null = null;
    private lastKnownState: DebugState | null = null;
    private isPolling = false;
    
    // Store pending breakpoints received before connection
    private pendingBreakpoints: Map<string, Array<{line: number, condition?: string, hitCondition?: string}>> = new Map();

    public constructor() {
        super('ao-debug.log');

        // Set debugger capabilities
        this.setDebuggerLinesStartAt1(true);
        this.setDebuggerColumnsStartAt1(true);
    }

    /**
     * Log every incoming DAP request command (helps diagnose missing breakpoint requests)
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    protected dispatchRequest(request: any): void {
        try {
            const cmd = request?.command ?? '<unknown>';
            this.log(`<<< DAP request: ${cmd}`);
        } catch {
            // ignore logging errors
        }

        // @vscode/debugadapter handles dispatching to *Request methods
        super.dispatchRequest(request);
    }

    /**
     * Start polling the debug server for state changes
     */
    private startPolling(): void {
        if (this.pollTimer) {
            return; // Already polling
        }

        this.log('Starting state polling');
        this.pollTimer = setInterval(() => this.pollServerState(), AODebugSession.POLL_INTERVAL_MS);
    }

    /**
     * Stop polling the debug server
     */
    private stopPolling(): void {
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
            this.log('Stopped state polling');
        }
    }

    /**
     * Send any pending breakpoints that were received before connection
     */
    private async sendPendingBreakpoints(): Promise<void> {
        this.log(`sendPendingBreakpoints called - client: ${!!this.client}, pending count: ${this.pendingBreakpoints.size}`);
        
        if (!this.client) {
            this.log('No client connected, skipping pending breakpoints');
            return;
        }
        
        if (this.pendingBreakpoints.size === 0) {
            this.log('No pending breakpoints to send');
            return;
        }

        this.log(`Sending ${this.pendingBreakpoints.size} pending breakpoint file(s) to server`);

        for (const [filePath, breakpoints] of this.pendingBreakpoints) {
            try {
                this.log(`>>> Sending ${breakpoints.length} pending breakpoints for ${filePath}`);
                for (const bp of breakpoints) {
                    this.log(`  - Line ${bp.line}${bp.condition ? ` (condition: ${bp.condition})` : ''}`);
                }
                const result = await this.client.setBreakpoints(filePath, breakpoints);
                this.log(`Server response: ${JSON.stringify(result)}`);
            } catch (error) {
                this.log(`Failed to send pending breakpoints for ${filePath}: ${error}`);
            }
        }

        this.pendingBreakpoints.clear();
        this.log('Pending breakpoints cleared');
    }

    /**
     * Poll the server for current state
     */
    private async pollServerState(): Promise<void> {
        if (!this.client || this.isPolling) {
            return;
        }

        this.isPolling = true;

        try {
            const info = await this.client.getInfo();
            const newState = info.state;

            // Check for state transition
            if (this.lastKnownState !== newState) {
                this.log(`State changed: ${this.lastKnownState} -> ${newState}`);
                
                const wasRunning = this.lastKnownState === 'running';
                const isNowPaused = newState !== 'running';

                // If we transitioned from running to paused, notify VS Code
                if (wasRunning && isNowPaused) {
                    // Use stopReason from server if provided, otherwise map from state
                    const reason = info.stopReason || this.mapStateToStopReason(newState);
                    this.log(`Sending StoppedEvent (reason: ${reason})`);
                    this.sendEvent(new StoppedEvent(reason, AODebugSession.THREAD_ID));
                }

                this.lastKnownState = newState;
            }
        } catch (error) {
            // Silently ignore polling errors to avoid spam
        } finally {
            this.isPolling = false;
        }
    }

    /**
     * Map server state to DAP stop reason
     */
    private mapStateToStopReason(state: DebugState): StopReason {
        switch (state) {
            case 'paused':
                return 'pause';
            case 'step_line':
            case 'step_instruction':
            case 'step_in':
            case 'step_out':
                return 'step';
            default:
                return 'pause';
        }
    }

    /**
     * Initialize request - first request from VS Code
     */
    protected initializeRequest(
        response: DebugProtocol.InitializeResponse,
        args: DebugProtocol.InitializeRequestArguments
    ): void {
        // Build and return the capabilities of this debug adapter
        response.body = response.body || {};

        // Supported capabilities
        response.body.supportsConfigurationDoneRequest = true;
        response.body.supportsSingleThreadExecutionRequests = true;
        response.body.supportsStepBack = false;
        response.body.supportsRestartRequest = true;
        response.body.supportsTerminateRequest = true;
        response.body.supportsSteppingGranularity = true;
        response.body.supportsBreakpointLocationsRequest = true;
        response.body.supportsConditionalBreakpoints = true;
        response.body.supportsHitConditionalBreakpoints = true;

        this.sendResponse(response);
        
        // Send initialized event - this triggers VS Code to send breakpoints
        this.sendEvent(new InitializedEvent());
        this.log('Initialized - waiting for breakpoints and configuration');
    }

    /**
     * Configuration done - client has finished configuring
     */
    protected configurationDoneRequest(
        response: DebugProtocol.ConfigurationDoneResponse,
        args: DebugProtocol.ConfigurationDoneArguments
    ): void {
        this.log('Configuration done - all breakpoints received');
        super.configurationDoneRequest(response, args);
    }

    /**
     * Set breakpoints request - set breakpoints for a file
     */
    protected async setBreakPointsRequest(
        response: DebugProtocol.SetBreakpointsResponse,
        args: DebugProtocol.SetBreakpointsArguments
    ): Promise<void> {
        const filePath = args.source.path || '';
        // VS Code can send either `breakpoints` (preferred) or legacy `lines`.
        // Normalize to a single internal shape for the rest of our logic.
        const clientBreakpoints: Array<{ line: number; condition?: string; hitCondition?: string }> =
            (args.breakpoints?.map(bp => ({
                line: bp.line,
                condition: bp.condition,
                hitCondition: bp.hitCondition,
            })) ??
                args.lines?.map(line => ({ line })) ??
                []);

        this.log(`>>> SetBreakpoints for ${filePath}: ${clientBreakpoints.length} breakpoint(s)`);
        
        for (const bp of clientBreakpoints) {
            this.log(`  - Line ${bp.line}${bp.condition ? ` (condition: ${bp.condition})` : ''}`);
        }

        try {
            if (!this.client) {
                // Not connected yet - store breakpoints for later and return as pending
                this.log('Not connected to server yet, storing breakpoints for later');
                const bpsToStore = clientBreakpoints.map(bp => ({
                    line: bp.line,
                    condition: bp.condition,
                    hitCondition: bp.hitCondition
                }));
                this.pendingBreakpoints.set(filePath, bpsToStore);
                this.log(`Stored ${bpsToStore.length} breakpoints for ${filePath}, total pending files: ${this.pendingBreakpoints.size}`);
                response.body = {
                    breakpoints: clientBreakpoints.map((bp, index) => ({
                        id: index,
                        verified: false,
                        line: bp.line,
                        message: 'Debug server not connected yet'
                    }))
                };
                this.sendResponse(response);
                return;
            }

            // Send breakpoints to the server
            this.log(`>>> Client connected, sending breakpoints directly to server`);
            const serverResponse = await this.client.setBreakpoints(
                filePath,
                clientBreakpoints.map(bp => ({
                    line: bp.line,
                    condition: bp.condition,
                    hitCondition: bp.hitCondition
                }))
            );

            this.log(`Server response: ${JSON.stringify(serverResponse)}`);

            // Map server response to DAP format
            response.body = {
                breakpoints: serverResponse.breakpoints.map(bp => ({
                    id: bp.id,
                    verified: bp.verified,
                    line: bp.line,
                    message: bp.message,
                    source: args.source
                }))
            };

            this.sendResponse(response);
        } catch (error) {
            this.log(`Failed to set breakpoints: ${error}`);
            // Return unverified breakpoints on error
            response.body = {
                breakpoints: clientBreakpoints.map((bp, index) => ({
                    id: index,
                    verified: false,
                    line: bp.line,
                    message: `Failed to set breakpoint: ${error}`
                }))
            };
            this.sendResponse(response);
        }
    }

    /**
     * Launch request - start debugging
     */
    protected async launchRequest(
        response: DebugProtocol.LaunchResponse,
        args: LaunchRequestArguments
    ): Promise<void> {
        this.log(`=== LAUNCH REQUEST ===`);
        this.log(`Launching debug session with server: ${args.serverUrl}`);
        this.log(`Pending breakpoints at launch: ${this.pendingBreakpoints.size} file(s)`);

        try {
            this.client = new DebugServerClient(args.serverUrl);
            await this.client.connect();

            this.log('Connected to debug server');

            // Send any breakpoints that were set before connection
            this.log('About to call sendPendingBreakpoints...');
            await this.sendPendingBreakpoints();
            this.log('sendPendingBreakpoints completed');

            // Get initial state
            const info = await this.client.getInfo();
            this.lastKnownState = info.state;
            this.log(`Initial state: ${info.state}`);

            // Start polling for state changes
            this.startPolling();

            // If already paused or stopOnEntry, send stopped event
            if (info.state !== 'running' || args.stopOnEntry) {
                this.sendEvent(new StoppedEvent('entry', AODebugSession.THREAD_ID));
            }

            this.sendResponse(response);
        } catch (error) {
            this.sendErrorResponse(response, 1, `Failed to connect to debug server: ${error}`);
        }
    }

    /**
     * Attach request - attach to running process
     */
    protected async attachRequest(
        response: DebugProtocol.AttachResponse,
        args: AttachRequestArguments
    ): Promise<void> {
        this.log(`Attaching to debug server: ${args.serverUrl}`);

        try {
            this.client = new DebugServerClient(args.serverUrl);
            await this.client.connect();

            this.log('Attached to debug server');

            // Send any breakpoints that were set before connection
            await this.sendPendingBreakpoints();

            // Get initial state
            const info = await this.client.getInfo();
            this.lastKnownState = info.state;
            this.log(`Initial state: ${info.state}`);

            // Start polling for state changes
            this.startPolling();

            // If already paused, send stopped event
            if (info.state !== 'running') {
                this.sendEvent(new StoppedEvent('attach', AODebugSession.THREAD_ID));
            }

            this.sendResponse(response);
        } catch (error) {
            this.sendErrorResponse(response, 1, `Failed to attach to debug server: ${error}`);
        }
    }

    /**
     * Continue request - resume execution (Play)
     */
    protected async continueRequest(
        response: DebugProtocol.ContinueResponse,
        args: DebugProtocol.ContinueArguments
    ): Promise<void> {
        this.log('Resume requested');

        if (this.client) {
            await this.client.resume();
            // Update our tracked state immediately
            this.lastKnownState = 'running';
        }

        response.body = { allThreadsContinued: true };
        this.sendResponse(response);
        // Note: No StoppedEvent here - polling will detect when server pauses
    }

    /**
     * Pause request - pause execution
     */
    protected async pauseRequest(
        response: DebugProtocol.PauseResponse,
        args: DebugProtocol.PauseArguments
    ): Promise<void> {
        this.log('Pause requested');

        if (this.client) {
            await this.client.pause();
        }

        this.sendResponse(response);
        // Note: No StoppedEvent here - polling will detect when server pauses
    }

    /**
     * Next request - step over (step line)
     */
    protected async nextRequest(
        response: DebugProtocol.NextResponse,
        args: DebugProtocol.NextArguments
    ): Promise<void> {
        this.log('Step Line requested');

        if (this.client) {
            // Update state to running so polling detects the transition back to paused
            this.lastKnownState = 'running';
            
            // Check granularity - instruction level vs line level
            if (args.granularity === 'instruction') {
                await this.client.stepInstruction();
            } else {
                await this.client.stepLine();
            }
        }

        this.sendResponse(response);
        // Note: No StoppedEvent here - polling will detect when step completes
    }

    /**
     * StepIn request - step into
     */
    protected async stepInRequest(
        response: DebugProtocol.StepInResponse,
        args: DebugProtocol.StepInArguments
    ): Promise<void> {
        this.log('Step In requested');

        if (this.client) {
            // Update state to running so polling detects the transition back to paused
            this.lastKnownState = 'running';
            await this.client.stepIn();
        }

        this.sendResponse(response);
        // Note: No StoppedEvent here - polling will detect when step completes
    }

    /**
     * StepOut request - step out
     */
    protected async stepOutRequest(
        response: DebugProtocol.StepOutResponse,
        args: DebugProtocol.StepOutArguments
    ): Promise<void> {
        this.log('Step Out requested');

        if (this.client) {
            // Update state to running so polling detects the transition back to paused
            this.lastKnownState = 'running';
            await this.client.stepOut();
        }

        this.sendResponse(response);
        // Note: No StoppedEvent here - polling will detect when step completes
    }

    /**
     * Threads request - return list of threads
     */
    protected threadsRequest(response: DebugProtocol.ThreadsResponse): void {
        // Return a single dummy thread for now
        response.body = {
            threads: [new Thread(AODebugSession.THREAD_ID, 'Main Thread')],
        };
        this.sendResponse(response);
    }

    /**
     * StackTrace request - return call stack
     */
    protected async stackTraceRequest(
        response: DebugProtocol.StackTraceResponse,
        args: DebugProtocol.StackTraceArguments
    ): Promise<void> {
        this.log(`StackTrace requested for thread ${args.threadId}`);
        
        try {
            if (!this.client) {
                throw new Error('Not connected to debug server');
            }

            const data = await this.client.getStackTrace();
            
            const frames: StackFrame[] = data.frames.map((f, index) => {
                this.log(`Frame ${index}: ${f.name} at ${f.file}:${f.line}`);
                const source = new Source(path.basename(f.file), f.file);
                const frame = new StackFrame(f.id, f.name, source, f.line, f.column);
                return frame;
            });

            response.body = {
                stackFrames: frames,
                totalFrames: frames.length,
            };
            this.sendResponse(response);
        } catch (error) {
            this.log(`Failed to get stack trace: ${error}`);
            // Return empty stack on error
            response.body = {
                stackFrames: [],
                totalFrames: 0,
            };
            this.sendResponse(response);
        }
    }

    /**
     * Scopes request - return variable scopes
     */
    protected async scopesRequest(
        response: DebugProtocol.ScopesResponse,
        args: DebugProtocol.ScopesArguments
    ): Promise<void> {
        this.log(`Scopes requested for frame ${args.frameId}`);
        
        try {
            if (!this.client) {
                throw new Error('Not connected to debug server');
            }

            const data = await this.client.getScopes(args.frameId);

            response.body = {
                scopes: data.scopes.map(s => 
                    new Scope(s.name, s.variablesReference, s.expensive)
                ),
            };
            this.sendResponse(response);
        } catch (error) {
            this.log(`Failed to get scopes: ${error}`);
            // Return empty scopes on error
            response.body = {
                scopes: [],
            };
            this.sendResponse(response);
        }
    }

    /**
     * Variables request - return variables in a scope
     */
    protected async variablesRequest(
        response: DebugProtocol.VariablesResponse,
        args: DebugProtocol.VariablesArguments
    ): Promise<void> {
        this.log(`Variables requested for scope ${args.variablesReference}`);
        
        try {
            if (!this.client) {
                throw new Error('Not connected to debug server');
            }

            const data = await this.client.getVariables(args.variablesReference);
            
            response.body = {
                variables: data.variables.map(v => ({
                    name: v.name,
                    value: v.value,
                    type: v.type,
                    variablesReference: v.variablesReference,
                })),
            };
            this.sendResponse(response);
        } catch (error) {
            this.log(`Failed to get variables: ${error}`);
            // Return empty variables on error
            response.body = {
                variables: [],
            };
            this.sendResponse(response);
        }
    }

    /**
     * Disconnect request - end debug session
     */
    protected disconnectRequest(
        response: DebugProtocol.DisconnectResponse,
        args: DebugProtocol.DisconnectArguments
    ): void {
        this.log('Disconnect requested');

        this.stopPolling();

        if (this.client) {
            this.client.disconnect();
            this.client = null;
        }

        this.sendResponse(response);
    }

    /**
     * Terminate request - terminate debugging
     */
    protected terminateRequest(
        response: DebugProtocol.TerminateResponse,
        args: DebugProtocol.TerminateArguments
    ): void {
        this.log('Terminate requested');

        this.stopPolling();

        if (this.client) {
            this.client.disconnect();
            this.client = null;
        }

        this.sendEvent(new TerminatedEvent());
        this.sendResponse(response);
    }

    /**
     * Log a message to the debug console
     */
    private log(message: string): void {
        this.sendEvent(new OutputEvent(`[AO Debugger] ${message}\n`, 'console'));
    }
}

// Start the debug adapter
AODebugSession.run(AODebugSession);
