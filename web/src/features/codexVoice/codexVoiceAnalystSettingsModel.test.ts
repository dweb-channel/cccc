import { describe, expect, it } from "vite-plus/test";

import {
  analystIdentityEnvironmentKeys,
  commandAfterRuntimeChange,
  defaultAnalystRuntimeCommand,
  managedAnalystRuntimes,
  normalizeVoiceAnalystSettings,
  voiceAnalystIdentityChanged,
} from "./codexVoiceAnalystSettingsModel";

describe("Voice Analyst settings model", () => {
  it("admits Claude through the same runtime and identity helpers", () => {
    expect(managedAnalystRuntimes.has("claude")).toBe(true);
    expect(defaultAnalystRuntimeCommand("claude")).toBe("claude");
    expect(analystIdentityEnvironmentKeys.has("CLAUDE_CONFIG_DIR")).toBe(true);
  });

  it("retains ACP identity rules for every admitted runtime", () => {
    for (const runtime of [
      "copilot",
      "devin",
      "kimi",
      "auggie",
      "kiro",
      "hermes",
      "droid",
      "qoder",
      "vibe",
    ] as const) {
      expect(managedAnalystRuntimes.has(runtime), runtime).toBe(true);
      const loaded = normalizeVoiceAnalystSettings({ runtime, command: [] });
      expect(loaded.runtime_mode, runtime).toBe("acp");
      expect(loaded.command, runtime).toBe("");
      expect(defaultAnalystRuntimeCommand(runtime), runtime).toContain(runtime);
      expect(
        voiceAnalystIdentityChanged({ ...loaded, command: "changed" }, loaded, "custom", [], false),
        runtime,
      ).toBe(true);
      expect(voiceAnalystIdentityChanged(loaded, loaded, "custom", [], false), runtime).toBe(false);
    }
  });
  it("reads a retired runtime's saved settings back unchanged and never carries its command", () => {
    expect(managedAnalystRuntimes.has("cursor")).toBe(false);
    const loaded = normalizeVoiceAnalystSettings({
      runtime: "cursor",
      command: ["cursor-agent", "--yolo"],
    });
    expect(loaded.runtime_mode).toBe("acp");
    expect(defaultAnalystRuntimeCommand("cursor")).toContain("cursor-agent");
    expect(commandAfterRuntimeChange(loaded)).toBe("");
    expect(commandAfterRuntimeChange({ ...loaded, runtime: "codex", command: "codex" })).toBe("");
    expect(
      commandAfterRuntimeChange({ ...loaded, runtime: "codex", command: "codex --profile x" }),
    ).toBe("codex --profile x");
  });
  it("admits Pi's default controlled session without claiming ACP", () => {
    expect(managedAnalystRuntimes.has("pi")).toBe(true);
    expect(defaultAnalystRuntimeCommand("pi")).toBe("pi");
    expect(analystIdentityEnvironmentKeys.has("PI_CODING_AGENT_DIR")).toBe(true);
    const loaded = normalizeVoiceAnalystSettings({ runtime: "pi", command: [] });
    expect(loaded.runtime_mode).toBeUndefined();
    expect(
      voiceAnalystIdentityChanged(
        { ...loaded, command: "pi --model changed" },
        loaded,
        "custom",
        [],
        false,
      ),
    ).toBe(true);
    expect(
      voiceAnalystIdentityChanged(loaded, loaded, "custom", ["PI_CODING_AGENT_DIR"], true),
    ).toBe(true);
    expect(voiceAnalystIdentityChanged(loaded, loaded, "custom", [], false)).toBe(false);
  });
});
