import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { resolveCslSourceRoot } from "./check-csl.mjs";
import { expectedMethodCallReferences } from "./run.mjs";

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "csl-check-root-"));
  return {
    root,
    dispose() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("uses an All Out project's scripts directory", () => {
  const project = fixture();
  try {
    const scripts = path.join(project.root, "scripts");
    mkdirSync(scripts);
    writeFileSync(path.join(scripts, "main.csl"), "main :: proc() {}\n");
    assert.equal(resolveCslSourceRoot(project.root), scripts);
    assert.equal(resolveCslSourceRoot(scripts), scripts);
  } finally {
    project.dispose();
  }
});

test("preserves standalone eval workspaces containing root CSL files", () => {
  const project = fixture();
  try {
    mkdirSync(path.join(project.root, "scripts"));
    writeFileSync(path.join(project.root, "main.csl"), "main :: proc() {}\n");
    assert.equal(resolveCslSourceRoot(project.root), project.root);
  } finally {
    project.dispose();
  }
});

test("derives navigation reference lines from the current source snapshot", () => {
  const snapshot = new Map([
    [
      "catch_ability.csl",
      [
        "// Earlier edits may move this call.",
        "result := target.try_get_paint_canvas_uv(position, canvas);",
      ].join("\n"),
    ],
    [
      "paint_demo.csl",
      [
        "a := first.try_get_paint_canvas_uv(position, canvas);",
        "unrelated();",
        "b := second.try_get_paint_canvas_uv(position, canvas);",
      ].join("\n"),
    ],
  ]);

  assert.deepEqual(
    [...expectedMethodCallReferences(snapshot, "try_get_paint_canvas_uv")],
    ["catch_ability.csl:2", "paint_demo.csl:1", "paint_demo.csl:3"],
  );
});
