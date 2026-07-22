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
        await this.post('/connect', {});
        this.connected = true;
    }

    /**
     * Resume execution (Play)
     */
    async resume(): Promise<void> {
        await this.post('/resume', {});
    }

    /**
     * Pause execution
     */
    async pause(): Promise<void> {
        await this.post('/pause', {});
    }

    /**
     * Step line (step over)
     */
    async stepLine(): Promise<void> {
        await this.post('/step_line', {});
    }

    /**
     * Step instruction (single CPU instruction)
     */
    async stepInstruction(): Promise<void> {
        await this.post('/step_instruction', {});
    }

    /**
     * Step into (enter function)
     */
    async stepIn(): Promise<void> {
        await this.post('/step_in', {});
    }

    /**
     * Step out (exit function)
     */
    async stepOut(): Promise<void> {
        await this.post('/step_out', {});
    }

    /**
     * Step one game frame
     */
    async stepGameFrame(): Promise<void> {
        await this.post('/step_game_frame', {});
    }

    /**
     * Get the current stack trace
     */
    async getStackTrace(): Promise<StackTraceResponse> {
        return await this.get('/stack_trace') as StackTraceResponse;
    }

    /**
     * Get scopes for a stack frame
     */
    async getScopes(frameId: number): Promise<ScopesResponse> {
        return await this.get(`/scopes?frame=${frameId}`) as ScopesResponse;
    }

    /**
     * Get variables in a scope
     */
    async getVariables(scopeId: number): Promise<VariablesResponse> {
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
        const request: SetBreakpointsRequest = { source: { path: sourcePath }, breakpoints };
        return await this.post('/breakpoints', request as unknown as Record<string, unknown>) as SetBreakpointsResponse;
    }

    /**
     * Start timeline recording
     */
    async timelineStart(): Promise<void> {
        await this.post('/timeline/start', {});
    }

    /**
     * Stop timeline recording
     */
    async timelineStop(): Promise<void> {
        await this.post('/timeline/stop', {});
    }

    /**
     * Rewind timeline to a specific frame
     */
    async timelineRewind(frame: number): Promise<void> {
        await this.post('/timeline/rewind', { frame });
    }

    /**
     * Step back one frame in the timeline
     */
    async timelineStepBack(): Promise<void> {
        await this.post('/timeline/step_back', {});
    }

    /**
     * Step forward one frame in the timeline
     */
    async timelineStepForward(): Promise<void> {
        await this.post('/timeline/step_forward', {});
    }

    /**
     * Fork and resume from current timeline position
     */
    async timelineResume(): Promise<void> {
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
        this.connected = false;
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
