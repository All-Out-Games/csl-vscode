import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pluginRoot = path.join(repo, "claude-plugin");
const errors = [];

const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
const extension = await readJson(path.join(repo, "package.json"));
const plugin = await readJson(path.join(pluginRoot, ".claude-plugin", "plugin.json"));
const lsp = await readJson(path.join(pluginRoot, ".lsp.json"));
const marketplace = await readJson(path.join(repo, ".claude-plugin", "marketplace.json"));
const entry = marketplace.plugins?.find((candidate) => candidate.name === plugin.name);
const serverConfig = lsp.csl;

function requireValue(condition, message) {
  if (!condition) errors.push(message);
}

requireValue(plugin.name === "csl-lsp", "Claude plugin name changed unexpectedly.");
requireValue(plugin.version === extension.version, "Claude and editor versions must match.");
requireValue(
  marketplace.metadata?.version === plugin.version,
  "Marketplace metadata and plugin versions must match.",
);
requireValue(entry?.version === plugin.version, "Marketplace and plugin versions must match.");
requireValue(entry?.source === "./claude-plugin", "Marketplace source must be ./claude-plugin.");
requireValue(entry?.strict === true, "Marketplace plugin loading must use strict mode.");
requireValue(serverConfig?.command === "node", "Claude LSP must launch through Node.js.");
requireValue(serverConfig?.transport === "stdio", "Claude LSP transport must be stdio.");
requireValue(
  serverConfig?.args?.[0] === "${CLAUDE_PLUGIN_ROOT}/server/csl-language-server.cjs",
  "Claude LSP must launch the bundled server from CLAUDE_PLUGIN_ROOT.",
);
requireValue(serverConfig?.args?.includes("--stdio"), "Claude LSP must pass --stdio.");
requireValue(
  serverConfig?.extensionToLanguage?.[".csl"] === "csl",
  "The .csl extension mapping is required.",
);
requireValue(
  !JSON.stringify(lsp).includes("AllOutClient.exe"),
  "Do not hard-code a compiler path in the Claude plugin.",
);

let sourceServer;
let pluginServer;
try {
  sourceServer = await readFile(path.join(repo, "dist", "server.js"));
  pluginServer = await readFile(path.join(pluginRoot, "server", "csl-language-server.cjs"));
  requireValue(sourceServer.equals(pluginServer), "Claude server bundle is stale.");
} catch {
  errors.push("Build the extension and Claude server bundles before validation.");
}

try {
  const rootLicense = await readFile(path.join(repo, "LICENSE"));
  const pluginLicense = await readFile(path.join(pluginRoot, "LICENSE"));
  requireValue(rootLicense.equals(pluginLicense), "Claude plugin LICENSE is stale.");
} catch {
  errors.push("Claude plugin LICENSE is missing.");
}

for (const file of [
  path.join(pluginRoot, "README.md"),
  path.join(pluginRoot, ".claude-plugin", "plugin.json"),
  path.join(pluginRoot, ".lsp.json"),
]) {
  try {
    requireValue((await stat(file)).size > 0, `${path.relative(repo, file)} must not be empty.`);
  } catch {
    errors.push(`${path.relative(repo, file)} is required.`);
  }
}

if (errors.length) {
  for (const error of errors) console.error(`- ${error}`);
  process.exitCode = 1;
} else {
  const sha256 = createHash("sha256").update(pluginServer).digest("hex");
  console.log(`${plugin.name}@${plugin.version} is ready (${sha256}).`);
}
