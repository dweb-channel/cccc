import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";

it("allows public ui-sdk entries and rejects framework barrels and private core modules", () => {
  const project = fileURLToPath(new URL("../../", import.meta.url));
  const fixture = mkdtempSync(join(tmpdir(), "cccc-imports-"));
  try {
    const entries = {
      "public.ts": [
        'export { Button } from "@ui-sdk/react/button";',
        'export { definePrimitive } from "@ui-sdk/core";',
      ].join("\n"),
      "barrel.ts": 'export { Button } from "@ui-sdk/react";',
      "private.ts": 'import "@ui-sdk/core/internal/selection";',
    };
    const files = Object.entries(entries).map(([name, text]) => {
      const file = join(fixture, name);
      writeFileSync(file, text);
      return file;
    });
    const lint = spawnSync(
      process.execPath,
      [
        join(project, "node_modules/vite-plus/bin/vp"),
        "lint",
        "--no-ignore",
        "--format",
        "json",
        ...files,
      ],
      { cwd: project, encoding: "utf8" },
    );
    if (lint.error) throw lint.error;
    const result = JSON.parse(lint.stdout);
    expect(result.number_of_files).toBe(3);
    expect(
      result.diagnostics
        .map((issue: { filename: string; code: string }) => [basename(issue.filename), issue.code])
        .sort(),
    ).toEqual([
      ["barrel.ts", "eslint(no-restricted-imports)"],
      ["private.ts", "eslint(no-restricted-imports)"],
    ]);
    expect(lint.status).toBe(1);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
