import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const packagePath = path.join(
  root,
  `${manifest.name}-universal-${manifest.version}.vsix`,
);

if (!existsSync(packagePath)) {
  console.error(`Release artifact not found: ${packagePath}`);
  console.error("Run npm run package and validate that artifact before publishing.");
  process.exit(1);
}

const vsce = path.join(root, "node_modules", "@vscode", "vsce", "vsce");
const result = spawnSync(process.execPath, [vsce, "publish", "--packagePath", packagePath], {
  cwd: root,
  env: process.env,
  stdio: "inherit",
  shell: false,
});

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
