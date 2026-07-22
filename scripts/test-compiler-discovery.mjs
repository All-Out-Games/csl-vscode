import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "csl-discovery-"));
const bundle = path.join(temporaryRoot, "compiler-discovery.mjs");

async function executable(file, contents = "test") {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, contents);
  await chmod(file, 0o755);
}

try {
  await build({
    entryPoints: [path.join(root, "server", "src", "compilerDiscovery.ts")],
    outfile: bundle,
    bundle: true,
    platform: "node",
    format: "esm",
  });
  const discovery = await import(`${pathToFileURL(bundle).href}?v=${Date.now()}`);

  const appData = path.join(temporaryRoot, "AppData", "Roaming");
  const windowsClient = path.join(appData, "AllOut", "1.2.3", "AllOutClient.exe");
  await executable(windowsClient);
  assert.equal(
    await discovery.findNewestInstalledCompiler({
      platform: "win32",
      env: { APPDATA: appData },
      homeDir: temporaryRoot,
    }),
    windowsClient,
  );
  assert.equal(
    discovery.compilerResourcesDirectory(windowsClient),
    path.join(path.dirname(windowsClient), "res"),
  );

  const applications = path.join(temporaryRoot, "Applications");
  const editorBundle = path.join(applications, "AllOutEditor.app");
  const macClient = path.join(
    editorBundle,
    "Contents",
    "Helpers",
    "AllOutClient.app",
    "Contents",
    "MacOS",
    "AllOutClient",
  );
  await executable(macClient);
  assert.equal(
    await discovery.findNewestInstalledCompiler({
      platform: "darwin",
      homeDir: temporaryRoot,
      applicationDirs: [applications],
    }),
    macClient,
  );
  assert.equal(await discovery.resolveCompilerPath(editorBundle, "darwin"), macClient);
  assert.equal(
    discovery.compilerResourcesDirectory(macClient),
    path.join(path.dirname(path.dirname(macClient)), "Resources"),
  );

  // Deployed macOS builds are stored one level below each build directory in OsxClient.
  // Editor deployments still use the outer name AllOutClient.app, but keep the analysis-enabled
  // client in Contents/Helpers rather than at the outer bundle's main executable path.
  const deployedEditorBundle = path.join(
    temporaryRoot,
    "Library",
    "Application Support",
    "AllOut",
    "current-editor",
    "OsxClient",
    "AllOutClient.app",
  );
  const deployedEditorClient = path.join(
    deployedEditorBundle,
    "Contents",
    "Helpers",
    "AllOutClient.app",
    "Contents",
    "MacOS",
    "AllOutClient",
  );
  await executable(deployedEditorClient);
  assert.equal(
    await discovery.findNewestInstalledCompiler({
      platform: "darwin",
      homeDir: temporaryRoot,
      applicationDirs: [],
    }),
    deployedEditorClient,
  );
  assert.equal(
    await discovery.resolveCompilerPath(deployedEditorBundle, "darwin"),
    deployedEditorClient,
  );

  console.log("Compiler discovery supports Windows installs and macOS app bundles.");
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}
