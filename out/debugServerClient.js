"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DebugServerClient = void 0;
/**
 * HTTP client for communicating with the external debug server
 */
class DebugServerClient {
    serverUrl;
    connected = false;
    constructor(serverUrl) {
        this.serverUrl = serverUrl.replace(/\/$/, ''); // Remove trailing slash
    }
    /**
     * Normalize local paths to a consistent format for the debug server.
     * - Converts Windows backslashes to forward slashes.
     */
    normalizeSourcePath(p) {
        return p.replace(/\\/g, '/');
    }
    /**
     * Connect to the debug server
     */
    async connect() {
        console.log(`[DebugServerClient] Connecting to ${this.serverUrl}`);
        await this.post('/connect', {});
        this.connected = true;
        console.log('[DebugServerClient] Connected successfully');
    }
    /**
     * Resume execution (Play)
     */
    async resume() {
        console.log('[DebugServerClient] Resume requested');
        await this.post('/resume', {});
    }
    /**
     * Pause execution
     */
    async pause() {
        console.log('[DebugServerClient] Pause requested');
        await this.post('/pause', {});
    }
    /**
     * Step line (step over)
     */
    async stepLine() {
        console.log('[DebugServerClient] Step Line requested');
        await this.post('/step_line', {});
    }
    /**
     * Step instruction (single CPU instruction)
     */
    async stepInstruction() {
        console.log('[DebugServerClient] Step Instruction requested');
        await this.post('/step_instruction', {});
    }
    /**
     * Step into (enter function)
     */
    async stepIn() {
        console.log('[DebugServerClient] Step In requested');
        await this.post('/step_in', {});
    }
    /**
     * Step out (exit function)
     */
    async stepOut() {
        console.log('[DebugServerClient] Step Out requested');
        await this.post('/step_out', {});
    }
    /**
     * Step one game frame
     */
    async stepGameFrame() {
        console.log('[DebugServerClient] Step Game Frame requested');
        await this.post('/step_game_frame', {});
    }
    /**
     * Get the current stack trace
     */
    async getStackTrace() {
        console.log('[DebugServerClient] Getting stack trace');
        return await this.get('/stack_trace');
    }
    /**
     * Get scopes for a stack frame
     */
    async getScopes(frameId) {
        console.log(`[DebugServerClient] Getting scopes for frame ${frameId}`);
        return await this.get(`/scopes?frame=${frameId}`);
    }
    /**
     * Get variables in a scope
     */
    async getVariables(scopeId) {
        console.log(`[DebugServerClient] Getting variables for scope ${scopeId}`);
        return await this.get(`/variables?scope=${scopeId}`);
    }
    /**
     * Get current debug server info/state
     */
    async getInfo() {
        return await this.get('/info');
    }
    /**
     * Set breakpoints for a file
     */
    async setBreakpoints(file, breakpoints) {
        const sourcePath = this.normalizeSourcePath(file);
        console.log(`[DebugServerClient] Setting ${breakpoints.length} breakpoints in ${sourcePath}`);
        const request = { source: { path: sourcePath }, breakpoints };
        return await this.post('/breakpoints', request);
    }
    /**
     * Start timeline recording
     */
    async timelineStart() {
        console.log('[DebugServerClient] Timeline start requested');
        await this.post('/timeline/start', {});
    }
    /**
     * Stop timeline recording
     */
    async timelineStop() {
        console.log('[DebugServerClient] Timeline stop requested');
        await this.post('/timeline/stop', {});
    }
    /**
     * Rewind timeline to a specific frame
     */
    async timelineRewind(frame) {
        console.log(`[DebugServerClient] Timeline rewind to frame ${frame}`);
        await this.post('/timeline/rewind', { frame });
    }
    /**
     * Step back one frame in the timeline
     */
    async timelineStepBack() {
        console.log('[DebugServerClient] Timeline step back requested');
        await this.post('/timeline/step_back', {});
    }
    /**
     * Step forward one frame in the timeline
     */
    async timelineStepForward() {
        console.log('[DebugServerClient] Timeline step forward requested');
        await this.post('/timeline/step_forward', {});
    }
    /**
     * Fork and resume from current timeline position
     */
    async timelineResume() {
        console.log('[DebugServerClient] Timeline resume requested');
        await this.post('/timeline/resume', {});
    }
    /**
     * Get current timeline info/state
     */
    async getTimelineInfo() {
        return await this.get('/timeline/info');
    }
    /**
     * Disconnect from the debug server
     * Note: Server detects disconnection via lockfile staleness
     */
    disconnect() {
        console.log('[DebugServerClient] Disconnecting');
        this.connected = false;
        console.log('[DebugServerClient] Disconnected');
    }
    /**
     * Check if connected to the server
     */
    isConnected() {
        return this.connected;
    }
    /**
     * Make a GET request to the debug server
     */
    async get(endpoint) {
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
        }
        catch (error) {
            console.error(`[DebugServerClient] GET ${url} failed:`, error);
            throw error;
        }
    }
    /**
     * Make a POST request to the debug server
     */
    async post(endpoint, body) {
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
                }
                catch {
                    return { raw: text };
                }
            }
            return { success: true };
        }
        catch (error) {
            console.error(`[DebugServerClient] POST ${url} failed:`, error);
            throw error;
        }
    }
}
exports.DebugServerClient = DebugServerClient;
//# sourceMappingURL=debugServerClient.js.map