import * as fs from "fs/promises";
import * as path from "path";
import {
  CompletionItem,
  CompletionItemKind,
  CompletionParams,
  createConnection,
  Definition,
  Diagnostic,
  DiagnosticSeverity,
  DidChangeConfigurationNotification,
  DocumentSymbolParams,
  Hover,
  InitializeParams,
  InitializeResult,
  Location,
  Position,
  PrepareRenameParams,
  ProposedFeatures,
  Range,
  ReferenceParams,
  RenameParams,
  SemanticTokens,
  SemanticTokensBuilder,
  SemanticTokensLegend,
  SignatureHelp,
  SignatureHelpParams,
  SymbolInformation,
  SymbolKind,
  TextDocumentPositionParams,
  TextDocumentSyncKind,
  TextDocuments,
  WorkspaceEdit,
  WorkspaceSymbolParams,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { URI } from "vscode-uri";
import {
  AnalysisDeclaration,
  AnalysisOccurrence,
  AnalysisSnapshot,
  CompilerAnalyzer,
} from "./compilerAnalyzer";
import {
  compilerResourcesDirectory,
  findNewestInstalledCompiler,
  resolveCompilerPath,
} from "./compilerDiscovery";

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);

let workspaceFolders: string[] = [];
let configuredCompilerPath: string | undefined;
let cachedCompilerPath: string | null = null;
let lastCompilerCheck = 0;
let analyzer: CompilerAnalyzer;
let lastAnalyzerFailure = "";
let analysisDebounceMs = 300;
let supportsDynamicConfiguration = false;

const latestSnapshots = new Map<string, AnalysisSnapshot>();
const semanticSnapshots = new Map<string, AnalysisSnapshot>();
const pendingAnalysis = new Map<string, Promise<AnalysisSnapshot | null>>();
const analysisTimers = new Map<string, NodeJS.Timeout>();
const analysisRevisions = new Map<string, number>();
const publishedDiagnosticUris = new Map<string, Set<string>>();

const semanticTokenTypes = [
  "comment",
  "string",
  "keyword",
  "number",
  "type",
  "function",
  "variable",
  "property",
] as const;
type SemanticTokenType = (typeof semanticTokenTypes)[number];
const semanticLegend: SemanticTokensLegend = {
  tokenTypes: [...semanticTokenTypes],
  tokenModifiers: [],
};

const keywords = new Set([
  "if",
  "else",
  "for",
  "while",
  "return",
  "give",
  "defer",
  "break",
  "continue",
  "switch",
  "case",
  "default",
  "using",
  "ref",
  "true",
  "false",
  "null",
  "import",
  "new",
  "class",
  "struct",
  "enum",
  "bit_field",
  "proc",
  "method",
]);
const builtinTypes = new Set([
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
  "f32",
  "f64",
]);

function normalized(file: string): string {
  return path.resolve(file);
}

function pathKey(file: string): string {
  const value = normalized(file);
  return process.platform === "win32" ? value.toLowerCase() : value;
}

function isInside(file: string, root: string): boolean {
  const relative = path.relative(root, file);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function findNewestCompiler(): Promise<string | null> {
  const explicit = process.env.CSL_COMPILER_PATH || configuredCompilerPath;
  if (explicit) {
    const resolved = await resolveCompilerPath(explicit);
    if (resolved) return resolved;
    connection.console.error(`[server] configured compiler is not executable: ${explicit}`);
  }

  const now = Date.now();
  if (cachedCompilerPath && now - lastCompilerCheck < 60_000) return cachedCompilerPath;
  lastCompilerCheck = now;

  cachedCompilerPath = await findNewestInstalledCompiler();

  if (cachedCompilerPath) {
    connection.console.log(`[server] compiler: ${cachedCompilerPath}`);
  }
  return cachedCompilerPath;
}

async function projectRootForFile(file: string): Promise<string> {
  let current = path.dirname(normalized(file));
  const volumeRoot = path.parse(current).root;
  while (current !== volumeRoot) {
    if (path.basename(current).toLowerCase() === "scripts") return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  const workspace = workspaceFolders
    .filter((folder) => isInside(file, folder))
    .sort((a, b) => b.length - a.length)[0];
  return workspace ?? path.dirname(normalized(file));
}

async function projectRootsForWorkspaces(): Promise<string[]> {
  const roots: string[] = [];
  for (const workspace of workspaceFolders) {
    const scripts = path.join(workspace, "scripts");
    try {
      if ((await fs.stat(scripts)).isDirectory()) {
        roots.push(normalized(scripts));
        continue;
      }
    } catch {
      // A workspace may itself be a CSL source root.
    }
    roots.push(normalized(workspace));
  }
  return [...new Map(roots.map((root) => [pathKey(root), root])).values()];
}

function rawPosition(line: number, character: number): Position {
  return Position.create(Math.max(0, line - 1), Math.max(0, character - 1));
}

function declarationRange(declaration: AnalysisDeclaration): Range {
  return Range.create(
    rawPosition(declaration.line, declaration.character),
    rawPosition(declaration.line, declaration.endCharacter),
  );
}

function occurrenceRange(occurrence: AnalysisOccurrence): Range {
  return Range.create(
    rawPosition(occurrence.line, occurrence.character),
    rawPosition(occurrence.line, occurrence.endCharacter),
  );
}

function contains(range: Range, position: Position): boolean {
  return (
    (position.line > range.start.line ||
      (position.line === range.start.line && position.character >= range.start.character)) &&
    (position.line < range.end.line ||
      (position.line === range.end.line && position.character <= range.end.character))
  );
}

function snapshotForFile(
  file: string,
  snapshots: Map<string, AnalysisSnapshot>,
): AnalysisSnapshot | undefined {
  return [...snapshots.values()]
    .filter((snapshot) => isInside(file, snapshot.projectRoot))
    .sort((a, b) => b.projectRoot.length - a.projectRoot.length)[0];
}

function declarationMap(snapshot: AnalysisSnapshot): Map<number, AnalysisDeclaration> {
  return new Map(snapshot.declarations.map((declaration) => [declaration.id, declaration]));
}

function occurrenceAt(
  snapshot: AnalysisSnapshot,
  file: string,
  position: Position,
): AnalysisOccurrence | undefined {
  const key = pathKey(file);
  return snapshot.occurrences.find(
    (occurrence) => pathKey(occurrence.file) === key && contains(occurrenceRange(occurrence), position),
  );
}

function declarationAt(
  snapshot: AnalysisSnapshot,
  file: string,
  position: Position,
): AnalysisDeclaration | undefined {
  const key = pathKey(file);
  return snapshot.declarations.find(
    (declaration) =>
      declaration.sourceBacked &&
      pathKey(declaration.file) === key &&
      contains(declarationRange(declaration), position),
  );
}

function canonicalDeclaration(declaration: AnalysisDeclaration): string {
  return `${pathKey(declaration.file)}:${declaration.line}:${declaration.character}:${declaration.name}`;
}

function symbolKind(kind: string): SymbolKind {
  switch (kind) {
    case "function":
      return SymbolKind.Function;
    case "method":
      return SymbolKind.Method;
    case "class":
      return SymbolKind.Class;
    case "struct":
      return SymbolKind.Struct;
    case "enum":
      return SymbolKind.Enum;
    case "field":
      return SymbolKind.Field;
    case "constant":
      return SymbolKind.Constant;
    case "parameter":
      return SymbolKind.Variable;
    default:
      return SymbolKind.Variable;
  }
}

function completionKind(kind: string): CompletionItemKind {
  switch (kind) {
    case "function":
      return CompletionItemKind.Function;
    case "method":
      return CompletionItemKind.Method;
    case "class":
      return CompletionItemKind.Class;
    case "struct":
      return CompletionItemKind.Struct;
    case "enum":
      return CompletionItemKind.Enum;
    case "field":
      return CompletionItemKind.Field;
    case "constant":
      return CompletionItemKind.Constant;
    case "parameter":
      return CompletionItemKind.Variable;
    default:
      return CompletionItemKind.Variable;
  }
}

function declarationDetail(declaration: AnalysisDeclaration): string {
  switch (declaration.kind) {
    case "function":
    case "method":
      return `${declaration.name} :: ${declaration.type || "proc"}`;
    case "class":
    case "struct":
    case "enum":
      return `${declaration.name} :: ${declaration.kind}`;
    case "constant":
      return `${declaration.name} :: ${declaration.type || "constant"}`;
    default:
      return `${declaration.name}: ${declaration.type || "unknown"}`;
  }
}

async function hoverDeclarationDetail(declaration: AnalysisDeclaration): Promise<string> {
  const compilerDetail = declarationDetail(declaration);
  try {
    const sourceLine = (await fs.readFile(declaration.file, "utf8"))
      .split(/\r?\n/)[declaration.line - 1]
      ?.trim()
      .replace(/;$/, "");
    if (sourceLine?.includes(declaration.name) && sourceLine !== compilerDetail) {
      return `${compilerDetail}\n${sourceLine}`;
    }
  } catch {
    // Some compiler-generated declarations intentionally have no readable source file.
  }
  return compilerDetail;
}

function severity(value: string): DiagnosticSeverity {
  switch (value) {
    case "warning":
      return DiagnosticSeverity.Warning;
    case "information":
      return DiagnosticSeverity.Information;
    case "hint":
      return DiagnosticSeverity.Hint;
    default:
      return DiagnosticSeverity.Error;
  }
}

function publishDiagnostics(snapshot: AnalysisSnapshot): void {
  const grouped = new Map<string, Diagnostic[]>();
  for (const item of snapshot.diagnostics) {
    if (!item.file) continue;
    const uri = URI.file(item.file).toString();
    const start = rawPosition(item.line, item.character);
    const diagnostics = grouped.get(uri) ?? [];
    diagnostics.push({
      severity: severity(item.severity),
      range: Range.create(start, Position.create(start.line, start.character + 1)),
      message: item.message,
      source: "csl-compiler",
    });
    grouped.set(uri, diagnostics);
  }

  const rootKey = pathKey(snapshot.projectRoot);
  const previouslyPublished = publishedDiagnosticUris.get(rootKey) ?? new Set<string>();
  const nowPublished = new Set(grouped.keys());
  for (const uri of previouslyPublished) {
    if (!nowPublished.has(uri)) connection.sendDiagnostics({ uri, diagnostics: [] });
  }
  for (const [uri, diagnostics] of grouped) {
    connection.sendDiagnostics({ uri, diagnostics });
  }
  publishedDiagnosticUris.set(rootKey, nowPublished);
}

async function analyzeRoot(root: string): Promise<AnalysisSnapshot | null> {
  const key = pathKey(root);
  const existing = pendingAnalysis.get(key);
  if (existing) return existing;

  const promise = (async () => {
    const started = Date.now();
    connection.sendNotification("csl/analysisStatus", {
      state: "analyzing",
      message: `Analyzing ${path.basename(root) || root}`,
    });
    try {
      let snapshot: AnalysisSnapshot | null = null;
      while (true) {
        const revision = analysisRevisions.get(key) ?? 0;
        const openDocuments = documents
          .all()
          .map((document) => ({
            file: URI.parse(document.uri).fsPath,
            text: document.getText(),
          }))
          .filter((document) => isInside(document.file, root));
        snapshot = await analyzer.analyze(root, openDocuments);
        lastAnalyzerFailure = "";
        latestSnapshots.set(key, snapshot);
        if (snapshot.success || !semanticSnapshots.has(key)) {
          semanticSnapshots.set(key, snapshot);
        }
        publishDiagnostics(snapshot);
        if ((analysisRevisions.get(key) ?? 0) === revision) break;
        connection.console.log(`[analyzer] source changed during generation; analyzing latest revision`);
      }
      connection.sendNotification("csl/analysisStatus", {
        state: snapshot?.success ? "ready" : "warning",
        message: snapshot?.success
          ? `CSL ready (${Date.now() - started} ms)`
          : `CSL has ${snapshot?.diagnostics.length ?? 0} compiler diagnostic(s)`,
      });
      return snapshot;
    } catch (error) {
      const message = String(error);
      connection.console.error(`[analyzer] ${message}`);
      if (message !== lastAnalyzerFailure) {
        lastAnalyzerFailure = message;
        void connection.window.showErrorMessage(
          "CSL compiler analysis is unavailable. Install or build an analysis-enabled All Out client " +
            "or set csl.compiler.path, then reload the window. See the CSL Language Tools output for details.",
        );
      }
      connection.sendNotification("csl/analysisStatus", {
        state: "error",
        message: "CSL compiler unavailable",
        detail: message,
      });
      return null;
    } finally {
      pendingAnalysis.delete(key);
    }
  })();
  pendingAnalysis.set(key, promise);
  return promise;
}

function scheduleAnalysis(root: string, delay = analysisDebounceMs): void {
  const key = pathKey(root);
  analysisRevisions.set(key, (analysisRevisions.get(key) ?? 0) + 1);
  const old = analysisTimers.get(key);
  if (old) clearTimeout(old);
  analysisTimers.set(
    key,
    setTimeout(() => {
      analysisTimers.delete(key);
      void analyzeRoot(root);
    }, delay),
  );
}

async function ensureSnapshot(file: string): Promise<AnalysisSnapshot | undefined> {
  const existing = snapshotForFile(file, semanticSnapshots);
  if (existing) return existing;
  const root = await projectRootForFile(file);
  await analyzeRoot(root);
  return snapshotForFile(file, semanticSnapshots);
}

function wordAt(text: string, position: Position): { word: string; range: Range } | null {
  const line = text.split(/\r?\n/)[position.line];
  if (line === undefined) return null;
  const isWord = (value: string | undefined) => !!value && /[A-Za-z0-9_]/.test(value);
  let start = Math.min(position.character, line.length);
  let end = start;
  if (!isWord(line[start]) && isWord(line[start - 1])) {
    start--;
    end--;
  }
  while (start > 0 && isWord(line[start - 1])) start--;
  while (end < line.length && isWord(line[end])) end++;
  if (start === end) return null;
  return {
    word: line.slice(start, end),
    range: Range.create(Position.create(position.line, start), Position.create(position.line, end)),
  };
}

function importPathAt(
  text: string,
  position: Position,
): { raw: string; range: Range } | null {
  const line = text.split(/\r?\n/)[position.line];
  if (line === undefined) return null;
  const match = line.match(/^\s*import\s+"([^"]*)"/);
  if (!match) return null;
  const firstQuote = line.indexOf('"');
  const secondQuote = line.indexOf('"', firstQuote + 1);
  const range = Range.create(
    Position.create(position.line, firstQuote + 1),
    Position.create(position.line, secondQuote),
  );
  return contains(range, position) ? { raw: match[1] ?? "", range } : null;
}

async function importDefinitions(documentFile: string, raw: string): Promise<Location[]> {
  let folder: string;
  if (raw.startsWith("core:")) {
    const compiler = await findNewestCompiler();
    if (!compiler) return [];
    folder = path.join(compilerResourcesDirectory(compiler), "csl", "core", raw.slice(5));
  } else {
    folder = path.resolve(path.dirname(documentFile), raw);
  }

  try {
    const stat = await fs.stat(folder);
    if (stat.isFile()) {
      return [Location.create(URI.file(folder).toString(), Range.create(0, 0, 0, 0))];
    }
    if (!stat.isDirectory()) return [];
    const files = (await fs.readdir(folder))
      .filter((name) => name.toLowerCase().endsWith(".csl"))
      .sort();
    return files.map((name) =>
      Location.create(URI.file(path.join(folder, name)).toString(), Range.create(0, 0, 0, 0)),
    );
  } catch {
    return [];
  }
}

function completionContext(
  text: string,
  position: Position,
): { prefix: string; range: Range; receiver?: { name: string; position: Position } } {
  const line = text.split(/\r?\n/)[position.line] ?? "";
  const before = line.slice(0, position.character);
  const match = before.match(/([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*([A-Za-z0-9_]*)$/);
  if (match) {
    const prefix = match[2] ?? "";
    const receiverName = match[1]!;
    const receiverCharacter = before.lastIndexOf(receiverName, before.length - prefix.length - 1);
    return {
      prefix,
      range: Range.create(
        Position.create(position.line, position.character - prefix.length),
        position,
      ),
      receiver: {
        name: receiverName,
        position: Position.create(position.line, receiverCharacter),
      },
    };
  }

  const word = wordAt(text, position);
  return {
    prefix: word?.word ?? "",
    range:
      word?.range ??
      Range.create(position, position),
  };
}

function normalizedType(value: string): string {
  return value
    .replace(/^(class|ref)\s+/, "")
    .replace(/^[*^]+/, "")
    .trim();
}

function declarationVisibleAt(
  declaration: AnalysisDeclaration,
  file: string,
  position: Position,
): boolean {
  if (declaration.topLevel) return true;
  if (pathKey(declaration.file) !== pathKey(file) || declaration.scopeStartLine <= 0) {
    return false;
  }
  const scope = Range.create(
    rawPosition(declaration.scopeStartLine, declaration.scopeStartCharacter),
    rawPosition(declaration.scopeEndLine, declaration.scopeEndCharacter),
  );
  if (!contains(scope, position)) return false;
  if (declaration.kind === "parameter") return true;
  const declaredAt = rawPosition(declaration.line, declaration.character);
  return (
    declaredAt.line < position.line ||
    (declaredAt.line === position.line && declaredAt.character <= position.character)
  );
}

function visibleDeclarationNamedAt(
  snapshot: AnalysisSnapshot,
  name: string,
  file: string,
  position: Position,
): AnalysisDeclaration | undefined {
  return snapshot.declarations
    .filter(
      (declaration) => {
        if (declaration.name !== name) return false;
        if (declarationVisibleAt(declaration, file, position)) return true;
        if (
          declaration.topLevel ||
          pathKey(declaration.file) !== pathKey(file) ||
          declaration.scopeStartLine <= 0
        ) {
          return false;
        }

        // An inserted line has no coordinates in the last successful compiler snapshot.
        // Treat scope boundary columns as line-wide for receiver recovery so a new line at
        // the start or end of a block can still see declarations from that lexical scope.
        const scopeStart = rawPosition(
          declaration.scopeStartLine,
          declaration.scopeStartCharacter,
        );
        const scopeEnd = rawPosition(declaration.scopeEndLine, declaration.scopeEndCharacter);
        const declaredAt = rawPosition(declaration.line, declaration.character);
        const withinScopeLines =
          position.line >= scopeStart.line && position.line <= scopeEnd.line;
        const afterDeclaration =
          position.line > declaredAt.line ||
          (position.line === declaredAt.line && position.character >= declaredAt.character);
        return withinScopeLines && afterDeclaration;
      },
    )
    .sort((left, right) => {
      if (left.topLevel !== right.topLevel) return left.topLevel ? 1 : -1;
      if (left.scopeStartLine !== right.scopeStartLine) {
        return right.scopeStartLine - left.scopeStartLine;
      }
      if (left.scopeStartCharacter !== right.scopeStartCharacter) {
        return right.scopeStartCharacter - left.scopeStartCharacter;
      }
      if (left.line !== right.line) return right.line - left.line;
      return right.character - left.character;
    })[0];
}

function procedureReceiverType(type: string): string {
  const match = type.match(/^proc\(\s*(?:(?:class|ref)\s+)?([A-Za-z_][A-Za-z0-9_]*)/);
  return normalizedType(match?.[1] ?? "");
}

function splitProcedureArguments(type: string): string[] {
  const open = type.indexOf("(");
  if (open < 0) return [];
  let depth = 0;
  let current = "";
  const result: string[] = [];
  for (let index = open + 1; index < type.length; index++) {
    const character = type[index]!;
    if (character === "(" || character === "[" || character === "{") depth++;
    if (character === ")" && depth === 0) {
      if (current.trim()) result.push(current.trim());
      break;
    }
    if (character === ")" || character === "]" || character === "}") depth--;
    if (character === "," && depth === 0) {
      result.push(current.trim());
      current = "";
    } else {
      current += character;
    }
  }
  return result;
}

function lexicalTokens(text: string): {
  line: number;
  character: number;
  length: number;
  type: SemanticTokenType;
}[] {
  const result: {
    line: number;
    character: number;
    length: number;
    type: SemanticTokenType;
  }[] = [];
  const lines = text.split(/\r?\n/);
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex]!;
    let index = 0;
    while (index < line.length) {
      if (line[index] === "/" && line[index + 1] === "/") {
        result.push({
          line: lineIndex,
          character: index,
          length: line.length - index,
          type: "comment",
        });
        break;
      }
      if (line[index] === '"' || line[index] === "`") {
        const quote = line[index]!;
        const start = index++;
        while (index < line.length) {
          if (line[index] === "\\") index += 2;
          else if (line[index++] === quote) break;
        }
        result.push({
          line: lineIndex,
          character: start,
          length: index - start,
          type: "string",
        });
        continue;
      }
      if (/[0-9]/.test(line[index]!)) {
        const start = index++;
        while (index < line.length && /[A-Za-z0-9_.]/.test(line[index]!)) index++;
        result.push({
          line: lineIndex,
          character: start,
          length: index - start,
          type: "number",
        });
        continue;
      }
      if (/[A-Za-z_#]/.test(line[index]!)) {
        const start = index++;
        while (index < line.length && /[A-Za-z0-9_]/.test(line[index]!)) index++;
        const word = line.slice(start, index).replace(/^#/, "");
        if (keywords.has(word) || line[start] === "#") {
          result.push({
            line: lineIndex,
            character: start,
            length: index - start,
            type: "keyword",
          });
        } else if (builtinTypes.has(word)) {
          result.push({
            line: lineIndex,
            character: start,
            length: index - start,
            type: "type",
          });
        }
        continue;
      }
      index++;
    }
  }
  return result;
}

function semanticKind(declaration: AnalysisDeclaration | undefined): SemanticTokenType {
  switch (declaration?.kind) {
    case "function":
    case "method":
      return "function";
    case "class":
    case "struct":
    case "enum":
      return "type";
    case "field":
      return "property";
    default:
      return "variable";
  }
}

documents.onDidOpen(async ({ document }) => {
  scheduleAnalysis(await projectRootForFile(URI.parse(document.uri).fsPath), 0);
});
documents.onDidChangeContent(async ({ document }) => {
  scheduleAnalysis(await projectRootForFile(URI.parse(document.uri).fsPath));
});
documents.onDidClose(async ({ document }) => {
  scheduleAnalysis(await projectRootForFile(URI.parse(document.uri).fsPath), 0);
});

connection.onInitialize((params: InitializeParams): InitializeResult => {
  workspaceFolders = (params.workspaceFolders ?? [])
    .map((folder) => URI.parse(folder.uri).fsPath)
    .filter(Boolean);
  const options = params.initializationOptions as
    | { compilerPath?: string; analysisDebounceMs?: number }
    | undefined;
  configuredCompilerPath = options?.compilerPath;
  supportsDynamicConfiguration =
    params.capabilities.workspace?.didChangeConfiguration?.dynamicRegistration === true;
  analysisDebounceMs = Math.max(100, Math.min(2000, options?.analysisDebounceMs ?? 300));
  analyzer = new CompilerAnalyzer(findNewestCompiler, {
    log: (message) => connection.console.log(message),
    error: (message) => connection.console.error(message),
  });

  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      definitionProvider: true,
      hoverProvider: true,
      referencesProvider: true,
      renameProvider: { prepareProvider: true },
      documentSymbolProvider: true,
      workspaceSymbolProvider: true,
      completionProvider: { triggerCharacters: [".", ":", '"'] },
      signatureHelpProvider: { triggerCharacters: ["(", ","] },
      semanticTokensProvider: {
        legend: semanticLegend,
        full: true,
        range: false,
      },
    },
  };
});

connection.onInitialized(async () => {
  if (supportsDynamicConfiguration) {
    try {
      await connection.client.register(DidChangeConfigurationNotification.type, undefined);
    } catch (error) {
      connection.console.warn(`[server] configuration registration was rejected: ${String(error)}`);
    }
  }
  connection.console.log(`[server] initialized with ${workspaceFolders.length} workspace(s)`);
  for (const root of await projectRootsForWorkspaces()) scheduleAnalysis(root, 0);
});

connection.onDidChangeConfiguration(async (params) => {
  const settings = params.settings as
    | {
        csl?: {
          compiler?: { path?: string };
          analysis?: { debounceMs?: number };
        };
        "csl.compiler"?: { path?: string };
        "csl.analysis"?: { debounceMs?: number };
      }
    | undefined;
  const nextPath = settings?.csl?.compiler?.path ?? settings?.["csl.compiler"]?.path;
  const nextDebounce =
    settings?.csl?.analysis?.debounceMs ?? settings?.["csl.analysis"]?.debounceMs;
  const pathChanged = nextPath !== undefined && nextPath !== configuredCompilerPath;
  const debounceChanged = nextDebounce !== undefined && nextDebounce !== analysisDebounceMs;
  if (!pathChanged && !debounceChanged) return;
  if (pathChanged) {
    configuredCompilerPath = nextPath;
    cachedCompilerPath = null;
    lastCompilerCheck = 0;
    lastAnalyzerFailure = "";
  }
  if (nextDebounce !== undefined) {
    analysisDebounceMs = Math.max(100, Math.min(2000, nextDebounce));
  }
  for (const root of await projectRootsForWorkspaces()) scheduleAnalysis(root, 0);
});

connection.onDidChangeWatchedFiles(async () => {
  for (const root of await projectRootsForWorkspaces()) scheduleAnalysis(root, 0);
});

connection.onDefinition(
  async (params: TextDocumentPositionParams): Promise<Definition> => {
    const file = URI.parse(params.textDocument.uri).fsPath;
    const document = documents.get(params.textDocument.uri);
    const importHit = document && importPathAt(document.getText(), params.position);
    if (importHit) return importDefinitions(file, importHit.raw);

    const snapshot = await ensureSnapshot(file);
    if (!snapshot) return [];
    const occurrence = occurrenceAt(snapshot, file, params.position);
    const declarations = declarationMap(snapshot);
    const target =
      (occurrence && declarations.get(occurrence.target)) ??
      declarationAt(snapshot, file, params.position);
    if (!target?.file) return [];
    return Location.create(URI.file(target.file).toString(), declarationRange(target));
  },
);

connection.onHover(async (params: TextDocumentPositionParams): Promise<Hover | null> => {
  const file = URI.parse(params.textDocument.uri).fsPath;
  const document = documents.get(params.textDocument.uri);
  const importHit = document && importPathAt(document.getText(), params.position);
  if (importHit) {
    return {
      range: importHit.range,
      contents: { kind: "markdown", value: `**import folder** \`${importHit.raw}\`` },
    };
  }

  const snapshot = await ensureSnapshot(file);
  if (!snapshot) return null;
  const occurrence = occurrenceAt(snapshot, file, params.position);
  const target =
    (occurrence && declarationMap(snapshot).get(occurrence.target)) ??
    declarationAt(snapshot, file, params.position);
  if (!occurrence && !target) return null;

  const range = occurrence ? occurrenceRange(occurrence) : declarationRange(target!);
  const detail = target
    ? await hoverDeclarationDetail(target)
    : `${occurrence!.name}: ${occurrence!.type || "unknown"}`;
  const container = target?.container ? `\n\nDeclared in \`${target.container}\`.` : "";
  return {
    range,
    contents: { kind: "markdown", value: `\`\`\`csl\n${detail}\n\`\`\`${container}` },
  };
});

connection.onReferences(async (params: ReferenceParams): Promise<Location[]> => {
  const file = URI.parse(params.textDocument.uri).fsPath;
  const snapshot = await ensureSnapshot(file);
  if (!snapshot) return [];
  const declarations = declarationMap(snapshot);
  const selectedOccurrence = occurrenceAt(snapshot, file, params.position);
  const selected =
    (selectedOccurrence && declarations.get(selectedOccurrence.target)) ??
    declarationAt(snapshot, file, params.position);
  if (!selected) return [];
  const canonical = canonicalDeclaration(selected);
  const locations: Location[] = [];
  for (const occurrence of snapshot.occurrences) {
    const target = declarations.get(occurrence.target);
    if (target && canonicalDeclaration(target) === canonical) {
      locations.push(Location.create(URI.file(occurrence.file).toString(), occurrenceRange(occurrence)));
    }
  }
  if (params.context.includeDeclaration) {
    locations.push(Location.create(URI.file(selected.file).toString(), declarationRange(selected)));
  }
  return locations;
});

connection.onPrepareRename(
  async (params: PrepareRenameParams): Promise<Range | { range: Range; placeholder: string } | null> => {
    const file = URI.parse(params.textDocument.uri).fsPath;
    const snapshot = await ensureSnapshot(file);
    if (!snapshot) return null;
    const occurrence = occurrenceAt(snapshot, file, params.position);
    const declaration = declarationAt(snapshot, file, params.position);
    const target = occurrence ? declarationMap(snapshot).get(occurrence.target) : declaration;
    if (!target || !isInside(target.file, snapshot.projectRoot)) return null;
    if (occurrence) return { range: occurrenceRange(occurrence), placeholder: occurrence.name };
    if (declaration) return { range: declarationRange(declaration), placeholder: declaration.name };
    return null;
  },
);

connection.onRenameRequest(async (params: RenameParams): Promise<WorkspaceEdit | null> => {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(params.newName)) return null;
  const file = URI.parse(params.textDocument.uri).fsPath;
  const snapshot = await ensureSnapshot(file);
  if (!snapshot) return null;
  const declarations = declarationMap(snapshot);
  const selectedOccurrence = occurrenceAt(snapshot, file, params.position);
  const selected =
    (selectedOccurrence && declarations.get(selectedOccurrence.target)) ??
    declarationAt(snapshot, file, params.position);
  if (!selected) return null;
  if (!isInside(selected.file, snapshot.projectRoot)) return null;
  const canonical = canonicalDeclaration(selected);
  const changes: NonNullable<WorkspaceEdit["changes"]> = {};
  const add = (targetFile: string, range: Range) => {
    if (!isInside(targetFile, snapshot.projectRoot)) return;
    const uri = URI.file(targetFile).toString();
    (changes[uri] ??= []).push({ range, newText: params.newName });
  };
  add(selected.file, declarationRange(selected));
  for (const occurrence of snapshot.occurrences) {
    const target = declarations.get(occurrence.target);
    if (target && canonicalDeclaration(target) === canonical) {
      const range = occurrenceRange(occurrence);
      if (pathKey(occurrence.file) === pathKey(selected.file) &&
          range.start.line === declarationRange(selected).start.line &&
          range.start.character === declarationRange(selected).start.character) {
        continue;
      }
      add(occurrence.file, range);
    }
  }
  return { changes };
});

connection.onCompletion(async (params: CompletionParams): Promise<CompletionItem[]> => {
  const document = documents.get(params.textDocument.uri);
  if (!document) return [];
  const file = URI.parse(document.uri).fsPath;
  const snapshot = await ensureSnapshot(file);
  const context = completionContext(document.getText(), params.position);
  const prefix = context.prefix.toLowerCase();
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  const add = (label: string, kind: CompletionItemKind, detail: string, rank: string) => {
    if (prefix && !label.toLowerCase().startsWith(prefix)) return;
    const key = `${label}:${kind}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push({
      label,
      kind,
      detail,
      sortText: `${rank}_${label.toLowerCase()}`,
      textEdit: { range: context.range, newText: label },
    });
  };

  if (!context.receiver) {
    for (const keyword of keywords) add(keyword, CompletionItemKind.Keyword, "keyword", "a");
    for (const type of builtinTypes) add(type, CompletionItemKind.TypeParameter, "builtin type", "a");
  }
  if (!snapshot) return items;

  let declarations = snapshot.declarations;
  if (context.receiver) {
    const receiverOccurrence = occurrenceAt(snapshot, file, context.receiver.position);
    const receiverDeclaration = receiverOccurrence
      ? declarationMap(snapshot).get(receiverOccurrence.target)
      : visibleDeclarationNamedAt(
          snapshot,
          context.receiver.name,
          file,
          context.receiver.position,
        );
    const receiverType = normalizedType(
      receiverOccurrence?.type ?? receiverDeclaration?.type ?? "",
    );
    if (!receiverType) return items;
    declarations = declarations.filter(
      (declaration) =>
        normalizedType(declaration.container) === receiverType ||
        procedureReceiverType(declaration.type) === receiverType,
    );
  } else {
    declarations = declarations.filter(
      (declaration) => declarationVisibleAt(declaration, file, params.position),
    );
  }

  for (const declaration of declarations) {
    add(
      declaration.name,
      completionKind(declaration.kind),
      declarationDetail(declaration),
      "b",
    );
  }
  return items.slice(0, 300);
});

connection.onSignatureHelp(
  async (params: SignatureHelpParams): Promise<SignatureHelp | null> => {
    const document = documents.get(params.textDocument.uri);
    if (!document) return null;
    const line = document.getText().split(/\r?\n/)[params.position.line] ?? "";
    const before = line.slice(0, params.position.character);
    const match = before.match(/([A-Za-z_][A-Za-z0-9_]*)\s*\([^()]*$/);
    if (!match) return null;
    const name = match[1]!;
    const file = URI.parse(document.uri).fsPath;
    const snapshot = await ensureSnapshot(file);
    if (!snapshot) return null;
    const matches = snapshot.declarations.filter(
      (declaration) => declaration.name === name && declaration.kind === "function",
    );
    if (matches.length === 0) return null;
    const activeParameter = Math.max(0, (before.match(/,/g) ?? []).length);
    return {
      activeSignature: 0,
      activeParameter,
      signatures: matches.map((declaration) => ({
        label: declarationDetail(declaration),
        parameters: splitProcedureArguments(declaration.type).map((label) => ({ label })),
      })),
    };
  },
);

connection.onDocumentSymbol(async (params: DocumentSymbolParams): Promise<SymbolInformation[]> => {
  const file = URI.parse(params.textDocument.uri).fsPath;
  const snapshot = await ensureSnapshot(file);
  if (!snapshot) return [];
  const seen = new Set<string>();
  return snapshot.declarations
    .filter(
      (declaration) =>
        declaration.sourceBacked && pathKey(declaration.file) === pathKey(file),
    )
    .filter((declaration) => {
      const key = canonicalDeclaration(declaration);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((declaration) => ({
      name: declaration.name,
      kind: symbolKind(declaration.kind),
      location: Location.create(URI.file(declaration.file).toString(), declarationRange(declaration)),
      containerName: declaration.container || undefined,
    }));
});

connection.onWorkspaceSymbol(
  async (params: WorkspaceSymbolParams): Promise<SymbolInformation[]> => {
    // Agent clients commonly issue workspace-symbol immediately after
    // initialization. The scheduled warm-up runs on a timer, so without this
    // guard the first request can race it and incorrectly return no symbols.
    const roots = await projectRootsForWorkspaces();
    await Promise.all(
      roots.map(async (root) => {
        if (!semanticSnapshots.has(pathKey(root))) await analyzeRoot(root);
      }),
    );
    const query = params.query.toLowerCase();
    const result: SymbolInformation[] = [];
    const seen = new Set<string>();
    for (const snapshot of semanticSnapshots.values()) {
      for (const declaration of snapshot.declarations) {
        const qualifiedQuery = query.includes(".");
        // The compiler emits non-source-backed member projections for inherited
        // fields and methods. Use those only for qualified searches such as
        // Player.entity; their coordinates still point at the real base
        // declaration. Including them in broad searches would flood results
        // with one projection per derived type.
        if (!declaration.sourceBacked && !qualifiedQuery) continue;
        // An empty query is commonly used to enumerate a workspace, so keep it
        // compact. A targeted query should also discover fields and methods;
        // those are the symbols an agent needs most often when following state
        // through a component class.
        if (!query && !declaration.topLevel) continue;
        const name = declaration.name.toLowerCase();
        const containerName = normalizedType(declaration.container);
        if (query) {
          if (qualifiedQuery) {
            const separator = query.lastIndexOf(".");
            const requestedContainer = query.slice(0, separator);
            const requestedMember = query.slice(separator + 1);
            if (
              containerName.toLowerCase() !== requestedContainer ||
              !name.includes(requestedMember)
            ) {
              continue;
            }
          } else if (!name.includes(query)) {
            continue;
          }
        }
        const key = canonicalDeclaration(declaration);
        if (seen.has(key)) continue;
        seen.add(key);
        result.push({
          name: declaration.name,
          kind: symbolKind(declaration.kind),
          location: Location.create(
            URI.file(declaration.file).toString(),
            declarationRange(declaration),
          ),
          containerName: containerName || undefined,
        });
      }
    }
    const memberQuery = query.includes(".") ? query.slice(query.lastIndexOf(".") + 1) : query;
    const rank = (symbol: SymbolInformation): number => {
      const name = symbol.name.toLowerCase();
      if (name === memberQuery) return 0;
      if (name.startsWith(memberQuery)) return 1;
      return 2;
    };
    return result.sort(
      (left, right) =>
        rank(left) - rank(right) ||
        left.name.localeCompare(right.name) ||
        (left.containerName ?? "").localeCompare(right.containerName ?? ""),
    );
  },
);

connection.languages.semanticTokens.on(async (params): Promise<SemanticTokens> => {
  const document = documents.get(params.textDocument.uri);
  if (!document) return { data: [] };
  const file = URI.parse(document.uri).fsPath;
  const snapshot = await ensureSnapshot(file);
  const tokens = new Map<
    string,
    { line: number; character: number; length: number; type: SemanticTokenType }
  >();
  for (const token of lexicalTokens(document.getText())) {
    tokens.set(`${token.line}:${token.character}:${token.length}`, token);
  }

  if (snapshot) {
    const declarations = declarationMap(snapshot);
    for (const occurrence of snapshot.occurrences) {
      if (pathKey(occurrence.file) !== pathKey(file)) continue;
      const range = occurrenceRange(occurrence);
      const token = {
        line: range.start.line,
        character: range.start.character,
        length: range.end.character - range.start.character,
        type: semanticKind(declarations.get(occurrence.target)),
      };
      tokens.set(`${token.line}:${token.character}:${token.length}`, token);
    }
    for (const declaration of snapshot.declarations) {
      if (!declaration.sourceBacked || pathKey(declaration.file) !== pathKey(file)) continue;
      const range = declarationRange(declaration);
      const token = {
        line: range.start.line,
        character: range.start.character,
        length: range.end.character - range.start.character,
        type: semanticKind(declaration),
      };
      tokens.set(`${token.line}:${token.character}:${token.length}`, token);
    }
  }

  const builder = new SemanticTokensBuilder();
  const typeIndexes = new Map(semanticLegend.tokenTypes.map((type, index) => [type, index]));
  for (const token of [...tokens.values()].sort(
    (a, b) => a.line - b.line || a.character - b.character || a.length - b.length,
  )) {
    if (token.length > 0) {
      builder.push(token.line, token.character, token.length, typeIndexes.get(token.type)!, 0);
    }
  }
  return builder.build();
});

connection.onShutdown(async () => {
  for (const timer of analysisTimers.values()) clearTimeout(timer);
  await analyzer?.dispose();
});

connection.console.log("[server] starting compiler-backed CSL language server");
documents.listen(connection);
connection.listen();
