import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const stagingRoot = await mkdtemp(path.join(os.tmpdir(), "csl-open-vsx-"));
const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const output = path.join(root, `${manifest.name}-open-vsx-universal-${manifest.version}.vsix`);

try {
  await cp(root, stagingRoot, {
    recursive: true,
    filter(source) {
      const relative = path.relative(root, source);
      if (!relative) return true;
      const first = relative.split(path.sep)[0];
      return ![".git", ".vscode-test", "node_modules"].includes(first) &&
        !relative.toLowerCase().endsWith(".vsix");
    },
  });

  // The Microsoft Marketplace identity is already AllOut.csl-language-tools. Open VSX rejected
  // that namespace as too similar to Fallout, so Cursor uses this distinct registry identity.
  manifest.publisher = "AllOutGames";
  delete manifest.scripts?.["vscode:prepublish"];
  await writeFile(
    path.join(stagingRoot, "package.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );

  const vsce = path.join(root, "node_modules", "@vscode", "vsce", "vsce");
  const result = spawnSync(process.execPath, [vsce, "package", "--out", output], {
    cwd: stagingRoot,
    env: process.env,
    stdio: "inherit",
    shell: false,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
} finally {
  await rm(stagingRoot, { recursive: true, force: true });
}
