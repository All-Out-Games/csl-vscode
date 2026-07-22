import * as fs from 'fs';
import * as path from 'path';
import { EventEmitter } from 'events';

/**
 * Information parsed from the lockfile
 */
export interface LockfileInfo {
    port: number;
    keepaliveTime: number;
}

/**
 * Events emitted by the LockfileWatcher
 */
export interface LockfileWatcherEvents {
    serverFound: (info: LockfileInfo) => void;
    serverLost: () => void;
}

/**
 * Watches the debug server lockfile for auto-attach and keep-alive monitoring.
 * 
 * Lockfile location: project root or the platform's AllOut application-data directory
 * Lockfile format:
 *   Line 1: port number
 *   Line 2: epoch keepalive timestamp (milliseconds)
 * 
 * The server writes to this file every frame. If the file hasn't been
 * updated in 500ms, the server is considered disconnected.
 */
export class LockfileWatcher extends EventEmitter {
    // Typed event methods
    on(event: 'serverFound', listener: (info: LockfileInfo) => void): this;
    on(event: 'serverLost', listener: () => void): this;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    on(event: string, listener: (...args: any[]) => void): this {
        return super.on(event, listener);
    }

    emit(event: 'serverFound', info: LockfileInfo): boolean;
    emit(event: 'serverLost'): boolean;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    emit(event: string, ...args: any[]): boolean {
        return super.emit(event, ...args);
    }

    private static readonly POLL_INTERVAL_MS = 250;
    private static readonly STALE_THRESHOLD_MS = 500;

    private lockfilePaths: string[];
    private pollTimer: NodeJS.Timeout | null = null;
    private lastKnownInfo: LockfileInfo | null = null;
    private isServerAvailable = false;

    constructor(workspaceRoot?: string) {
        super();
        this.lockfilePaths = this.getLockfilePaths(workspaceRoot);
    }

    /**
     * Get the lockfile search paths.
     * Priority:
     * - Workspace root (ao_debug.lock next to the project)
     * - Platform application data (ao_debug.lock)
     * - Legacy debug.lock locations
     */
    private getLockfilePaths(workspaceRoot?: string): string[] {
        const paths: string[] = [];

        if (workspaceRoot) {
            paths.push(path.join(workspaceRoot, 'ao_debug.lock'));
            paths.push(path.join(workspaceRoot, 'debug.lock'));
        }

        const home = process.env.HOME || '';
        const appData = process.platform === 'darwin'
            ? (home ? path.join(home, 'Library', 'Application Support') : '')
            : (process.env.APPDATA || home);
        if (appData) {
            paths.push(path.join(appData, 'AllOut', 'ao_debug.lock'));
            paths.push(path.join(appData, 'AllOut', 'debug.lock'));
        }

        if (process.platform === 'darwin') {
            const applicationDirs = ['/Applications'];
            if (home) applicationDirs.push(path.join(home, 'Applications'));
            for (const applicationDir of applicationDirs) {
                for (const bundleName of ['AllOutEditor.app', 'All Out Editor.app', 'All Out.app']) {
                    const resources = path.join(
                        applicationDir,
                        bundleName,
                        'Contents',
                        'Helpers',
                        'AllOutClient.app',
                        'Contents',
                        'Resources',
                    );
                    paths.push(path.join(resources, 'ao_debug.lock'));
                    paths.push(path.join(resources, 'debug.lock'));
                }
            }
        }

        return paths;
    }

    /**
     * Start watching for the lockfile
     */
    start(): void {
        if (this.pollTimer) {
            return; // Already running
        }

        console.log(`[LockfileWatcher] Starting to watch: ${this.lockfilePaths.join(', ')}`);
        this.pollTimer = setInterval(() => this.poll(), LockfileWatcher.POLL_INTERVAL_MS);
        
        // Do an immediate poll
        this.poll();
    }

    /**
     * Stop watching for the lockfile
     */
    stop(): void {
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
            console.log('[LockfileWatcher] Stopped watching');
        }
    }

    /**
     * Check if a server is currently available
     */
    isAvailable(): boolean {
        return this.isServerAvailable;
    }

    /**
     * Get the current server info (if available)
     */
    getServerInfo(): LockfileInfo | null {
        return this.lastKnownInfo;
    }

    /**
     * Poll the lockfile for changes
     */
    private poll(): void {
        try {
            const info = this.readLockfile();

            if (info) {
                const now = Date.now();
                const age = now - info.keepaliveTime;

                if (age <= LockfileWatcher.STALE_THRESHOLD_MS) {
                    // Server is alive
                    if (!this.isServerAvailable) {
                        this.isServerAvailable = true;
                        this.lastKnownInfo = info;
                        console.log(`[LockfileWatcher] Server found on port ${info.port}`);
                        this.emit('serverFound', info);
                    } else {
                        // Update the info in case port changed
                        this.lastKnownInfo = info;
                    }
                } else {
                    // Lockfile exists but is stale
                    this.handleServerLost(`Lockfile stale (age: ${age}ms)`);
                }
            } else {
                // No lockfile
                this.handleServerLost('No lockfile');
            }
        } catch (error) {
            // Error reading lockfile
            this.handleServerLost(`Error: ${error}`);
        }
    }

    /**
     * Handle server becoming unavailable
     */
    private handleServerLost(reason: string): void {
        if (this.isServerAvailable) {
            console.log(`[LockfileWatcher] Server lost: ${reason}`);
            this.isServerAvailable = false;
            this.lastKnownInfo = null;
            this.emit('serverLost');
        }
    }

    /**
     * Read and parse the lockfile
     */
    private readLockfile(): LockfileInfo | null {
        const existingPath = this.lockfilePaths.find(p => fs.existsSync(p));
        if (!existingPath) {
            return null;
        }

        const content = fs.readFileSync(existingPath, 'utf-8').trim();
        const lines = content.split('\n');

        if (lines.length < 2) {
            console.warn('[LockfileWatcher] Invalid lockfile format: expected 2 lines');
            return null;
        }

        const port = parseInt(lines[0].trim(), 10);
        const keepaliveTime = parseInt(lines[1].trim(), 10);

        if (isNaN(port) || isNaN(keepaliveTime)) {
            console.warn('[LockfileWatcher] Invalid lockfile format: could not parse numbers');
            return null;
        }

        return { port, keepaliveTime };
    }

    /**
     * Force a check of the lockfile (useful for manual attach command)
     */
    checkNow(): LockfileInfo | null {
        this.poll();
        return this.lastKnownInfo;
    }
}
