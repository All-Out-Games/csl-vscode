import { constants as fsConstants } from "fs";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";

export interface CompilerDiscoveryOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  applicationDirs?: string[];
}

function macClientCandidates(bundle: string): string[] {
  return [
    path.join(bundle, "Contents", "MacOS", "AllOutClient"),
    path.join(
      bundle,
      "Contents",
      "Helpers",
      "AllOutClient.app",
      "Contents",
      "MacOS",
      "AllOutClient",
    ),
  ];
}

async function usableExecutable(file: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) return false;
    if (platform === "darwin") await fs.access(file, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function resolveCompilerPath(
  configuredPath: string,
  platform: NodeJS.Platform = process.platform,
): Promise<string | null> {
  const candidate = path.resolve(configuredPath);
  if (await usableExecutable(candidate, platform)) return candidate;

  if (platform === "darwin" && candidate.toLowerCase().endsWith(".app")) {
    for (const bundledClient of macClientCandidates(candidate)) {
      if (await usableExecutable(bundledClient, platform)) return bundledClient;
    }
  }
  return null;
}

async function addCandidate(
  candidates: { file: string; mtime: number }[],
  file: string,
  platform: NodeJS.Platform,
): Promise<void> {
  if (!(await usableExecutable(file, platform))) return;
  const stat = await fs.stat(file);
  candidates.push({ file: path.resolve(file), mtime: stat.mtimeMs });
}

async function addMacBundleCandidate(
  candidates: { file: string; mtime: number }[],
  bundle: string,
): Promise<void> {
  for (const file of macClientCandidates(bundle)) {
    if (!(await usableExecutable(file, "darwin"))) continue;
    await addCandidate(candidates, file, "darwin");
    return;
  }
}

export async function findNewestInstalledCompiler(
  options: CompilerDiscoveryOptions = {},
): Promise<string | null> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const candidates: { file: string; mtime: number }[] = [];

  if (platform === "darwin") {
    const applicationDirs = options.applicationDirs ?? [
      "/Applications",
      path.join(homeDir, "Applications"),
    ];
    const bundleNames = [
      "AllOutEditor.app",
      "All Out Editor.app",
      "AllOutClient.app",
      "All Out.app",
    ];
    for (const applicationDir of applicationDirs) {
      for (const bundleName of bundleNames) {
        await addMacBundleCandidate(
          candidates,
          path.join(applicationDir, bundleName),
        );
      }
    }

    // Launcher-managed builds are installed below a build-specific directory. Current macOS
    // deployments include an OsxClient directory, while older internal builds placed the app
    // directly below the build directory.
    const allOutDir = path.join(homeDir, "Library", "Application Support", "AllOut");
    try {
      for (const entry of await fs.readdir(allOutDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const base = path.join(allOutDir, entry.name);
        await addMacBundleCandidate(
          candidates,
          path.join(base, "OsxClient", "AllOutClient.app"),
        );
        await addMacBundleCandidate(candidates, path.join(base, "AllOutEditor.app"));
        await addMacBundleCandidate(candidates, path.join(base, "AllOutClient.app"));
      }
    } catch {
      // The application-data install location is optional.
    }

    // Legacy standalone client installs used this location outside Application Support.
    await addMacBundleCandidate(
      candidates,
      path.join(homeDir, "Library", "AllOut", "Client", "OsxClient", "AllOutClient.app"),
    );
  } else if (platform === "win32") {
    const appData = env.APPDATA ?? path.join(homeDir, "AppData", "Roaming");
    const allOutDir = path.join(appData, "AllOut");
    try {
      for (const entry of await fs.readdir(allOutDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        await addCandidate(
          candidates,
          path.join(allOutDir, entry.name, "AllOutClient.exe"),
          platform,
        );
      }
    } catch {
      // All Out may not be installed yet.
    }
  }

  candidates.sort((a, b) => b.mtime - a.mtime);
  return candidates[0]?.file ?? null;
}

export function compilerResourcesDirectory(compilerPath: string): string {
  const executableDirectory = path.dirname(compilerPath);
  const contentsDirectory = path.dirname(executableDirectory);
  if (
    path.basename(executableDirectory) === "MacOS" &&
    path.basename(contentsDirectory) === "Contents"
  ) {
    return path.join(contentsDirectory, "Resources");
  }
  return path.join(executableDirectory, "res");
}
