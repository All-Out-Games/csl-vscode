import * as vscode from 'vscode';
import { DebugServerClient, TimelineInfo } from './debugServerClient';

/**
 * WebviewViewProvider for the AO Timeline panel
 */
export class TimelineViewProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'ao.timeline';

    private view?: vscode.WebviewView;
    private client: DebugServerClient | null = null;
    private pollTimer: NodeJS.Timeout | null = null;
    private rewindDebounceTimer: NodeJS.Timeout | null = null;
    private pendingRewindFrame: number | null = null;
    private lastInfo: TimelineInfo | null = null;

    private static readonly POLL_INTERVAL_MS = 200;
    private static readonly REWIND_DEBOUNCE_MS = 30;

    constructor(private readonly extensionUri: vscode.Uri) {}

    /**
     * Set the debug server client for timeline API calls
     */
    public setClient(client: DebugServerClient | null): void {
        this.client = client;
        if (client && this.view?.visible) {
            this.startPolling();
        } else {
            this.stopPolling();
        }
        this.updateWebview();
    }

    /**
     * Called when the view becomes visible
     */
    public resolveWebviewView(
        webviewView: vscode.WebviewView,
        context: vscode.WebviewViewResolveContext,
        token: vscode.CancellationToken
    ): void {
        this.view = webviewView;

        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this.extensionUri]
        };

        webviewView.webview.html = this.getHtmlForWebview(webviewView.webview);

        // Handle messages from the webview
        webviewView.webview.onDidReceiveMessage(async (message: { command: string; frame?: number }) => {
            await this.handleMessage(message);
        });

        // Start/stop polling based on visibility
        webviewView.onDidChangeVisibility(() => {
            if (webviewView.visible && this.client) {
                this.startPolling();
            } else {
                this.stopPolling();
            }
        });

        // Initial poll if client is connected
        if (this.client) {
            this.startPolling();
        }
    }

    /**
     * Handle messages from the webview
     */
    private async handleMessage(message: { command: string; frame?: number }): Promise<void> {
        if (!this.client) {
            return;
        }

        try {
            switch (message.command) {
                case 'start':
                    await this.client.timelineStart();
                    break;
                case 'stop':
                    await this.client.timelineStop();
                    break;
                case 'stepBack':
                    await this.client.timelineStepBack();
                    break;
                case 'stepForward':
                    await this.client.timelineStepForward();
                    break;
                case 'resume':
                    await this.client.timelineResume();
                    break;
                case 'scrub':
                    if (typeof message.frame === 'number') {
                        this.debouncedRewind(message.frame);
                    }
                    break;
            }
        } catch (error) {
            console.error('[TimelineViewProvider] Command failed:', error);
        }
    }

    /**
     * Debounce rewind calls when scrubbing
     */
    private debouncedRewind(frame: number): void {
        this.pendingRewindFrame = frame;

        if (this.rewindDebounceTimer) {
            clearTimeout(this.rewindDebounceTimer);
        }

        this.rewindDebounceTimer = setTimeout(async () => {
            if (this.pendingRewindFrame !== null && this.client) {
                try {
                    await this.client.timelineRewind(this.pendingRewindFrame);
                } catch (error) {
                    console.error('[TimelineViewProvider] Rewind failed:', error);
                }
                this.pendingRewindFrame = null;
            }
            this.rewindDebounceTimer = null;
        }, TimelineViewProvider.REWIND_DEBOUNCE_MS);
    }

    /**
     * Start polling for timeline info
     */
    private startPolling(): void {
        if (this.pollTimer) {
            return;
        }

        this.pollTimer = setInterval(async () => {
            await this.pollTimelineInfo();
        }, TimelineViewProvider.POLL_INTERVAL_MS);

        // Immediate first poll
        this.pollTimelineInfo();
    }

    /**
     * Stop polling for timeline info
     */
    private stopPolling(): void {
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
    }

    /**
     * Poll the timeline info endpoint
     */
    private async pollTimelineInfo(): Promise<void> {
        if (!this.client) {
            return;
        }

        try {
            const info = await this.client.getTimelineInfo();
            this.lastInfo = info;
            this.updateWebview();
        } catch (error) {
            // Silently ignore polling errors
        }
    }

    /**
     * Send updated info to the webview
     */
    private updateWebview(): void {
        if (!this.view) {
            return;
        }

        this.view.webview.postMessage({
            type: 'update',
            connected: !!this.client,
            info: this.lastInfo
        });
    }

    /**
     * Generate the HTML content for the webview
     */
    private getHtmlForWebview(webview: vscode.Webview): string {
        const nonce = getNonce();

        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
    <title>AO Timeline</title>
    <style>
        :root {
            --bg-primary: var(--vscode-panel-background, #1e1e1e);
            --bg-secondary: var(--vscode-editor-background, #252526);
            --text-primary: var(--vscode-foreground, #cccccc);
            --text-secondary: var(--vscode-descriptionForeground, #858585);
            --accent: var(--vscode-focusBorder, #007acc);
            --accent-hover: var(--vscode-button-hoverBackground, #1177bb);
            --button-bg: var(--vscode-button-secondaryBackground, #3a3d41);
            --button-hover: var(--vscode-button-secondaryHoverBackground, #45494e);
            --danger: #f14c4c;
            --success: #89d185;
            --warning: #cca700;
        }

        * {
            box-sizing: border-box;
            margin: 0;
            padding: 0;
        }

        body {
            font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif);
            font-size: var(--vscode-font-size, 13px);
            color: var(--text-primary);
            background: var(--bg-primary);
            padding: 8px 12px;
            min-height: 100vh;
        }

        .container {
            display: flex;
            flex-direction: column;
            gap: 12px;
        }

        .disconnected {
            display: flex;
            align-items: center;
            justify-content: center;
            height: 60px;
            color: var(--text-secondary);
            font-style: italic;
        }

        .timeline-section {
            display: flex;
            flex-direction: column;
            gap: 8px;
        }

        .scrubber-container {
            display: flex;
            align-items: center;
            gap: 10px;
            padding: 8px 12px;
            background: var(--bg-secondary);
            border-radius: 6px;
        }

        .frame-label {
            font-variant-numeric: tabular-nums;
            font-size: 12px;
            color: var(--text-secondary);
            min-width: 60px;
        }

        .frame-label.current {
            color: var(--accent);
            font-weight: 600;
            min-width: 70px;
            text-align: center;
        }

        input[type="range"] {
            flex: 1;
            height: 6px;
            -webkit-appearance: none;
            appearance: none;
            background: var(--button-bg);
            border-radius: 3px;
            cursor: pointer;
        }

        input[type="range"]::-webkit-slider-thumb {
            -webkit-appearance: none;
            appearance: none;
            width: 16px;
            height: 16px;
            border-radius: 50%;
            background: var(--accent);
            cursor: pointer;
            transition: transform 0.1s ease;
        }

        input[type="range"]::-webkit-slider-thumb:hover {
            transform: scale(1.2);
        }

        input[type="range"]:disabled {
            opacity: 0.5;
            cursor: not-allowed;
        }

        .hotbar {
            display: flex;
            gap: 6px;
            justify-content: center;
            flex-wrap: wrap;
        }

        .hotbar button {
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 6px;
            padding: 8px 14px;
            border: none;
            border-radius: 4px;
            background: var(--button-bg);
            color: var(--text-primary);
            font-size: 12px;
            font-weight: 500;
            cursor: pointer;
            transition: all 0.15s ease;
        }

        .hotbar button:hover:not(:disabled) {
            background: var(--button-hover);
            transform: translateY(-1px);
        }

        .hotbar button:active:not(:disabled) {
            transform: translateY(0);
        }

        .hotbar button:disabled {
            opacity: 0.4;
            cursor: not-allowed;
        }

        .hotbar button .icon {
            font-size: 14px;
        }

        .hotbar button.record {
            background: var(--danger);
            color: white;
        }

        .hotbar button.record:hover:not(:disabled) {
            background: #d93939;
        }

        .hotbar button.record.active {
            animation: pulse 1.5s infinite;
        }

        .hotbar button.stop {
            background: var(--warning);
            color: #1e1e1e;
        }

        .hotbar button.stop:hover:not(:disabled) {
            background: #b89600;
        }

        .hotbar button.resume {
            background: var(--success);
            color: #1e1e1e;
        }

        .hotbar button.resume:hover:not(:disabled) {
            background: #6fbf6a;
        }

        @keyframes pulse {
            0%, 100% { opacity: 1; }
            50% { opacity: 0.7; }
        }

        .status-bar {
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 6px 10px;
            background: var(--bg-secondary);
            border-radius: 4px;
            font-size: 11px;
            color: var(--text-secondary);
        }

        .status-indicator {
            display: flex;
            align-items: center;
            gap: 6px;
        }

        .status-dot {
            width: 8px;
            height: 8px;
            border-radius: 50%;
            background: var(--text-secondary);
        }

        .status-dot.recording {
            background: var(--danger);
            animation: pulse 1s infinite;
        }

        .status-dot.rewound {
            background: var(--warning);
        }

        .status-dot.live {
            background: var(--success);
        }
    </style>
</head>
<body>
    <div class="container">
        <div id="disconnected" class="disconnected">
            Not connected to debug server
        </div>
        <div id="timeline" class="timeline-section" style="display: none;">
            <div class="scrubber-container">
                <span id="oldest" class="frame-label">0</span>
                <input type="range" id="scrubber" min="0" max="100" value="0">
                <span id="newest" class="frame-label">0</span>
            </div>
            <div style="text-align: center;">
                <span id="current" class="frame-label current">Frame: 0</span>
            </div>
            <div class="hotbar">
                <button id="btnStop" class="stop" title="Stop Recording">
                    <span class="icon">⏹</span> Stop
                </button>
                <button id="btnStepBack" title="Step Back One Frame">
                    <span class="icon">⏮</span> Step Back
                </button>
                <button id="btnStepForward" title="Step Forward One Frame">
                    <span class="icon">⏭</span> Step Fwd
                </button>
                <button id="btnResume" class="resume" title="Fork and Resume">
                    <span class="icon">▶</span> Resume
                </button>
            </div>
            <div class="status-bar">
                <div class="status-indicator">
                    <span id="statusDot" class="status-dot"></span>
                    <span id="statusText">Ready</span>
                </div>
                <span id="frameRange"></span>
            </div>
        </div>
    </div>

    <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();

        const disconnectedEl = document.getElementById('disconnected');
        const timelineEl = document.getElementById('timeline');
        const scrubber = document.getElementById('scrubber');
        const oldestEl = document.getElementById('oldest');
        const newestEl = document.getElementById('newest');
        const currentEl = document.getElementById('current');
        const statusDot = document.getElementById('statusDot');
        const statusText = document.getElementById('statusText');
        const frameRange = document.getElementById('frameRange');
        // const btnRecord = document.getElementById('btnRecord');
        const btnStop = document.getElementById('btnStop');
        const btnStepBack = document.getElementById('btnStepBack');
        const btnStepForward = document.getElementById('btnStepForward');
        const btnResume = document.getElementById('btnResume');

        let isUserScrubbing = false;

        // Button click handlers
        // btnRecord.addEventListener('click', () => {
        //     vscode.postMessage({ command: 'start' });
        // });

        btnStop.addEventListener('click', () => {
            vscode.postMessage({ command: 'stop' });
        });

        btnStepBack.addEventListener('click', () => {
            vscode.postMessage({ command: 'stepBack' });
        });

        btnStepForward.addEventListener('click', () => {
            vscode.postMessage({ command: 'stepForward' });
        });

        btnResume.addEventListener('click', () => {
            vscode.postMessage({ command: 'resume' });
        });

        // Scrubber handlers
        scrubber.addEventListener('input', () => {
            isUserScrubbing = true;
            const frame = parseInt(scrubber.value, 10);
            currentEl.textContent = 'Frame: ' + frame;
            vscode.postMessage({ command: 'scrub', frame: frame });
        });

        scrubber.addEventListener('change', () => {
            isUserScrubbing = false;
        });

        // Handle messages from the extension
        window.addEventListener('message', event => {
            const message = event.data;
            
            if (message.type === 'update') {
                updateUI(message.connected, message.info);
            }
        });

        function updateUI(connected, info) {
            if (!connected || !info) {
                disconnectedEl.style.display = 'flex';
                timelineEl.style.display = 'none';
                return;
            }

            disconnectedEl.style.display = 'none';
            timelineEl.style.display = 'flex';

            // Update scrubber range and value (only if user isn't actively scrubbing)
            scrubber.min = info.oldest;
            scrubber.max = info.newest;
            if (!isUserScrubbing) {
                scrubber.value = info.current;
                currentEl.textContent = 'Frame: ' + info.current;
            }

            // Update labels
            oldestEl.textContent = info.oldest;
            newestEl.textContent = info.newest;
            frameRange.textContent = (info.newest - info.oldest) + ' frames';

            // Update button states
            // btnRecord.disabled = info.recording;
            // btnRecord.classList.toggle('active', info.recording);
            btnStop.disabled = !info.recording;

            // Enable/disable navigation based on state
            const hasFrames = info.newest > info.oldest;
            btnStepBack.disabled = !hasFrames || info.current <= info.oldest;
            btnStepForward.disabled = !hasFrames || info.current >= info.newest;
            btnResume.disabled = !info.rewound;
            scrubber.disabled = !hasFrames;

            // Update status indicator
            statusDot.className = 'status-dot';
            if (info.recording) {
                statusDot.classList.add('recording');
                statusText.textContent = 'Recording...';
            } else if (info.rewound) {
                statusDot.classList.add('rewound');
                statusText.textContent = 'Rewound';
            } else {
                statusDot.classList.add('live');
                statusText.textContent = 'Live';
            }
        }
    </script>
</body>
</html>`;
    }

    /**
     * Dispose resources
     */
    public dispose(): void {
        this.stopPolling();
        if (this.rewindDebounceTimer) {
            clearTimeout(this.rewindDebounceTimer);
        }
    }
}

/**
 * Generate a nonce for CSP
 */
function getNonce(): string {
    let text = '';
    const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 32; i++) {
        text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
}


