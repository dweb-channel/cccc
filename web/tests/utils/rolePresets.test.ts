import { describe, expect, it } from "vite-plus/test";
import { getRolePresetApplyState } from "../../src/utils/rolePresets";

describe("rolePresets", () => {
  it("computes draft replacement behavior conservatively", () => {
    const preset = "preset body";
    expect(getRolePresetApplyState("", preset)).toBe("apply");
    expect(getRolePresetApplyState("  ", preset)).toBe("apply");
    expect(getRolePresetApplyState("preset body", preset)).toBe("no_change");
    expect(getRolePresetApplyState("existing draft", preset)).toBe("confirm_replace");
    expect(getRolePresetApplyState("existing draft", "")).toBe("no_change");
  });
});
