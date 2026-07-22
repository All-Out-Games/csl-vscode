import { rm } from "node:fs/promises";
import esbuild from "esbuild";

const production = process.argv.includes("--production");
const watch = process.argv.includes("--watch");

const options = {
  entryPoints: {
    extension: "src/extension.ts",
    debugAdapter: "src/debugAdapter.ts",
    server: "server/src/server.ts",
    compilerAnalyzer: "server/src/compilerAnalyzer.ts",
  },
  bundle: true,
  external: ["vscode"],
  format: "cjs",
  platform: "node",
  target: "node20",
  outdir: "dist",
  entryNames: "[name]",
  minify: production,
  sourcemap: production ? false : "linked",
  sourcesContent: false,
  legalComments: "none",
  logLevel: "info",
};

if (!watch) {
  await rm("dist", { recursive: true, force: true });
}

const context = await esbuild.context(options);
if (watch) {
  await context.watch();
  console.log("Watching extension, debug adapter, and language server bundles.");
} else {
  await context.rebuild();
  await context.dispose();
}
