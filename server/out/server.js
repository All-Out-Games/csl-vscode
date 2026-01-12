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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const fs = __importStar(require("fs/promises"));
const path = __importStar(require("path"));
const os = __importStar(require("os"));
const childProcess = __importStar(require("child_process"));
const fast_glob_1 = __importDefault(require("fast-glob"));
const node_1 = require("vscode-languageserver/node");
const vscode_languageserver_textdocument_1 = require("vscode-languageserver-textdocument");
const vscode_uri_1 = require("vscode-uri");
const connection = (0, node_1.createConnection)(node_1.ProposedFeatures.all);
const documents = new node_1.TextDocuments(vscode_languageserver_textdocument_1.TextDocument);
let workspaceFolders = [];
function openingForClosing(ch) {
    switch (ch) {
        case "}":
            return "{";
        case ")":
            return "(";
        case "]":
            return "[";
        default:
            return null;
    }
}
function matchesPair(open, close) {
    return ((open === "{" && close === "}") ||
        (open === "(" && close === ")") ||
        (open === "[" && close === "]"));
}
function diagnosticAt(line, col, message) {
    return {
        severity: node_1.DiagnosticSeverity.Error,
        range: node_1.Range.create(node_1.Position.create(line, col), node_1.Position.create(line, col + 1)),
        message,
        source: "csl",
    };
}
function computeDiagnostics(text) {
    const diags = [];
    const lines = text.split(/\r?\n/);
    const stack = [];
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
        const line = lines[lineIndex] ?? "";
        let i = 0;
        while (i < line.length) {
            const ch = line[i] ?? "";
            // Line comment
            if (ch === "/" && line[i + 1] === "/")
                break;
            // String literal (single-line). Supports escapes \" and \\.
            if (ch === '"') {
                const start = i;
                i++;
                let closed = false;
                while (i < line.length) {
                    const c = line[i] ?? "";
                    if (c === "\\" && i + 1 < line.length) {
                        i += 2;
                        continue;
                    }
                    if (c === '"') {
                        i++;
                        closed = true;
                        break;
                    }
                    i++;
                }
                if (!closed) {
                    diags.push(diagnosticAt(lineIndex, start, 'Unterminated string literal (missing closing ")'));
                    // Stop scanning this line to avoid noisy follow-on errors.
                    break;
                }
                continue;
            }
            // Delimiters
            if (ch === "{" || ch === "(" || ch === "[") {
                stack.push({ ch: ch, line: lineIndex, col: i });
                i++;
                continue;
            }
            if (ch === "}" || ch === ")" || ch === "]") {
                const expectedOpen = openingForClosing(ch);
                const top = stack[stack.length - 1];
                if (!top || !expectedOpen) {
                    diags.push(diagnosticAt(lineIndex, i, `Unexpected '${ch}'`));
                    i++;
                    continue;
                }
                if (!matchesPair(top.ch, ch)) {
                    diags.push(diagnosticAt(lineIndex, i, `Mismatched closing '${ch}' (expected '${top.ch === "{" ? "}" : top.ch === "(" ? ")" : "]"}')`));
                    // Recovery: pop one level to reduce cascading errors.
                    stack.pop();
                    i++;
                    continue;
                }
                stack.pop();
                i++;
                continue;
            }
            i++;
        }
    }
    // Any remaining openings are unclosed.
    for (const o of stack) {
        diags.push(diagnosticAt(o.line, o.col, `Unclosed '${o.ch}'`));
    }
    return diags;
}
//
// Real compiler integration for diagnostics
//
let cachedCompilerPath = null;
let lastCompilerCheck = 0;
const COMPILER_CHECK_INTERVAL_MS = 60_000; // Re-check every 60 seconds
async function findNewestCompiler() {
    // On Windows: %APPDATA%/AllOut/*/AllOutClient.exe
    // On other platforms this won't work, but CSL is Windows-focused for now.
    const appData = process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming");
    const allOutDir = path.join(appData, "AllOut");
    try {
        const entries = await fs.readdir(allOutDir, { withFileTypes: true });
        const candidates = [];
        for (const entry of entries) {
            if (!entry.isDirectory())
                continue;
            const exePath = path.join(allOutDir, entry.name, "AllOutClient.exe");
            try {
                const stat = await fs.stat(exePath);
                if (stat.isFile()) {
                    candidates.push({ exePath, mtime: stat.mtimeMs });
                }
            }
            catch {
                // exe doesn't exist in this folder, skip
            }
        }
        if (candidates.length === 0)
            return null;
        // Pick newest by mtime
        candidates.sort((a, b) => b.mtime - a.mtime);
        return candidates[0].exePath;
    }
    catch (err) {
        connection.console.log(`[server] findNewestCompiler error: ${String(err)}`);
        return null;
    }
}
async function getCompilerPath() {
    const now = Date.now();
    if (cachedCompilerPath && now - lastCompilerCheck < COMPILER_CHECK_INTERVAL_MS) {
        return cachedCompilerPath;
    }
    cachedCompilerPath = await findNewestCompiler();
    lastCompilerCheck = now;
    if (cachedCompilerPath) {
        connection.console.log(`[server] using compiler: ${cachedCompilerPath}`);
    }
    else {
        connection.console.log("[server] no AllOutClient.exe found");
    }
    return cachedCompilerPath;
}
function parseCompilerOutput(output, targetFilePath) {
    const diags = [];
    const lines = output.split(/\r?\n/);
    // Format 1: "C:\path\to\file.csl(14,1): Error: Expected '(', got '}'."
    // Format 2: "(14,1): Error: message" (no file path prefix - assume target file)
    const errorWithPathRe = /^(.+?)\((\d+),(\d+)\):\s*(Error|Warning|Info):\s*(.*)$/i;
    const errorNoPathRe = /^\((\d+),(\d+)\):\s*(Error|Warning|Info):\s*(.*)$/i;
    connection.console.log(`[server] parseCompilerOutput: target=${targetFilePath}, lines=${lines.length}`);
    for (const line of lines) {
        let filePath;
        let lineNum;
        let colNum;
        let severityStr;
        let message;
        // Try format with file path first
        const mWithPath = line.match(errorWithPathRe);
        if (mWithPath) {
            filePath = mWithPath[1] ?? "";
            lineNum = parseInt(mWithPath[2] ?? "1", 10) - 1;
            colNum = parseInt(mWithPath[3] ?? "1", 10) - 1;
            severityStr = (mWithPath[4] ?? "error").toLowerCase();
            message = mWithPath[5] ?? "";
        }
        else {
            // Try format without file path
            const mNoPath = line.match(errorNoPathRe);
            if (mNoPath) {
                filePath = targetFilePath; // Assume it's for the target file
                lineNum = parseInt(mNoPath[1] ?? "1", 10) - 1;
                colNum = parseInt(mNoPath[2] ?? "1", 10) - 1;
                severityStr = (mNoPath[3] ?? "error").toLowerCase();
                message = mNoPath[4] ?? "";
            }
            else {
                // Log non-empty lines that didn't match - helps identify format differences
                if (line.trim().length > 0) {
                    connection.console.log(`[server] parseCompilerOutput: no match for line: ${line.slice(0, 200)}`);
                }
                continue;
            }
        }
        // Handle (0,0) as line 0 col 0 (beginning of file)
        if (lineNum < 0)
            lineNum = 0;
        if (colNum < 0)
            colNum = 0;
        // Only show diagnostics for the file we compiled (not imported files for now)
        const normalizedTarget = path.normalize(targetFilePath).toLowerCase();
        const normalizedFile = path.normalize(filePath).toLowerCase();
        connection.console.log(`[server] parseCompilerOutput: matched error in file=${normalizedFile}`);
        connection.console.log(`[server] parseCompilerOutput: target file=${normalizedTarget}`);
        if (normalizedFile !== normalizedTarget) {
            connection.console.log(`[server] parseCompilerOutput: SKIPPED - path mismatch`);
            continue;
        }
        connection.console.log(`[server] parseCompilerOutput: ADDED diagnostic: ${message}`);
        let severity;
        switch (severityStr) {
            case "warning":
                severity = node_1.DiagnosticSeverity.Warning;
                break;
            case "info":
                severity = node_1.DiagnosticSeverity.Information;
                break;
            default:
                severity = node_1.DiagnosticSeverity.Error;
        }
        diags.push({
            severity,
            range: node_1.Range.create(node_1.Position.create(lineNum, colNum), node_1.Position.create(lineNum, colNum + 1)),
            message,
            source: "csl-compiler",
        });
    }
    return diags;
}
function findScriptsFolder(filePath) {
    // Walk up the directory tree to find a folder named "scripts"
    let current = path.dirname(filePath);
    const root = path.parse(current).root;
    while (current !== root) {
        const folderName = path.basename(current);
        if (folderName.toLowerCase() === "scripts") {
            return current;
        }
        const parent = path.dirname(current);
        if (parent === current)
            break;
        current = parent;
    }
    return null;
}
async function invokeCompiler(filePath) {
    const compilerPath = await getCompilerPath();
    if (!compilerPath) {
        // Fall back to text-based diagnostics if no compiler found
        return [];
    }
    // Compiler expects the "scripts" folder, not the individual file
    const scriptsFolder = findScriptsFolder(filePath);
    if (!scriptsFolder) {
        connection.console.log(`[server] invokeCompiler: could not find 'scripts' folder for ${filePath}`);
        return [];
    }
    connection.console.log(`[server] invokeCompiler: using scripts folder ${scriptsFolder}`);
    return new Promise((resolve) => {
        const args = ["-csl", scriptsFolder];
        const cwd = path.dirname(compilerPath);
        const proc = childProcess.spawn(compilerPath, args, {
            cwd,
            windowsHide: true,
            timeout: 30_000, // 30 second timeout
        });
        let stdout = "";
        let stderr = "";
        proc.stdout?.on("data", (chunk) => {
            stdout += chunk.toString();
        });
        proc.stderr?.on("data", (chunk) => {
            stderr += chunk.toString();
        });
        proc.on("error", (err) => {
            connection.console.log(`[server] compiler spawn error: ${String(err)}`);
            resolve([]);
        });
        proc.on("close", (code) => {
            const allOutput = stdout + "\n" + stderr;
            connection.console.log(`[server] compiler exit code: ${code}`);
            connection.console.log(`[server] compiler stdout: ${stdout.slice(0, 1000)}`);
            connection.console.log(`[server] compiler stderr: ${stderr.slice(0, 1000)}`);
            const diags = parseCompilerOutput(allOutput, filePath);
            connection.console.log(`[server] parsed ${diags.length} diagnostics for ${filePath}`);
            resolve(diags);
        });
    });
}
// Debounce validation to avoid hammering the compiler on every keystroke
const pendingValidations = new Map();
const DEBOUNCE_MS = 500;
async function validateTextDocumentWithCompiler(doc) {
    const uri = doc.uri;
    const fsPath = vscode_uri_1.URI.parse(uri).fsPath;
    // Clear any pending validation for this document
    const existing = pendingValidations.get(uri);
    if (existing)
        clearTimeout(existing);
    pendingValidations.set(uri, setTimeout(async () => {
        pendingValidations.delete(uri);
        // Try real compiler first
        const compilerDiags = await invokeCompiler(fsPath);
        if (compilerDiags.length > 0 || cachedCompilerPath) {
            // Use compiler diagnostics (even if empty, compiler ran successfully)
            connection.sendDiagnostics({ uri, diagnostics: compilerDiags });
        }
        else {
            // Fall back to text-based scanner
            const textDiags = computeDiagnostics(doc.getText());
            connection.sendDiagnostics({ uri, diagnostics: textDiags });
        }
    }, DEBOUNCE_MS));
}
function validateTextDocument(doc) {
    // Kick off async validation (debounced)
    validateTextDocumentWithCompiler(doc);
}
//
// Semantic tokens (syntax highlighting via LSP)
//
const semanticTokenTypes = [
    "comment",
    "string",
    "keyword",
    "number",
    "type",
    "function",
    "variable",
    "property",
];
const semanticLegend = {
    tokenTypes: [...semanticTokenTypes],
    tokenModifiers: [],
};
function isIdentStart(ch) {
    return /[A-Za-z_]/.test(ch);
}
function isIdentChar(ch) {
    return /[A-Za-z0-9_]/.test(ch);
}
function isDigit(ch) {
    return /[0-9]/.test(ch);
}
const keywordSet = new Set([
    "if",
    "else",
    "for",
    "while",
    "return",
    "defer",
    "break",
    "continue",
    "switch",
    "case",
    "default",
    "foreach",
    "in",
    "using",
    "ref",
    "true",
    "false",
    "null",
]);
const typeKeywordSet = new Set(["struct", "class", "enum", "union", "proc", "method"]);
const builtinTypeSet = new Set([
    "int",
    "uint",
    "bool",
    "float",
    "string",
    "typeid",
    "any",
    "v2",
    "v3",
    "v4",
    "s8",
    "s16",
    "s32",
    "s64",
    "u8",
    "u16",
    "u32",
    "u64",
    "b8",
    "b16",
    "b32",
    "b64",
    "f32",
    "f64",
]);
function addToken(byKey, line, start, length, type) {
    if (length <= 0)
        return;
    const key = `${line}:${start}:${length}`;
    byKey.set(key, { line, start, length, type });
}
function tokenizeCsl(text) {
    const tokenByKey = new Map();
    const lines = text.split(/\r?\n/);
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
        const line = lines[lineIndex] ?? "";
        let i = 0;
        while (i < line.length) {
            const ch = line[i] ?? "";
            // Line comment (//...) if not inside string (we're not tracking multi-line strings)
            if (ch === "/" && line[i + 1] === "/") {
                addToken(tokenByKey, lineIndex, i, line.length - i, "comment");
                break;
            }
            // String literal ("..."), supports escapes \" and \\
            if (ch === '"') {
                const start = i;
                i++; // skip opening quote
                while (i < line.length) {
                    const c = line[i] ?? "";
                    if (c === "\\" && i + 1 < line.length) {
                        i += 2;
                        continue;
                    }
                    if (c === '"') {
                        i++;
                        break;
                    }
                    i++;
                }
                addToken(tokenByKey, lineIndex, start, i - start, "string");
                continue;
            }
            // Preprocessor-like directives (#foo)
            if (ch === "#") {
                const start = i;
                i++;
                while (i < line.length && isIdentChar(line[i] ?? ""))
                    i++;
                addToken(tokenByKey, lineIndex, start, i - start, "keyword");
                continue;
            }
            // Number literal
            if (isDigit(ch)) {
                const start = i;
                i++;
                while (i < line.length && isDigit(line[i] ?? ""))
                    i++;
                if (line[i] === "." && isDigit(line[i + 1] ?? "")) {
                    i++; // dot
                    while (i < line.length && isDigit(line[i] ?? ""))
                        i++;
                }
                addToken(tokenByKey, lineIndex, start, i - start, "number");
                continue;
            }
            // Identifier / keyword
            if (isIdentStart(ch)) {
                const start = i;
                i++;
                while (i < line.length && isIdentChar(line[i] ?? ""))
                    i++;
                const word = line.slice(start, i);
                // Determine context for property/method-ish tokens.
                const prevChar = start > 0 ? (line[start - 1] ?? "") : "";
                const prevPrevChar = start > 1 ? (line[start - 2] ?? "") : "";
                const isProperty = prevChar === ".";
                const isMethod = prevChar === ">" && prevPrevChar === "-"; // '->foo'
                if (typeKeywordSet.has(word) || builtinTypeSet.has(word)) {
                    addToken(tokenByKey, lineIndex, start, i - start, "type");
                }
                else if (keywordSet.has(word)) {
                    addToken(tokenByKey, lineIndex, start, i - start, "keyword");
                }
                else if (isProperty) {
                    addToken(tokenByKey, lineIndex, start, i - start, "property");
                }
                else if (isMethod) {
                    addToken(tokenByKey, lineIndex, start, i - start, "function");
                }
                else {
                    addToken(tokenByKey, lineIndex, start, i - start, "variable");
                }
                continue;
            }
            i++;
        }
    }
    // Overlay declaration tokens with higher fidelity (function/type names on 'Foo :: proc|method|struct|class|...')
    const decls = parseSymbolsFromText("file://semantic-tokens", text);
    for (const d of decls) {
        const r = d.location.range;
        const line = r.start.line;
        const start = r.start.character;
        const length = Math.max(0, r.end.character - r.start.character);
        if (length <= 0)
            continue;
        const declType = d.kind === node_1.SymbolKind.Function ? "function" : "type";
        addToken(tokenByKey, line, start, length, declType);
    }
    const tokens = [...tokenByKey.values()];
    tokens.sort((a, b) => (a.line - b.line) || (a.start - b.start) || (a.length - b.length));
    return tokens;
}
function buildSemanticTokens(text) {
    const builder = new node_1.SemanticTokensBuilder();
    const tokens = tokenizeCsl(text);
    const typeIndex = new Map(semanticLegend.tokenTypes.map((t, idx) => [t, idx]));
    for (const t of tokens) {
        const idx = typeIndex.get(t.type);
        if (idx === undefined)
            continue;
        builder.push(t.line, t.start, t.length, idx, 0);
    }
    return builder.build();
}
// Per-document symbol cache.
const symbolsByUri = new Map();
// Global name -> symbol(s) index (rebuilt whenever symbolsByUri changes).
let symbolsByName = new Map();
function rebuildNameIndex() {
    const next = new Map();
    for (const syms of symbolsByUri.values()) {
        for (const s of syms) {
            const arr = next.get(s.name) ?? [];
            arr.push(s);
            next.set(s.name, arr);
        }
    }
    symbolsByName = next;
}
connection.console.log("[server] starting CSL language server…");
function positionInRange(pos, range) {
    const afterStart = pos.line > range.start.line ||
        (pos.line === range.start.line && pos.character >= range.start.character);
    const beforeEnd = pos.line < range.end.line ||
        (pos.line === range.end.line && pos.character <= range.end.character);
    return afterStart && beforeEnd;
}
function wordAt(text, position) {
    const lines = text.split(/\r?\n/);
    const line = lines[position.line];
    if (line === undefined)
        return null;
    const isWord = (ch) => /[A-Za-z0-9_]/.test(ch);
    let start = position.character;
    let end = position.character;
    if (start > 0 && !isWord(line[start]) && isWord(line[start - 1])) {
        start -= 1;
        end -= 1;
    }
    while (start > 0 && isWord(line[start - 1]))
        start--;
    while (end < line.length && isWord(line[end]))
        end++;
    if (start === end)
        return null;
    const word = line.slice(start, end);
    return {
        word,
        range: node_1.Range.create(node_1.Position.create(position.line, start), node_1.Position.create(position.line, end)),
    };
}
function importPathAt(text, position) {
    const lines = text.split(/\r?\n/);
    const line = lines[position.line];
    if (line === undefined)
        return null;
    const importMatch = line.match(/^\s*import\s+"([^"]*)"/);
    if (!importMatch)
        return null;
    const raw = importMatch[1] ?? "";
    const firstQuote = line.indexOf('"');
    const secondQuote = line.indexOf('"', firstQuote + 1);
    if (firstQuote < 0 || secondQuote < 0)
        return null;
    const range = node_1.Range.create(node_1.Position.create(position.line, firstQuote + 1), node_1.Position.create(position.line, secondQuote));
    if (!positionInRange(position, range))
        return null;
    return { raw, range };
}
function completionPrefixAt(text, position) {
    const lines = text.split(/\r?\n/);
    const line = lines[position.line] ?? "";
    const isWord = (ch) => /[A-Za-z0-9_]/.test(ch);
    let start = Math.min(position.character, line.length);
    while (start > 0 && isWord(line[start - 1] ?? ""))
        start--;
    const end = Math.min(position.character, line.length);
    const prefix = line.slice(start, end);
    return {
        prefix,
        replaceRange: node_1.Range.create(node_1.Position.create(position.line, start), node_1.Position.create(position.line, end)),
    };
}
function completionMemberAccessAt(text, position) {
    const lines = text.split(/\r?\n/);
    const line = lines[position.line] ?? "";
    const before = line.slice(0, Math.min(position.character, line.length));
    // Match "... ident   ->   <cursor>" (allow whitespace between).
    const arrowMatch = before.match(/([A-Za-z_][A-Za-z0-9_]*)\s*->\s*$/);
    if (arrowMatch)
        return { receiverName: arrowMatch[1], operator: "->" };
    // Match "... ident   .   <cursor>"
    const dotMatch = before.match(/([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*$/);
    if (dotMatch)
        return { receiverName: dotMatch[1], operator: "." };
    return null;
}
function normalizeTypeName(raw) {
    let s = raw.trim();
    // Drop common modifiers/attributes.
    s = s.replace(/^using\s+/, "");
    s = s.replace(/^ref\s+/, "");
    s = s.replace(/^\^+/, "");
    s = s.replace(/\s+#\w+.*$/, ""); // "#resolve", "#gc_root", etc.
    s = s.replace(/\s+ref\b/g, "");
    s = s.trim();
    return s;
}
function splitParamsTopLevel(params) {
    const out = [];
    let cur = "";
    let depthParen = 0;
    let depthBracket = 0;
    let depthBrace = 0;
    for (let i = 0; i < params.length; i++) {
        const ch = params[i] ?? "";
        if (ch === "(")
            depthParen++;
        else if (ch === ")")
            depthParen = Math.max(0, depthParen - 1);
        else if (ch === "[")
            depthBracket++;
        else if (ch === "]")
            depthBracket = Math.max(0, depthBracket - 1);
        else if (ch === "{")
            depthBrace++;
        else if (ch === "}")
            depthBrace = Math.max(0, depthBrace - 1);
        if (ch === "," && depthParen === 0 && depthBracket === 0 && depthBrace === 0) {
            out.push(cur.trim());
            cur = "";
            continue;
        }
        cur += ch;
    }
    if (cur.trim())
        out.push(cur.trim());
    return out;
}
function tryParseProcInfoFromDetail(detail) {
    // detail is built from the full decl line (after name/kind) so it typically includes:
    // "Foo :: proc(a: T, ...) -> R ..." or "Foo :: proc(using self: ref Rect) -> float { ... }"
    const m = detail.match(/::\s*(proc|method)\s*\(([^)]*)\)\s*(?:->\s*([^\s#{;]+))?/);
    if (!m)
        return null;
    const rawParams = (m[1] ?? "").trim();
    const rawReturn = (m[2] ?? "").trim();
    let receiverType;
    const parts = splitParamsTopLevel(rawParams);
    // Pick the first non-generic parameter ($T...) as receiver candidate.
    for (const p of parts) {
        const pTrim = p.trim();
        if (!pTrim)
            continue;
        if (pTrim.startsWith("$"))
            continue;
        // Examples:
        // - "entity: Entity #resolve"
        // - "using self: ref Rect"
        // - "using it: ref Entity_Iterator"
        const typeMatch = pTrim.match(/:\s*([^=]+?)(?:\s*=|$)/);
        if (!typeMatch)
            continue;
        receiverType = normalizeTypeName(typeMatch[1] ?? "");
        if (receiverType)
            break;
    }
    const returnType = rawReturn ? normalizeTypeName(rawReturn) : undefined;
    return { receiverType, returnType };
}
function getReturnTypeForProcName(name) {
    const matches = symbolsByName.get(name) ?? [];
    for (const s of matches) {
        if (!s.detail)
            continue;
        const info = tryParseProcInfoFromDetail(s.detail);
        if (info?.returnType)
            return info.returnType;
    }
    return null;
}
function inferTypeOfIdentifierNearPosition(docText, position, ident) {
    const lines = docText.split(/\r?\n/);
    const uptoLine = Math.min(position.line, lines.length - 1);
    for (let i = uptoLine; i >= 0; i--) {
        const line = lines[i] ?? "";
        const slice = (i === position.line) ? line.slice(0, Math.min(position.character, line.length)) : line;
        // Explicit typed decl: "x: Type"
        const typed = slice.match(new RegExp(`\\b${ident}\\s*:\\s*([^\\s=;]+)`));
        if (typed)
            return normalizeTypeName(typed[1] ?? "");
        // Inferred from call: "x := foo(...)" and foo has a known return type.
        const call = slice.match(new RegExp(`\\b${ident}\\s*:=\\s*([A-Za-z_][A-Za-z0-9_]*)\\s*\\(`));
        if (call) {
            const callee = call[1] ?? "";
            const ret = getReturnTypeForProcName(callee);
            if (ret)
                return ret;
        }
        // new(Type)
        const nw = slice.match(new RegExp(`\\b${ident}\\s*:=\\s*new\\(\\s*([A-Za-z_][A-Za-z0-9_]*)`));
        if (nw)
            return normalizeTypeName(nw[1] ?? "");
    }
    return null;
}
function completionItemKindFromSymbolKind(kind) {
    switch (kind) {
        case node_1.SymbolKind.Function:
        case node_1.SymbolKind.Method:
            return node_1.CompletionItemKind.Function;
        case node_1.SymbolKind.Class:
            return node_1.CompletionItemKind.Class;
        case node_1.SymbolKind.Struct:
            return node_1.CompletionItemKind.Struct;
        case node_1.SymbolKind.Enum:
            return node_1.CompletionItemKind.Enum;
        case node_1.SymbolKind.Interface:
            return node_1.CompletionItemKind.Interface;
        case node_1.SymbolKind.Variable:
        case node_1.SymbolKind.Field:
            return node_1.CompletionItemKind.Variable;
        default:
            return node_1.CompletionItemKind.Text;
    }
}
function classifyKind(kindToken) {
    switch (kindToken) {
        case "proc":
            return node_1.SymbolKind.Function;
        case "method":
            return node_1.SymbolKind.Function;
        case "struct":
            return node_1.SymbolKind.Struct;
        case "class":
            return node_1.SymbolKind.Class;
        case "enum":
            return node_1.SymbolKind.Enum;
        case "union":
            return node_1.SymbolKind.Struct;
        default:
            return node_1.SymbolKind.Variable;
    }
}
function parseSymbolsFromText(uri, text) {
    const out = [];
    const lines = text.split(/\r?\n/);
    // Matches: Foo :: proc ... / Foo :: struct ... / Foo :: class ...
    const declRe = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*::\s*(proc|method|struct|class|enum|union)\b(.*)$/;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? "";
        const m = line.match(declRe);
        if (!m)
            continue;
        const name = m[1];
        const kindToken = m[2];
        const nameStartChar = line.indexOf(name);
        const nameEndChar = nameStartChar + name.length;
        const range = node_1.Range.create(node_1.Position.create(i, Math.max(0, nameStartChar)), node_1.Position.create(i, Math.max(0, nameEndChar)));
        const kind = classifyKind(kindToken);
        const detail = `${name} :: ${kindToken}${(m[3] ?? "").trim() ? " " + (m[3] ?? "").trim() : ""}`;
        out.push({
            name,
            kind,
            location: node_1.Location.create(uri, range),
            detail,
        });
    }
    return out;
}
async function indexWorkspaceOnce() {
    if (workspaceFolders.length === 0)
        return;
    const patterns = workspaceFolders.map((wf) => path.join(wf, "**/*.csl").replaceAll("\\", "/"));
    const files = await (0, fast_glob_1.default)(patterns, { dot: false, onlyFiles: true, unique: true });
    connection.console.log(`[server] indexing workspace: ${workspaceFolders.join(", ")}`);
    connection.console.log(`[server] found ${files.length} *.csl files`);
    for (const filePath of files) {
        const uri = vscode_uri_1.URI.file(filePath).toString();
        // If already tracked (e.g. open document), skip disk read.
        if (documents.get(uri))
            continue;
        const text = await fs.readFile(filePath, "utf8");
        symbolsByUri.set(uri, parseSymbolsFromText(uri, text));
    }
    rebuildNameIndex();
    connection.console.log(`[server] index ready: ${symbolsByName.size} unique symbol names`);
}
async function indexCoreLibrariesFromCompiler() {
    // Find the compiler first (this also caches it)
    const compilerPath = await getCompilerPath();
    if (!compilerPath) {
        connection.console.log("[server] core library: no compiler found, skipping core library indexing");
        return;
    }
    // Derive the res/csl folder from the compiler path
    // Compiler is at: C:\...\AllOut\<hash>-editor\AllOutClient.exe
    // Core libs are at: C:\...\AllOut\<hash>-editor\res\csl\*.csl
    const compilerDir = path.dirname(compilerPath);
    const cslDir = path.join(compilerDir, "res", "csl");
    try {
        const stat = await fs.stat(cslDir);
        if (!stat.isDirectory()) {
            connection.console.log(`[server] core library: ${cslDir} is not a directory`);
            return;
        }
    }
    catch {
        connection.console.log(`[server] core library: ${cslDir} does not exist`);
        return;
    }
    // Find all .csl files in the res/csl folder
    const pattern = path.join(cslDir, "**/*.csl").replaceAll("\\", "/");
    const files = await (0, fast_glob_1.default)([pattern], { dot: false, onlyFiles: true, unique: true });
    connection.console.log(`[server] core library: found ${files.length} file(s) in ${cslDir}`);
    for (const filePath of files) {
        try {
            const absPath = path.resolve(filePath);
            const uri = vscode_uri_1.URI.file(absPath).toString();
            // Skip if already tracked (e.g., user has it open)
            if (documents.get(uri))
                continue;
            const text = await fs.readFile(absPath, "utf8");
            symbolsByUri.set(uri, parseSymbolsFromText(uri, text));
            connection.console.log(`[server] core library: indexed ${path.basename(absPath)}`);
        }
        catch (err) {
            connection.console.error(`[server] core library: failed to index ${String(filePath)}: ${String(err)}`);
        }
    }
    rebuildNameIndex();
    connection.console.log(`[server] core library ready: ${symbolsByName.size} unique symbol names`);
}
function upsertSymbolsForDocument(doc) {
    const uri = doc.uri;
    symbolsByUri.set(uri, parseSymbolsFromText(uri, doc.getText()));
    rebuildNameIndex();
    connection.console.log(`[server] updated symbols for open doc: ${uri} (unique names: ${symbolsByName.size})`);
}
documents.onDidOpen((e) => {
    upsertSymbolsForDocument(e.document);
    validateTextDocument(e.document);
});
documents.onDidChangeContent((e) => {
    upsertSymbolsForDocument(e.document);
    validateTextDocument(e.document);
});
documents.onDidClose((e) => {
    // Keep symbols from disk version if file exists; for MVP just delete.
    symbolsByUri.delete(e.document.uri);
    rebuildNameIndex();
    connection.sendDiagnostics({ uri: e.document.uri, diagnostics: [] });
});
connection.onInitialize(async (params) => {
    workspaceFolders =
        (params.workspaceFolders ?? [])
            .map((wf) => vscode_uri_1.URI.parse(wf.uri).fsPath)
            .filter(Boolean) ?? [];
    connection.console.log(`[server] initialize: workspaceFolders=${workspaceFolders.length}`);
    await indexWorkspaceOnce();
    await indexCoreLibrariesFromCompiler();
    const result = {
        capabilities: {
            textDocumentSync: node_1.TextDocumentSyncKind.Incremental,
            definitionProvider: true,
            hoverProvider: true,
            workspaceSymbolProvider: true,
            completionProvider: {
                triggerCharacters: [".", ":", '"'],
            },
            semanticTokensProvider: {
                legend: semanticLegend,
                full: true,
                range: false,
            },
        },
    };
    return result;
});
connection.onInitialized(() => {
    connection.client.register(node_1.DidChangeConfigurationNotification.type, undefined);
    connection.console.log("[server] initialized");
});
connection.languages.semanticTokens.on((params) => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc)
        return { data: [] };
    return buildSemanticTokens(doc.getText());
});
connection.onCompletion((params) => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc)
        return [];
    const text = doc.getText();
    const { prefix, replaceRange } = completionPrefixAt(text, params.position);
    const prefixLower = prefix.toLowerCase();
    const memberAccess = completionMemberAccessAt(text, params.position);
    const items = [];
    const pushIfMatches = (label, kind, detail, sortGroup) => {
        if (prefixLower && !label.toLowerCase().startsWith(prefixLower))
            return;
        items.push({
            label,
            kind,
            detail,
            textEdit: {
                range: replaceRange,
                newText: label,
            },
            sortText: `${sortGroup ?? "z"}_${label.toLowerCase()}`,
        });
    };
    // Keywords + builtins.
    for (const kw of keywordSet)
        pushIfMatches(kw, node_1.CompletionItemKind.Keyword, "keyword", "a");
    for (const kw of typeKeywordSet)
        pushIfMatches(kw, node_1.CompletionItemKind.Keyword, "type keyword", "a");
    for (const t of builtinTypeSet)
        pushIfMatches(t, node_1.CompletionItemKind.TypeParameter, "builtin type", "a");
    // If we're completing after member access, try to be type-aware:
    // For "x->", suggest only procs whose first non-generic parameter type matches x's inferred type.
    if (memberAccess?.operator === "->") {
        const receiverType = inferTypeOfIdentifierNearPosition(text, params.position, memberAccess.receiverName);
        if (receiverType) {
            for (const [name, matches] of symbolsByName.entries()) {
                const best = matches[0];
                if (!best?.detail)
                    continue;
                if (best.kind !== node_1.SymbolKind.Function)
                    continue;
                const info = tryParseProcInfoFromDetail(best.detail);
                if (!info?.receiverType)
                    continue;
                if (info.receiverType !== receiverType)
                    continue;
                pushIfMatches(name, node_1.CompletionItemKind.Method, best.detail, "b");
            }
        }
    }
    else {
        // Workspace symbols (top-level decls from our index).
        for (const [name, matches] of symbolsByName.entries()) {
            const best = matches[0];
            if (!best)
                continue;
            pushIfMatches(name, completionItemKindFromSymbolKind(best.kind), best.detail, "b");
        }
    }
    items.sort((a, b) => (a.sortText ?? "").localeCompare(b.sortText ?? ""));
    return items.slice(0, 200);
});
connection.onDefinition((params) => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc) {
        connection.console.log(`[server] definition: no open doc for uri=${params.textDocument.uri}`);
        return [];
    }
    const text = doc.getText();
    const importHit = importPathAt(text, params.position);
    if (importHit) {
        const docPath = vscode_uri_1.URI.parse(doc.uri).fsPath;
        const baseDir = path.dirname(docPath);
        // Resolve relative imports. If no extension, try ".csl".
        const raw = importHit.raw;
        const candidate = path.extname(raw).length === 0 ? `${raw}.csl` : raw;
        const resolved = path.resolve(baseDir, candidate);
        const targetUri = vscode_uri_1.URI.file(resolved).toString();
        // Go to start of file.
        connection.console.log(`[server] definition(import): ${importHit.raw} -> ${targetUri}`);
        return node_1.Location.create(targetUri, node_1.Range.create(node_1.Position.create(0, 0), node_1.Position.create(0, 0)));
    }
    const hit = wordAt(text, params.position);
    if (!hit) {
        connection.console.log("[server] definition: no word at position");
        return [];
    }
    const matches = symbolsByName.get(hit.word) ?? [];
    connection.console.log(`[server] definition(symbol): ${hit.word} -> ${matches.length} match(es)`);
    return matches.map((m) => m.location);
});
connection.onHover((params) => {
    const doc = documents.get(params.textDocument.uri);
    if (!doc)
        return null;
    const text = doc.getText();
    const importHit = importPathAt(text, params.position);
    if (importHit) {
        return {
            range: importHit.range,
            contents: {
                kind: "markdown",
                value: `**import** \`${importHit.raw}\``,
            },
        };
    }
    const hit = wordAt(text, params.position);
    if (!hit)
        return null;
    const matches = symbolsByName.get(hit.word) ?? [];
    const best = matches[0];
    if (!best)
        return null;
    return {
        range: hit.range,
        contents: {
            kind: "markdown",
            value: best.detail ? `\`${best.detail}\`` : `\`${best.name}\``,
        },
    };
});
connection.onWorkspaceSymbol((params) => {
    const query = (params.query ?? "").toLowerCase();
    const out = [];
    for (const syms of symbolsByUri.values()) {
        for (const s of syms) {
            if (query && !s.name.toLowerCase().includes(query))
                continue;
            out.push({
                name: s.name,
                kind: s.kind,
                location: s.location,
            });
        }
    }
    return out;
});
documents.listen(connection);
connection.listen();
//# sourceMappingURL=server.js.map