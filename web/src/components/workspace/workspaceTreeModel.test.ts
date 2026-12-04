import { describe, expect, it } from "vite-plus/test";

import { ROOT_PATH, ancestorsOf } from "./workspaceTreeModel";

describe("workspaceTreeModel", () => {
  it("lists the ancestors that must open to reveal a nested file", () => {
    expect(ancestorsOf("crates/web/src/lib.rs")).toEqual([
      ROOT_PATH,
      "crates",
      "crates/web",
      "crates/web/src",
    ]);
    expect(ancestorsOf("README.md")).toEqual([ROOT_PATH]);
  });
});
