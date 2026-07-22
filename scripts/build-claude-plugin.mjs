import { copyFile, mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceServer = path.join(repo, "dist", "server.js");
const pluginRoot = path.join(repo, "claude-plugin");
const pluginServer = path.join(pluginRoot, "server", "csl-language-server.cjs");

await stat(sourceServer).catch(() => {
  throw new Error("dist/server.js is missing. Run the production build first.");
});

const extension = JSON.parse(await readFile(path.join(repo, "package.json"), "utf8"));
const plugin = JSON.parse(
  await readFile(path.join(pluginRoot, ".claude-plugin", "plugin.json"), "utf8"),
);
if (extension.version !== plugin.version) {
  throw new Error(
    `Version mismatch: extension ${extension.version}, Claude plugin ${plugin.version}.`,
  );
}

await mkdir(path.dirname(pluginServer), { recursive: true });
await copyFile(sourceServer, pluginServer);
await copyFile(path.join(repo, "LICENSE"), path.join(pluginRoot, "LICENSE"));

console.log(`Built Claude Code plugin ${plugin.name}@${plugin.version}.`);
