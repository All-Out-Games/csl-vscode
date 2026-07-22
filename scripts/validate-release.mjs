import { readFile, stat } from "node:fs/promises";

const manifest = JSON.parse(await readFile("package.json", "utf8"));
const errors = [];

function requireValue(condition, message) {
  if (!condition) errors.push(message);
}

requireValue(manifest.publisher && manifest.publisher !== "local", "Set a Marketplace publisher ID.");
requireValue(manifest.name === "csl-language-tools", "The extension name changed unexpectedly.");
requireValue(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version), "Version must be SemVer.");
requireValue(manifest.license === "SEE LICENSE IN LICENSE", "Manifest must reference the bundled LICENSE.");
requireValue(manifest.icon === "assets/icon.png", "Manifest must use the production PNG icon.");
requireValue(manifest.main === "./dist/extension.js", "Manifest must use the bundled entry point.");
requireValue(manifest.repository?.url, "Repository URL is required.");
requireValue(manifest.homepage, "Homepage is required.");
requireValue(manifest.bugs?.url, "Issue tracker URL is required.");
requireValue(manifest.pricing === "Free", "Marketplace pricing must be explicit.");
requireValue(manifest.capabilities?.untrustedWorkspaces?.supported === false,
  "Compiler execution must be disabled in untrusted workspaces.");

for (const file of [
  "README.md",
  "CHANGELOG.md",
  "SUPPORT.md",
  "SECURITY.md",
  "PRIVACY.md",
  "RELEASING.md",
  "LICENSE",
]) {
  try {
    requireValue((await stat(file)).size > 0, `${file} must not be empty.`);
  } catch {
    errors.push(`${file} is required.`);
  }
}

try {
  const icon = await readFile("assets/icon.png");
  requireValue(
    icon.length > 24 && icon.toString("ascii", 1, 4) === "PNG",
    "assets/icon.png must be a PNG.",
  );
  const width = icon.readUInt32BE(16);
  const height = icon.readUInt32BE(20);
  requireValue(width >= 256 && height >= 256, "Marketplace icon must be at least 256x256.");
} catch {
  errors.push("assets/icon.png is required.");
}

if (errors.length) {
  for (const error of errors) console.error(`- ${error}`);
  process.exitCode = 1;
} else {
  console.log(`${manifest.publisher}.${manifest.name}@${manifest.version} is release-manifest ready.`);
}
