/**
 * Response types from the debug server
 */
export interface StackFrame {
    id: number;
    name: string;
    file: string;
    line: number;
    column: number;
}

export interface StackTraceResponse {
    frames: StackFrame[];
}

export interface ScopeInfo {
    name: string;
    variablesReference: number;
    expensive: boolean;
}

export interface ScopesResponse {
    scopes: ScopeInfo[];
}

export interface VariableInfo {
    name: string;
    value: string;
    type: string;
    variablesReference: number;
}

export interface VariablesResponse {
    variables: VariableInfo[];
}

export type DebugState = 'running' | 'paused' | 'step_instruction' | 'step_line' | 'step_in' | 'step_out';

export type StopReason = 'pause' | 'step' | 'breakpoint' | 'entry';

export interface InfoResponse {
    state: DebugState;
    stopReason?: StopReason;
}

/**
 * Breakpoint request/response types
 */
export interface BreakpointRequest {
    line: number;
    condition?: string;
    hitCondition?: string;
}

export interface BreakpointInfo {
    id: number;
    line: number;
    verified: boolean;
    message?: string;
}

export interface SetBreakpointsRequest {
    source: { path: string };
    breakpoints: BreakpointRequest[];
}

export interface SetBreakpointsResponse {
    breakpoints: BreakpointInfo[];
}

/**
 * Timeline info response type
 */
export interface TimelineInfo {
    recording: boolean;
    oldest: number;
    newest: number;
    current: number;
    rewound: boolean;
}

/**
 * HTTP client for communicating with the external debug server
 */
export class DebugServerClient {
    private serverUrl: string;
    private connected = false;

    constructor(serverUrl: string) {
        this.serverUrl = serverUrl.replace(/\/$/, ''); // Remove trailing slash
    }

    /**
     * Normalize local paths to a consistent format for the debug server.
     * - Converts Windows backslashes to forward slashes.
     */
    private normalizeSourcePath(p: string): string {
        return p.replace(/\\/g, '/');
    }

    /**
     * Connect to the debug server
     */
    async connect(): Promise<void> {
        console.log(`[DebugServerClient] Connecting to ${this.serverUrl}`);
        await this.post('/connect', {});
        this.connected = true;
        console.log('[DebugServerClient] Connected successfully');
    }

    /**
     * Resume execution (Play)
     */
    async resume(): Promise<void> {
        console.log('[DebugServerClient] Resume requested');
        await this.post('/resume', {});
    }

    /**
     * Pause execution
     */
    async pause(): Promise<void> {
        console.log('[DebugServerClient] Pause requested');
        await this.post('/pause', {});
    }

    /**
     * Step line (step over)
     */
    async stepLine(): Promise<void> {
        console.log('[DebugServerClient] Step Line requested');
        await this.post('/step_line', {});
    }

    /**
     * Step instruction (single CPU instruction)
     */
    async stepInstruction(): Promise<void> {
        console.log('[DebugServerClient] Step Instruction requested');
        await this.post('/step_instruction', {});
    }

    /**
     * Step into (enter function)
     */
    async stepIn(): Promise<void> {
        console.log('[DebugServerClient] Step In requested');
        await this.post('/step_in', {});
    }

    /**
     * Step out (exit function)
     */
    async stepOut(): Promise<void> {
        console.log('[DebugServerClient] Step Out requested');
        await this.post('/step_out', {});
    }

    /**
     * Step one game frame
     */
    async stepGameFrame(): Promise<void> {
        console.log('[DebugServerClient] Step Game Frame requested');
        await this.post('/step_game_frame', {});
    }

    /**
     * Get the current stack trace
     */
    async getStackTrace(): Promise<StackTraceResponse> {
        console.log('[DebugServerClient] Getting stack trace');
        return await this.get('/stack_trace') as StackTraceResponse;
    }

    /**
     * Get scopes for a stack frame
     */
    async getScopes(frameId: number): Promise<ScopesResponse> {
        console.log(`[DebugServerClient] Getting scopes for frame ${frameId}`);
        return await this.get(`/scopes?frame=${frameId}`) as ScopesResponse;
    }

    /**
     * Get variables in a scope
     */
    async getVariables(scopeId: number): Promise<VariablesResponse> {
        console.log(`[DebugServerClient] Getting variables for scope ${scopeId}`);
        return await this.get(`/variables?scope=${scopeId}`) as VariablesResponse;
    }

    /**
     * Get current debug server info/state
     */
    async getInfo(): Promise<InfoResponse> {
        return await this.get('/info') as InfoResponse;
    }

    /**
     * Set breakpoints for a file
     */
    async setBreakpoints(file: string, breakpoints: BreakpointRequest[]): Promise<SetBreakpointsResponse> {
        const sourcePath = this.normalizeSourcePath(file);
        console.log(`[DebugServerClient] Setting ${breakpoints.length} breakpoints in ${sourcePath}`);
        const request: SetBreakpointsRequest = { source: { path: sourcePath }, breakpoints };
        return await this.post('/breakpoints', request as unknown as Record<string, unknown>) as SetBreakpointsResponse;
    }

    /**
     * Start timeline recording
     */
    async timelineStart(): Promise<void> {
        console.log('[DebugServerClient] Timeline start requested');
        await this.post('/timeline/start', {});
    }

    /**
     * Stop timeline recording
     */
    async timelineStop(): Promise<void> {
        console.log('[DebugServerClient] Timeline stop requested');
        await this.post('/timeline/stop', {});
    }

    /**
     * Rewind timeline to a specific frame
     */
    async timelineRewind(frame: number): Promise<void> {
        console.log(`[DebugServerClient] Timeline rewind to frame ${frame}`);
        await this.post('/timeline/rewind', { frame });
    }

    /**
     * Step back one frame in the timeline
     */
    async timelineStepBack(): Promise<void> {
        console.log('[DebugServerClient] Timeline step back requested');
        await this.post('/timeline/step_back', {});
    }

    /**
     * Step forward one frame in the timeline
     */
    async timelineStepForward(): Promise<void> {
        console.log('[DebugServerClient] Timeline step forward requested');
        await this.post('/timeline/step_forward', {});
    }

    /**
     * Fork and resume from current timeline position
     */
    async timelineResume(): Promise<void> {
        console.log('[DebugServerClient] Timeline resume requested');
        await this.post('/timeline/resume', {});
    }

    /**
     * Get current timeline info/state
     */
    async getTimelineInfo(): Promise<TimelineInfo> {
        return await this.get('/timeline/info') as TimelineInfo;
    }

    /**
     * Disconnect from the debug server
     * Note: Server detects disconnection via lockfile staleness
     */
    disconnect(): void {
        console.log('[DebugServerClient] Disconnecting');
        this.connected = false;
        console.log('[DebugServerClient] Disconnected');
    }

    /**
     * Check if connected to the server
     */
    isConnected(): boolean {
        return this.connected;
    }

    /**
     * Make a GET request to the debug server
     */
    private async get(endpoint: string): Promise<unknown> {
        const url = `${this.serverUrl}${endpoint}`;
        console.log(`[DebugServerClient] GET ${url}`);

        try {
            const response = await fetch(url, {
                method: 'GET',
                headers: {
                    'Accept': 'application/json',
                },
            });

            if (!response.ok) {
                throw new Error(`HTTP error: ${response.status} ${response.statusText}`);
            }

            return await response.json();
        } catch (error) {
            console.error(`[DebugServerClient] GET ${url} failed:`, error);
            throw error;
        }
    }

    /**
     * Make a POST request to the debug server
     */
    private async post(endpoint: string, body: Record<string, unknown>): Promise<unknown> {
        const url = `${this.serverUrl}${endpoint}`;
        console.log(`[DebugServerClient] POST ${url}`, body);

        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(body),
            });

            if (!response.ok) {
                throw new Error(`HTTP error: ${response.status} ${response.statusText}`);
            }

            // Try to parse JSON response, but handle empty responses
            const text = await response.text();
            if (text) {
                try {
                    return JSON.parse(text);
                } catch {
                    return { raw: text };
                }
            }
            return { success: true };
        } catch (error) {
            console.error(`[DebugServerClient] POST ${url} failed:`, error);
            throw error;
        }
    }
}
