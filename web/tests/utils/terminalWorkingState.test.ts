import { describe, expect, it } from "vite-plus/test";
import {
  getActorDisplayWorkingState,
  getTerminalSignalFromChunk,
  isCodexWorkingBannerVisible,
} from "../../src/utils/terminalWorkingState";

describe("terminalWorkingState", () => {
  it("bounds terminal overrides and preserves authoritative runtime state", () => {
    const actor = { id: "peer-1", running: true, runner: "pty" };
    for (const [label, change, signal, now, expected] of [
      [
        "plain-pty",
        {
          title: "Peer 1",
          enabled: true,
          runner_effective: "pty",
          effective_working_state: "idle",
          idle_seconds: 0.8,
        },
        null,
        undefined,
        "idle",
      ],
      [
        "fresh-prompt",
        { effective_working_state: "working" },
        { kind: "idle_prompt", updatedAt: Date.now() },
        undefined,
        "idle",
      ],
      [
        "expired-prompt",
        { effective_working_state: "waiting" },
        { kind: "idle_prompt", updatedAt: 10_000 },
        14_500,
        "waiting",
      ],
      [
        "fresh-output",
        { effective_working_state: "idle" },
        { kind: "working_output", updatedAt: 10_000 },
        12_000,
        "working",
      ],
      [
        "expired-output",
        { effective_working_state: "idle" },
        { kind: "working_output", updatedAt: 10_000 },
        20_500,
        "idle",
      ],
      [
        "headless",
        { runner: "headless", runner_effective: "headless", effective_working_state: "idle" },
        null,
        undefined,
        "idle",
      ],
      [
        "managed-session",
        { runtime_state_source: "managed_session", effective_working_state: "working" },
        { kind: "idle_prompt", updatedAt: Date.now() },
        undefined,
        "working",
      ],
    ] as const) {
      expect(getActorDisplayWorkingState({ ...actor, ...change }, signal, now), label).toBe(
        expected,
      );
    }
  });

  it("selects the latest visible terminal signal across prompts and banners", () => {
    for (const [label, chunk, runtime, expected] of [
      ["shell-prompt", "> Improve documentation in @filename\n", "bash", "idle_prompt"],
      ["banner-only", "◦ Working (13s • esc to interrupt)\n", "codex", "working_output"],
      [
        "prompt-after-banner",
        "◦ Working (6s • esc to interrupt)\n› Run /review on my current changes\n",
        "codex",
        "idle_prompt",
      ],
      ["prompt-only", "› Run /review on my current changes\n", "codex", "idle_prompt"],
      [
        "disconnect-before-prompt",
        "◦ Working (13s • esc to interrupt)\nstream disconnected before completion\n› Find and fix a bug in @filename\n",
        "codex",
        "idle_prompt",
      ],
      ["empty-prompt-footer", "› \ngpt-5.5 medium · ~/Desktop/waterbang/ai/cccc\n", "codex", null],
      [
        "banner-after-prompt",
        "› Run /review on my current changes\n◦ Working (6s • esc to interrupt)\n",
        "codex",
        "working_output",
      ],
      [
        "banner-after-header",
        "header\nmodel: gpt-5.4\n directory: ~/Desktop\n◦ Working (6s • esc to interrupt)\n",
        "codex",
        "working_output",
      ],
      [
        "banner-with-status",
        [
          "• Working (8s • esc to interrupt)",
          "• Messages to be submitted after next tool call",
          "↳ [cccc] user -> @foreman:",
          "Use /skills to list available skills",
          "gpt-5.4 default · 100% left · ~/Desktop/waterbang/ai/cccc",
        ].join("\n"),
        "codex",
        "working_output",
      ],
      ["plain-output", "Running task T083...\n", undefined, "working_output"],
    ] as const) {
      expect(getTerminalSignalFromChunk("", chunk, runtime).signalKind, label).toBe(expected);
    }
  });

  it("detects codex working banner lines", () => {
    expect(isCodexWorkingBannerVisible("◦ Working (6s • esc to interrupt)\n")).toBe(true);
  });
});
