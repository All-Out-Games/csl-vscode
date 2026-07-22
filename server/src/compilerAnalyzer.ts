import * as childProcess from "child_process";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import fg from "fast-glob";
import { compilerResourcesDirectory } from "./compilerDiscovery";

export type AnalysisSeverity = "error" | "warning" | "information" | "hint";

export type AnalysisDiagnostic = {
  severity: AnalysisSeverity;
  file: string;
  line: number;
  character: number;
  message: string;
};

export type AnalysisDeclaration = {
  id: number;
  name: string;
  kind: string;
  file: string;
  line: number;
  character: number;
  endCharacter: number;
  type: string;
  container: string;
  topLevel: boolean;
  sourceBacked: boolean;
  scopeStartLine: number;
  scopeStartCharacter: number;
  scopeEndLine: number;
  scopeEndCharacter: number;
};

export type AnalysisOccurrence = {
  name: string;
  file: string;
  line: number;
  character: number;
  endCharacter: number;
  target: number;
  type: string;
};

export type AnalysisSnapshot = {
  schema: 2;
  success: boolean;
  diagnostics: AnalysisDiagnostic[];
  declarations: AnalysisDeclaration[];
  occurrences: AnalysisOccurrence[];
  projectRoot: string;
  generation: number;
};

export type OpenDocument = {
  file: string;
  text: string;
};

type Logger = {
  log(message: string): void;
  error(message: string): void;
};

type ShadowProject = {
  sourceRoot: string;
  shadowRoot: string;
};

function normalize(value: string): string {
  return path.resolve(value);
}

function isInside(file: string, root: string): boolean {
  const relative = path.relative(root, file);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function mapShadowPath(file: string, project: ShadowProject): string {
  if (!isInside(file, project.shadowRoot)) return normalize(file);
  return normalize(path.join(project.sourceRoot, path.relative(project.shadowRoot, file)));
}

function mapCompilerPath(file: string, project: ShadowProject, compiler: string): string {
  const projectPath = mapShadowPath(file, project);
  if (projectPath !== normalize(file)) return projectPath;

  // The compiler records core declarations relative to its working directory, producing a
  // synthetic <client>/csl/core path. Map that path onto the real platform resource directory.
  const syntheticCore = normalize(path.join(path.dirname(compiler), "csl", "core"));
  if (!isInside(projectPath, syntheticCore)) return projectPath;
  return normalize(
    path.join(
      compilerResourcesDirectory(compiler),
      "csl",
      "core",
      path.relative(syntheticCore, projectPath),
    ),
  );
}

export class CompilerAnalyzer {
  private readonly projects = new Map<string, ShadowProject>();
  private generation = 0;
  private readonly running = new Map<string, childProcess.ChildProcess>();

  constructor(
    private readonly compilerPath: () => Promise<string | null>,
    private readonly logger: Logger,
  ) {}

  async analyze(sourceRoot: string, openDocuments: OpenDocument[]): Promise<AnalysisSnapshot> {
    const root = normalize(sourceRoot);
    const project = await this.getOrCreateProject(root);
    await this.syncShadowProject(project, openDocuments);

    const compiler = await this.compilerPath();
    if (!compiler) {
      throw new Error("No compiler with CSL analysis support was found.");
    }

    const projectKey = process.platform === "win32" ? root.toLowerCase() : root;
    const previous = this.running.get(projectKey);
    if (previous && previous.exitCode === null) {
      previous.kill();
    }

    const generation = ++this.generation;
    const started = Date.now();
    const raw = await new Promise<string>((resolve, reject) => {
      const compilerProcess = childProcess.spawn(
        compiler,
        ["-gui", "-csl", project.shadowRoot, "-csl_analysis_json"],
        {
          cwd: path.dirname(compiler),
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      this.running.set(projectKey, compilerProcess);

      let stdout = "";
      let stderr = "";
      compilerProcess.stdout?.setEncoding("utf8");
      compilerProcess.stderr?.setEncoding("utf8");
      compilerProcess.stdout?.on("data", (chunk: string) => {
        stdout += chunk;
      });
      compilerProcess.stderr?.on("data", (chunk: string) => {
        stderr += chunk;
      });
      compilerProcess.on("error", reject);
      compilerProcess.on("close", (code, signal) => {
        if (this.running.get(projectKey) === compilerProcess) {
          this.running.delete(projectKey);
        }
        if (signal) {
          reject(new Error(`CSL analyzer was terminated (${signal}).`));
          return;
        }

        const jsonStart = stdout.indexOf('{"schema":');
        if (jsonStart < 0) {
          const detail = (stderr || stdout).trim().slice(0, 2000);
          reject(
            new Error(
              `Compiler does not provide CSL semantic analysis or failed before producing it (exit ${code}).` +
                (detail ? ` ${detail}` : ""),
            ),
          );
          return;
        }
        resolve(stdout.slice(jsonStart).trim());
      });
    });

    const parsed = JSON.parse(raw) as Omit<AnalysisSnapshot, "projectRoot" | "generation">;
    if (parsed.schema !== 2) {
      throw new Error(`Unsupported compiler analysis schema: ${String(parsed.schema)}`);
    }

    for (const diagnostic of parsed.diagnostics) {
      diagnostic.file = mapCompilerPath(diagnostic.file, project, compiler);
    }
    for (const declaration of parsed.declarations) {
      declaration.file = mapCompilerPath(declaration.file, project, compiler);
    }
    for (const occurrence of parsed.occurrences) {
      occurrence.file = mapCompilerPath(occurrence.file, project, compiler);
    }

    this.logger.log(
      `[analyzer] generation ${generation}: ${parsed.declarations.length} declarations, ` +
        `${parsed.occurrences.length} occurrences, ${parsed.diagnostics.length} diagnostics ` +
        `in ${Date.now() - started}ms`,
    );
    return { ...parsed, projectRoot: root, generation };
  }

  async dispose(): Promise<void> {
    for (const process of this.running.values()) {
      if (process.exitCode === null) process.kill();
    }
    this.running.clear();
    const roots = [...this.projects.values()].map((project) => project.shadowRoot);
    this.projects.clear();
    await Promise.all(roots.map((root) => fs.rm(root, { recursive: true, force: true })));
  }

  private async getOrCreateProject(sourceRoot: string): Promise<ShadowProject> {
    const key = process.platform === "win32" ? sourceRoot.toLowerCase() : sourceRoot;
    const existing = this.projects.get(key);
    if (existing) return existing;

    const shadowRoot = await fs.mkdtemp(path.join(os.tmpdir(), "csl-lsp-"));
    const project = { sourceRoot, shadowRoot };
    this.projects.set(key, project);
    this.logger.log(`[analyzer] shadow project: ${sourceRoot} -> ${shadowRoot}`);
    return project;
  }

  private async syncShadowProject(
    project: ShadowProject,
    openDocuments: OpenDocument[],
  ): Promise<void> {
    const diskFiles = await fg("**/*.csl", {
      cwd: project.sourceRoot,
      absolute: true,
      dot: false,
      onlyFiles: true,
      unique: true,
    });
    const wanted = new Set<string>();

    for (const source of diskFiles) {
      const relative = path.relative(project.sourceRoot, source);
      wanted.add(relative.toLowerCase());
      const destination = path.join(project.shadowRoot, relative);
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.copyFile(source, destination);
    }

    for (const document of openDocuments) {
      const file = normalize(document.file);
      if (!isInside(file, project.sourceRoot)) continue;
      const relative = path.relative(project.sourceRoot, file);
      wanted.add(relative.toLowerCase());
      const destination = path.join(project.shadowRoot, relative);
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.writeFile(destination, document.text, "utf8");
    }

    const oldShadowFiles = await fg("**/*.csl", {
      cwd: project.shadowRoot,
      absolute: true,
      dot: false,
      onlyFiles: true,
      unique: true,
    });
    for (const oldFile of oldShadowFiles) {
      const relative = path.relative(project.shadowRoot, oldFile);
      if (!wanted.has(relative.toLowerCase())) {
        await fs.rm(oldFile, { force: true });
      }
    }
  }
}
