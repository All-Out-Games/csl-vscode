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
exports.LockfileWatcher = void 0;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const events_1 = require("events");
/**
 * Watches the debug server lockfile for auto-attach and keep-alive monitoring.
 *
 * Lockfile location: %APPDATA%/AllOut/debug.lock
 * Lockfile format:
 *   Line 1: port number
 *   Line 2: epoch keepalive timestamp (milliseconds)
 *
 * The server writes to this file every frame. If the file hasn't been
 * updated in 500ms, the server is considered disconnected.
 */
class LockfileWatcher extends events_1.EventEmitter {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    on(event, listener) {
        return super.on(event, listener);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    emit(event, ...args) {
        return super.emit(event, ...args);
    }
    static POLL_INTERVAL_MS = 250;
    static STALE_THRESHOLD_MS = 500;
    lockfilePaths;
    pollTimer = null;
    lastKnownInfo = null;
    isServerAvailable = false;
    constructor(workspaceRoot) {
        super();
        this.lockfilePaths = this.getLockfilePaths(workspaceRoot);
    }
    /**
     * Get the lockfile search paths.
     * Priority:
     * - Workspace root (debug.lock next to the project)
     * - Legacy location: %APPDATA%/AllOut/debug.lock
     */
    getLockfilePaths(workspaceRoot) {
        const paths = [];
        if (workspaceRoot) {
            paths.push(path.join(workspaceRoot, 'debug.lock'));
        }
        const appData = process.env.APPDATA || process.env.HOME || '';
        if (appData) {
            paths.push(path.join(appData, 'AllOut', 'debug.lock'));
        }
        return paths;
    }
    /**
     * Start watching for the lockfile
     */
    start() {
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
    stop() {
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
            console.log('[LockfileWatcher] Stopped watching');
        }
    }
    /**
     * Check if a server is currently available
     */
    isAvailable() {
        return this.isServerAvailable;
    }
    /**
     * Get the current server info (if available)
     */
    getServerInfo() {
        return this.lastKnownInfo;
    }
    /**
     * Poll the lockfile for changes
     */
    poll() {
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
                    }
                    else {
                        // Update the info in case port changed
                        this.lastKnownInfo = info;
                    }
                }
                else {
                    // Lockfile exists but is stale
                    this.handleServerLost(`Lockfile stale (age: ${age}ms)`);
                }
            }
            else {
                // No lockfile
                this.handleServerLost('No lockfile');
            }
        }
        catch (error) {
            // Error reading lockfile
            this.handleServerLost(`Error: ${error}`);
        }
    }
    /**
     * Handle server becoming unavailable
     */
    handleServerLost(reason) {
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
    readLockfile() {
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
    checkNow() {
        this.poll();
        return this.lastKnownInfo;
    }
}
exports.LockfileWatcher = LockfileWatcher;
//# sourceMappingURL=lockfileWatcher.js.map