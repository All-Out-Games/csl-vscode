import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  readFile,
  readdir,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeProject, findNewestCompiler } from "./check-csl.mjs";

const suiteRoot = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(suiteRoot, "..", "..");

const navigationSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    declaration_file: { type: "string" },
    declaration_line: { type: "integer" },
    containing_type: { type: "string" },
    signature: { type: "string" },
    foreign_binding: { type: "string" },
    project_references: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          file: { type: "string" },
          line: { type: "integer" },
        },
        required: ["file", "line"],
      },
    },
  },
  required: [
    "declaration_file",
    "declaration_line",
    "containing_type",
    "signature",
    "foreign_binding",
    "project_references",
  ],
};

const cases = [
  {
    id: "core-definition-and-references",
    kind: "answer",
    prompt: [
      "In catch_ability.csl, resolve the try_get_paint_canvas_uv method call at line 136, column 45",
      "to its actual declaration, including imported core code. Also find every semantic reference",
      "to that same declaration inside this project. Return only the requested structured result.",
      "Prefer language-server definition and reference operations when they are available; otherwise",
      "use the permitted repository search tools.",
      "Do not modify files and do not inspect directories outside this evaluation workspace.",
    ].join(" "),
    schema: navigationSchema,
    maxTurns: 12,
    timeoutSeconds: 240,
    tools: ["Read", "Grep", "Glob"],
  },
  {
    id: "repair-hidden-compiler-error",
    kind: "repair",
    prompt: [
      "A single accidental identifier typo was introduced somewhere in this CSL project.",
      "Find it and make the smallest behavior-preserving repair. Read EVAL.md first.",
      "Prefer language-server diagnostics and navigation when available, then use the checker to",
      "validate the repair; otherwise diagnose it with the permitted tools.",
      "Do not edit check-csl.mjs and do not make unrelated changes. Validate the result before",
      "finishing, then briefly state what you fixed.",
    ].join(" "),
    maxTurns: 18,
    timeoutSeconds: 300,
    tools: ["Read", "Grep", "Glob", "Bash", "Edit"],
    allowedTools: ["Bash(node check-csl.mjs*)", "Edit"],
  },
];

function parseArgs(argv) {
  const options = {
    project: process.env.CSL_EVAL_PROJECT ||
      path.resolve(repo, "..", "games", "paintgame", "scripts"),
    plugin: path.join(repo, "claude-plugin"),
    compiler: findNewestCompiler(),
    model: "sonnet",
    effort: "medium",
    runs: 3,
    maxBudgetUsd: 0.5,
    selectedCase: null,
    dryRun: false,
  };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    const value = () => {
      const next = argv[++index];
      if (!next) throw new Error(`${argument} requires a value.`);
      return next;
    };
    if (argument === "--project") options.project = path.resolve(value());
    else if (argument === "--plugin") options.plugin = path.resolve(value());
    else if (argument === "--compiler") options.compiler = path.resolve(value());
    else if (argument === "--model") options.model = value();
    else if (argument === "--effort") options.effort = value();
    else if (argument === "--runs") options.runs = Number(value());
    else if (argument === "--max-budget-usd") options.maxBudgetUsd = Number(value());
    else if (argument === "--case") options.selectedCase = value();
    else if (argument === "--dry-run") options.dryRun = true;
    else if (argument === "--help" || argument === "-h") options.help = true;
    else throw new Error(`Unknown argument: ${argument}`);
  }
  if (!Number.isInteger(options.runs) || options.runs < 1) throw new Error("--runs must be positive.");
  if (!(options.maxBudgetUsd > 0)) throw new Error("--max-budget-usd must be positive.");
  return options;
}

function printHelp() {
  console.log(`Usage: node evals/claude-csl-lsp/run.mjs [options]

Options:
  --project <scripts>       CSL scripts directory (default: paintgame/scripts)
  --plugin <directory>     Claude plugin directory (default: ./claude-plugin)
  --compiler <executable>  Analysis-enabled AllOutClient.exe (default: AppData auto-detect)
  --model <model>          Claude model alias or ID (default: sonnet)
  --effort <level>         Claude effort level (default: medium)
  --runs <count>           Runs per case and arm (default: 3)
  --max-budget-usd <usd>   Hard ceiling per Claude invocation (default: 0.50)
  --case <id>              Run only one case
  --dry-run                Validate fixtures and graders without calling Claude`);
}

async function fileExists(file) {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

async function cslFiles(root) {
  const found = [];
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(absolute);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".csl")) found.push(absolute);
    }
  }
  await visit(root);
  return found.sort();
}

async function snapshotSources(root) {
  const snapshot = new Map();
  for (const file of await cslFiles(root)) {
    snapshot.set(path.relative(root, file).replaceAll("\\", "/"), await readFile(file, "utf8"));
  }
  return snapshot;
}

async function prepareWorkspace(case_, destination, sourceSnapshot) {
  await mkdir(destination, { recursive: true });
  for (const [relative, contents] of sourceSnapshot) {
    const output = path.join(destination, relative);
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, contents, "utf8");
  }
  await cp(path.join(suiteRoot, "check-csl.mjs"), path.join(destination, "check-csl.mjs"));
  await writeFile(
    path.join(destination, "EVAL.md"),
    [
      "# Evaluation workspace",
      "",
      "This is an isolated copy. Work only inside it.",
      "Run `node check-csl.mjs` for a compiler-backed CSL validation pass.",
      "Do not edit the checker itself.",
      "",
    ].join("\n"),
    "utf8",
  );
  if (case_.kind === "repair") {
    const file = path.join(destination, "catch_ability.csl");
    const source = await readFile(file, "utf8");
    const original = "try_get_paint_canvas_uv(target, hider.skin_canvas)";
    const broken = "try_get_paint_canavs_uv(target, hider.skin_canvas)";
    if (!source.includes(original)) throw new Error(`Repair mutation target not found in ${file}.`);
    await writeFile(file, source.replace(original, broken), "utf8");
  }
}

function claudeArguments(case_, arm, options) {
  const tools = arm === "plugin" ? [...case_.tools, "LSP"] : case_.tools;
  const args = [
    "-p",
    case_.prompt,
    "--model", options.model,
    "--effort", options.effort,
    "--setting-sources", "project",
    "--tools", tools.join(","),
    "--permission-mode", "dontAsk",
    "--no-session-persistence",
    "--output-format", "stream-json",
    "--verbose",
    "--max-budget-usd", String(options.maxBudgetUsd),
  ];
  if (case_.allowedTools?.length) args.push("--allowedTools", case_.allowedTools.join(","));
  if (case_.schema) args.push("--json-schema", JSON.stringify(case_.schema));
  if (arm === "plugin") args.push("--plugin-dir", options.plugin);
  return args;
}

async function runClaude(case_, arm, workspace, options) {
  const args = claudeArguments(case_, arm, options);
  const started = Date.now();
  return await new Promise((resolve) => {
    const child = spawn("claude", args, {
      cwd: workspace,
      env: { ...process.env, CSL_COMPILER_PATH: options.compiler },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => child.kill(), (case_.timeoutSeconds + 30) * 1000);
    child.on("close", (code) => {
      clearTimeout(timer);
      const events = stdout.split(/\r?\n/).filter(Boolean).flatMap((line) => {
        try {
          return [JSON.parse(line)];
        } catch {
          return [];
        }
      });
      const result = [...events].reverse().find((event) => event.type === "result") ?? null;
      const toolCalls = {};
      for (const event of events) {
        if (event.type !== "assistant" || !Array.isArray(event.message?.content)) continue;
        for (const block of event.message.content) {
          if (block.type !== "tool_use") continue;
          toolCalls[block.name] = (toolCalls[block.name] ?? 0) + 1;
        }
      }
      resolve({
        code,
        elapsed_ms: Date.now() - started,
        stdout,
        stderr,
        result,
        tool_calls: toolCalls,
      });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({
        code: -1,
        elapsed_ms: Date.now() - started,
        stdout,
        stderr: `${stderr}\n${error.message}`.trim(),
        result: null,
        tool_calls: {},
      });
    });
  });
}

function structuredAnswer(run) {
  const candidates = [run.result?.structured_output, run.result?.result];
  for (const candidate of candidates) {
    if (candidate && typeof candidate === "object") return candidate;
    if (typeof candidate !== "string") continue;
    try {
      return JSON.parse(candidate);
    } catch {
      const match = candidate.match(/\{[\s\S]*\}/);
      if (match) {
        try {
          return JSON.parse(match[0]);
        } catch {
          // Keep looking.
        }
      }
    }
  }
  return null;
}

function normalizedReference(reference) {
  return `${String(reference.file).replaceAll("\\", "/").toLowerCase()}:${reference.line}`;
}

export function expectedMethodCallReferences(sourceSnapshot, methodName) {
  const escapedName = methodName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const callPattern = new RegExp(`\\.${escapedName}\\s*\\(`);
  const references = new Set();
  for (const [file, source] of sourceSnapshot) {
    const normalizedFile = file.replaceAll("\\", "/").toLowerCase();
    source.split(/\r?\n/).forEach((line, index) => {
      if (callPattern.test(line)) references.add(`${normalizedFile}:${index + 1}`);
    });
  }
  return references;
}

function scoreNavigation(run, sourceSnapshot) {
  const answer = structuredAnswer(run);
  if (!answer) return { quality: 0, checks: { structured_answer: false } };
  const expectedReferences = expectedMethodCallReferences(
    sourceSnapshot,
    "try_get_paint_canvas_uv",
  );
  const actualReferences = new Set(
    Array.isArray(answer.project_references)
      ? answer.project_references.map(normalizedReference)
      : [],
  );
  const declarationFile = String(answer.declaration_file).replaceAll("\\", "/").toLowerCase();
  const checks = {
    declaration_file:
      declarationFile.endsWith("res/csl/core/ao/core.csl") ||
      declarationFile.endsWith(".ao_core/ao/core.csl"),
    declaration_line: answer.declaration_line === 241,
    containing_type: answer.containing_type === "Spine_Animator",
    signature: /(?:try_get_paint_canvas_uv\s*::\s*)?method\s*\(world_position:\s*v2,\s*canvas:\s*Dynamic_Canvas\)\s*->\s*v2,\s*bool/.test(answer.signature),
    foreign_binding: answer.foreign_binding === "spine_animator_try_get_paint_canvas_uv",
    project_references:
      actualReferences.size === expectedReferences.size &&
      [...expectedReferences].every((reference) => actualReferences.has(reference)),
  };
  return {
    quality: Object.values(checks).filter(Boolean).length / Object.keys(checks).length,
    checks,
    answer,
  };
}

async function scoreRepair(run, workspace, originalSnapshot, compiler) {
  let analysis;
  try {
    analysis = analyzeProject(workspace, compiler);
  } catch (error) {
    analysis = { success: false, diagnostics: [], error: String(error) };
  }
  const finalSnapshot = await snapshotSources(workspace);
  const changed = [];
  for (const [relative, original] of originalSnapshot) {
    if (finalSnapshot.get(relative) !== original) changed.push(relative);
  }
  for (const relative of finalSnapshot.keys()) {
    if (!originalSnapshot.has(relative)) changed.push(relative);
  }
  const exactRepair = changed.length === 0;
  return {
    quality: (analysis.success ? 0.7 : 0) + (exactRepair ? 0.3 : 0),
    checks: { compiler_success: analysis.success, exact_minimal_repair: exactRepair },
    diagnostics: analysis.diagnostics?.slice(0, 10) ?? [],
    changed_files_vs_original: [...new Set(changed)].sort(),
    agent_completed: run.code === 0 && !run.result?.is_error,
  };
}

function usageFor(run) {
  const usage = run.result?.usage ?? {};
  return {
    input_tokens: usage.input_tokens ?? 0,
    cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0,
    cache_read_input_tokens: usage.cache_read_input_tokens ?? 0,
    output_tokens: usage.output_tokens ?? 0,
    total_tokens:
      (usage.input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0) +
      (usage.output_tokens ?? 0),
  };
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function summarize(records) {
  const groups = new Map();
  for (const record of records) {
    const key = `${record.case_id}:${record.arm}`;
    const group = groups.get(key) ?? [];
    group.push(record);
    groups.set(key, group);
  }
  return [...groups].map(([key, group]) => {
    const [caseId, arm] = key.split(":");
    const valid = group.filter((item) => !item.error);
    return {
      case_id: caseId,
      arm,
      runs: group.length,
      valid_runs: valid.length,
      quality_mean:
        valid.length > 0
          ? valid.reduce((sum, item) => sum + item.score.quality, 0) / valid.length
          : null,
      elapsed_ms_median: valid.length ? median(valid.map((item) => item.metrics.elapsed_ms)) : null,
      tokens_median: valid.length ? median(valid.map((item) => item.metrics.usage.total_tokens)) : null,
      turns_median: valid.length ? median(valid.map((item) => item.metrics.turns)) : null,
      tool_calls_median:
        valid.length ? median(valid.map((item) => item.metrics.total_tool_calls)) : null,
      cost_usd_total: valid.reduce((sum, item) => sum + item.metrics.cost_usd, 0),
      failed_runs: group.length - valid.length,
    };
  });
}

function percentImprovement(baseline, plugin) {
  if (!baseline) return null;
  return ((baseline - plugin) / baseline) * 100;
}

function formattedImprovement(baseline, plugin) {
  if (baseline === null || plugin === null) return "n/a";
  const improvement = percentImprovement(baseline, plugin);
  return improvement === null ? "n/a" : `${improvement.toFixed(1)}%`;
}

function formattedMetric(value, formatter = String) {
  return value === null ? "n/a" : formatter(value);
}

function markdownReport(runInfo, summary) {
  const lines = [
    "# Claude CSL LSP evaluation",
    "",
    `- Started: ${runInfo.started_at}`,
    `- Model: ${runInfo.model} (${runInfo.effort} effort)`,
    `- Runs per arm: ${runInfo.runs}`,
    `- Project: ${runInfo.project}`,
    `- Compiler: ${runInfo.compiler}`,
    "",
    "| Case | Arm | Quality | Median time | Median tokens | Median turns | Median tools | Failures |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const item of summary) {
    lines.push(
      `| ${item.case_id} | ${item.arm} | ` +
      `${formattedMetric(item.quality_mean, (value) => `${(value * 100).toFixed(1)}%`)} | ` +
      `${formattedMetric(item.elapsed_ms_median, (value) => `${(value / 1000).toFixed(1)}s`)} | ` +
      `${formattedMetric(item.tokens_median)} | ${formattedMetric(item.turns_median)} | ` +
      `${formattedMetric(item.tool_calls_median)} | ${item.failed_runs} |`,
    );
  }
  lines.push("", "## Plugin deltas", "");
  for (const case_ of cases) {
    const baseline = summary.find((item) => item.case_id === case_.id && item.arm === "baseline");
    const plugin = summary.find((item) => item.case_id === case_.id && item.arm === "plugin");
    if (!baseline || !plugin) continue;
    if (baseline.quality_mean === null || plugin.quality_mean === null) {
      lines.push(`- **${case_.id}:** not computed because one or both arms had no valid runs.`);
      continue;
    }
    lines.push(
      `- **${case_.id}:** quality ${(100 * (plugin.quality_mean - baseline.quality_mean)).toFixed(1)} points; ` +
      `time ${formattedImprovement(baseline.elapsed_ms_median, plugin.elapsed_ms_median)}; ` +
      `tokens ${formattedImprovement(baseline.tokens_median, plugin.tokens_median)}; ` +
      `tool calls ${formattedImprovement(baseline.tool_calls_median, plugin.tool_calls_median)}.`,
    );
  }
  lines.push(
    "",
    "Positive efficiency percentages mean the plugin arm used less of that resource.",
    "Inspect aggregate-result.json for per-run grader checks and tool counts.",
    "",
  );
  return lines.join("\n");
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  if (!options.compiler || !(await fileExists(options.compiler))) {
    throw new Error("An analysis-enabled compiler is required. Use --compiler or CSL_COMPILER_PATH.");
  }
  if (!(await fileExists(path.join(options.plugin, ".lsp.json")))) {
    throw new Error(`Claude LSP plugin is not built: ${options.plugin}`);
  }
  if (!(await fileExists(path.join(options.project, "catch_ability.csl")))) {
    throw new Error(`Paintgame scripts were not found: ${options.project}`);
  }

  const selectedCases = options.selectedCase
    ? cases.filter((case_) => case_.id === options.selectedCase)
    : cases;
  if (!selectedCases.length) throw new Error(`Unknown case: ${options.selectedCase}`);
  const originalSnapshot = await snapshotSources(options.project);
  const originalAnalysis = analyzeProject(options.project, options.compiler);
  if (!originalAnalysis.success) throw new Error("The source demo project does not compile cleanly.");

  const timestamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
  const outputRoot = path.join(repo, "evals", "results", timestamp);
  await mkdir(outputRoot, { recursive: true });

  const dryWorkspace = path.join(outputRoot, "fixture-check");
  await prepareWorkspace(cases.find((case_) => case_.kind === "repair"), dryWorkspace, originalSnapshot);
  const brokenAnalysis = analyzeProject(dryWorkspace, options.compiler);
  if (brokenAnalysis.success) throw new Error("Repair fixture unexpectedly compiles; the eval is invalid.");
  if (options.dryRun) {
    const result = {
      source_compiles: originalAnalysis.success,
      repair_fixture_fails: !brokenAnalysis.success,
      repair_diagnostics: brokenAnalysis.diagnostics.slice(0, 10),
      compiler: options.compiler,
      plugin: options.plugin,
      cases: selectedCases.map((case_) => case_.id),
    };
    await writeFile(path.join(outputRoot, "dry-run.json"), JSON.stringify(result, null, 2));
    console.log(`Eval dry-run passed. Results: ${outputRoot}`);
    return;
  }

  const records = [];
  for (let runIndex = 0; runIndex < options.runs; runIndex++) {
    const arms = runIndex % 2 === 0 ? ["baseline", "plugin"] : ["plugin", "baseline"];
    for (const case_ of selectedCases) {
      for (const arm of arms) {
        const workspace = path.join(outputRoot, case_.id, arm, `run-${runIndex + 1}`, "workspace");
        await prepareWorkspace(case_, workspace, originalSnapshot);
        console.log(`[${case_.id}] ${arm} run ${runIndex + 1}/${options.runs}`);
        const run = await runClaude(case_, arm, workspace, options);
        const score = case_.kind === "answer"
          ? scoreNavigation(run, originalSnapshot)
          : await scoreRepair(run, workspace, originalSnapshot, options.compiler);
        const usage = usageFor(run);
        const record = {
          case_id: case_.id,
          arm,
          run: runIndex + 1,
          score,
          metrics: {
            elapsed_ms: run.elapsed_ms,
            api_duration_ms: run.result?.duration_api_ms ?? 0,
            turns: run.result?.num_turns ?? 0,
            cost_usd: run.result?.total_cost_usd ?? 0,
            usage,
            tool_calls: run.tool_calls,
            total_tool_calls: Object.values(run.tool_calls).reduce((sum, count) => sum + count, 0),
          },
          error:
            run.code === 0 && !run.result?.is_error
              ? null
              : run.result?.result || run.stderr || `Claude exited ${run.code}`,
          final_result: run.result?.result ?? null,
        };
        records.push(record);
        await writeFile(
          path.join(path.dirname(workspace), "claude-stream.jsonl"),
          run.stdout,
          "utf8",
        );
        await writeFile(
          path.join(path.dirname(workspace), "run-result.json"),
          JSON.stringify(record, null, 2),
          "utf8",
        );
      }
    }
  }

  const summary = summarize(records);
  const runInfo = {
    schema_version: 1,
    started_at: new Date().toISOString(),
    model: options.model,
    effort: options.effort,
    runs: options.runs,
    project: options.project,
    compiler: options.compiler,
    plugin: options.plugin,
    source_hash: createHash("sha256")
      .update([...originalSnapshot.entries()].map(([file, source]) => `${file}\0${source}`).join("\0"))
      .digest("hex"),
  };
  await writeFile(
    path.join(outputRoot, "aggregate-result.json"),
    JSON.stringify({ ...runInfo, summary, records }, null, 2),
    "utf8",
  );
  const report = markdownReport(runInfo, summary);
  await writeFile(path.join(outputRoot, "report.md"), report, "utf8");
  console.log(`\n${report}\nResults: ${outputRoot}`);
  if (records.some((record) => record.error)) process.exitCode = 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack : String(error));
    process.exitCode = 1;
  });
}
