import { describe, expect, it } from "vite-plus/test";

import {
  buildTerminalWebSocketUrl,
  decodeTerminalJsonFrame,
  encodeTerminalOutputAckFrame,
  filterTerminalInputForRuntime,
  isTerminalAttachNonRetryableErrorCode,
  isTerminalAttachStartupRaceErrorCode,
  shouldSuppressTerminalAttachErrorOutput,
  shouldRetryTerminalClose,
  splitTerminalOutputByReplayBoundary,
  TERMINAL_FRAME_OUTPUT_ACK,
} from "../../src/utils/terminalConnection";

describe("buildTerminalConnectionKey", () => {
  it("treats runner-mismatch attach errors as non-retryable but keeps startup races retryable", () => {
    expect(isTerminalAttachNonRetryableErrorCode("not_pty_actor")).toBe(true);
    expect(isTerminalAttachNonRetryableErrorCode("actor_not_running")).toBe(false);
    expect(isTerminalAttachNonRetryableErrorCode("actor_not_found")).toBe(true);
    expect(isTerminalAttachNonRetryableErrorCode("daemon_unavailable")).toBe(false);
  });

  it("classifies transient terminal attach startup races", () => {
    expect(isTerminalAttachStartupRaceErrorCode("not_pty_actor")).toBe(false);
    expect(isTerminalAttachStartupRaceErrorCode("actor_not_running")).toBe(true);
    expect(isTerminalAttachStartupRaceErrorCode("actor_not_found")).toBe(false);
    expect(isTerminalAttachStartupRaceErrorCode("daemon_unavailable")).toBe(false);
  });

  it("suppresses noisy terminal attach state-transition errors in the terminal buffer", () => {
    expect(shouldSuppressTerminalAttachErrorOutput("not_pty_actor")).toBe(true);
    expect(shouldSuppressTerminalAttachErrorOutput("actor_not_running")).toBe(true);
    expect(shouldSuppressTerminalAttachErrorOutput("actor_not_found")).toBe(false);
    expect(shouldSuppressTerminalAttachErrorOutput("daemon_unavailable")).toBe(false);
  });
});

describe("shouldRetryTerminalClose", () => {
  it("retries normal closes but not authentication or classified attach failures", () => {
    for (const [closeCode, attachNonRetryable, expected] of [
      [1000, false, true],
      [4401, false, false],
      [1000, true, false],
    ] as const) {
      expect(
        shouldRetryTerminalClose({
          actorRunning: true,
          isHeadless: false,
          closeCode,
          attachNonRetryable,
        }),
        `${closeCode}/${attachNonRetryable}`,
      ).toBe(expected);
    }
  });
});

describe("splitTerminalOutputByReplayBoundary", () => {
  const summarize = (chunks: ReturnType<typeof splitTerminalOutputByReplayBoundary>) =>
    chunks.map((chunk) => ({ data: Array.from(chunk.data), replaying: chunk.replaying }));

  it("marks output before and after the replay boundary", () => {
    const data = new Uint8Array([1, 2, 3, 4]);

    expect(summarize(splitTerminalOutputByReplayBoundary(data, 10, 14))).toEqual([
      { data: [1, 2, 3, 4], replaying: true },
    ]);
    expect(summarize(splitTerminalOutputByReplayBoundary(data, 14, 14))).toEqual([
      { data: [1, 2, 3, 4], replaying: false },
    ]);
  });

  it("splits a frame that crosses from replay into live output", () => {
    const data = new Uint8Array([1, 2, 3, 4]);

    expect(summarize(splitTerminalOutputByReplayBoundary(data, 12, 14))).toEqual([
      { data: [1, 2], replaying: true },
      { data: [3, 4], replaying: false },
    ]);
  });

  it("treats output as live when an older server omits the boundary", () => {
    const data = new Uint8Array([1, 2]);

    expect(summarize(splitTerminalOutputByReplayBoundary(data, 10, null))).toEqual([
      { data: [1, 2], replaying: false },
    ]);
  });
});

describe("filterTerminalInputForRuntime", () => {
  it("keeps legacy backend color replies when server ownership is absent", () => {
    const foreground = "\x1b]10;rgb:e2e2/e8e8/f0f0\x07";
    expect(filterTerminalInputForRuntime(foreground, "codex")).toBe(foreground);
    expect(filterTerminalInputForRuntime("\x1b[12;34R", "codex")).toBe("\x1b[12;34R");
  });

  it("suppresses server-owned replies for every PTY runtime", () => {
    const options = { serverResponses: true };
    expect(filterTerminalInputForRuntime("\x1b[3;4R", "custom", options)).toBe("");
    expect(filterTerminalInputForRuntime("\x1b[?1;2c", "custom", options)).toBe("");
    expect(
      filterTerminalInputForRuntime("\x1b]11;rgb:0f0f/1717/2a2a\x1b\\", "custom", options),
    ).toBe("");
    expect(filterTerminalInputForRuntime("11;rgb:0f0f/1717/2a2a", "custom", options)).toBe("");
    expect(filterTerminalInputForRuntime("\x1b[I", "custom", options)).toBe("\x1b[I");
    const mixedCustomReply = "\x1b]10;rgb:fafa/fafa/fafa\x1b\\" + "\x1b[I";
    expect(filterTerminalInputForRuntime(mixedCustomReply, "custom", options)).toBe("\x1b[I");
  });

  it("suppresses terminal-generated replies while rendering retained history", () => {
    const colorReply = "\x1b]11;rgb:fafa/fafa/fafa\x1b\\";
    for (const runtime of ["codex", "devin", "droid", "custom"]) {
      expect(filterTerminalInputForRuntime(colorReply, runtime, { replaying: true })).toBe("");
      expect(filterTerminalInputForRuntime("\x1b[?1;2c", runtime, { replaying: true })).toBe("");
      expect(filterTerminalInputForRuntime("\x1b[12;34R", runtime, { replaying: true })).toBe("");
      expect(filterTerminalInputForRuntime("hello", runtime, { replaying: true })).toBe("hello");
    }
  });
});

describe("buildTerminalWebSocketUrl", () => {
  it("encodes terminal attach cursors, control, viewer and flow options", () => {
    const base = { groupId: "g1", actorId: "peer1" };
    for (const [label, options, expected] of [
      [
        "cursor-encoded-ids",
        {
          protocol: "https:",
          host: "example.test",
          groupId: "g 1",
          actorId: "peer/reviewer",
          since: 1056231,
        },
        "wss://example.test/api/v1/groups/g%201/actors/peer%2Freviewer/term?mode=control&since=1056231",
      ],
      [
        "control-takeover",
        { protocol: "http:", host: "localhost:5173", mode: "control", takeover: true },
        "ws://localhost:5173/api/v1/groups/g1/actors/peer1/term?mode=control&takeover=true",
      ],
      [
        "flow-ack",
        { protocol: "https:", host: "example.test", outputFlowControl: "ack_v1" },
        "wss://example.test/api/v1/groups/g1/actors/peer1/term?mode=control&output_flow=ack_v1",
      ],
      [
        "read-only-viewer",
        { protocol: "http:", host: "localhost:5173", mode: "viewer" },
        "ws://localhost:5173/api/v1/groups/g1/actors/peer1/term?mode=viewer",
      ],
      [
        "reconnect-cursor",
        { protocol: "http:", host: "localhost:5173", since: 204800 },
        "ws://localhost:5173/api/v1/groups/g1/actors/peer1/term?mode=control&since=204800",
      ],
    ] as const) {
      expect(buildTerminalWebSocketUrl({ ...base, ...options }), label).toBe(expected);
    }
  });
});

describe("terminal opframes", () => {
  it("acknowledges output only through the dedicated cursor frame", () => {
    const frame = encodeTerminalOutputAckFrame(123.9);
    expect(frame[0]).toBe(TERMINAL_FRAME_OUTPUT_ACK);
    expect(decodeTerminalJsonFrame(frame.slice(1))).toEqual({ cursor: 123 });
  });
});
