import { afterEach, describe, expect, it, vi } from "vitest";
import { CodexVoiceProviderChannel } from "./codexVoiceProviderChannel";
import { failure } from "./codexVoiceProtocol";

afterEach(() => vi.useRealTimers());

function fixture(readyState: RTCDataChannelState = "open") {
  vi.useFakeTimers();
  const failed = vi.fn();
  const unconfirmed = vi.fn();
  const wire = { readyState, send: vi.fn(), close: vi.fn(), onopen: null as null | (() => void) };
  const channel = new CodexVoiceProviderChannel(vi.fn(), failed, () => false, unconfirmed);
  channel.bind(wire as unknown as RTCDataChannel);
  return { wire, channel, failed, unconfirmed };
}

describe("Realtime context delivery receipts", () => {
  it.each(["queued", "unconfirmed"])(
    "retains the rejected result on %s overflow before teardown",
    (stage) => {
      vi.useFakeTimers();
      let unsent: string[] = [];
      const failed = vi.fn(() => {
        unsent = channel.unsentResultIds();
        channel.close();
      });
      const channel = new CodexVoiceProviderChannel(vi.fn(), failed, () => false, vi.fn());
      const wire = { readyState: "open", send: vi.fn(), close: vi.fn() };
      channel.bind(wire as unknown as RTCDataChannel);
      for (let i = 0; i <= 1024; i++) {
        channel.send(speakable("Result"), `result-${i}`);
        if (stage === "unconfirmed") {
          vi.advanceTimersByTime(150);
          if (i < 1024) {
            channel.observe(turn("turn.created", `speech-${i}`));
            channel.observe(turn("turn.done", `speech-${i}`));
          }
        }
      }
      expect(failed).toHaveBeenCalledExactlyOnceWith("provider_command_overflow");
      expect(unsent).toEqual(
        stage === "queued"
          ? Array.from({ length: 1025 }, (_, i) => `result-${i}`)
          : ["result-1024"],
      );
      expect(wire.send).toHaveBeenCalledTimes(stage === "queued" ? 0 : 1024);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  const speakable = (text: string, delegation?: string) => ({
    type: delegation ? "delegation.context.append" : "session.context.append",
    ...(delegation ? { delegation_item_id: delegation } : {}),
    channel: "speakable",
    content: [{ type: "input_text", text }],
  });
  const turn = (type: "turn.created" | "turn.done", id: string, role = "assistant") => ({
    type,
    turn: { id, role },
  });

  it("only retries network preflight failures and preserves the unsent result on teardown", async () => {
    vi.useFakeTimers();
    const outcomes = [];
    for (const [code, attempts] of [
      ["network_error", 4],
      ["unauthorized", 1],
      ["bad_request", 1],
      ["http_error", 1],
    ] as const) {
      const prepare = vi.fn().mockRejectedValue(failure(code));
      const failed = vi.fn();
      const wire = { readyState: "open", send: vi.fn(), close: vi.fn() };
      const channel = new CodexVoiceProviderChannel(
        vi.fn(),
        failed,
        () => false,
        vi.fn(),
        vi.fn(),
        prepare,
      );
      channel.bind(wire as unknown as RTCDataChannel);
      channel.send(speakable("Retained."), "result");
      await vi.advanceTimersByTimeAsync(30_000);
      expect(prepare, code).toHaveBeenCalledTimes(attempts);
      outcomes.push({
        code,
        failed: failed.mock.calls,
        unsent: channel.unsentResultIds(),
        sent: wire.send.mock.calls.length,
      });
      channel.close();
    }
    expect(outcomes).toEqual(
      ["network_error", "unauthorized", "bad_request", "http_error"].map((code) => ({
        code,
        failed: [["notification_output_prepare_failed"]],
        unsent: ["result"],
        sent: 0,
      })),
    );
  });

  it("cancels a pending preflight on close", async () => {
    vi.useFakeTimers();
    const failed = vi.fn();
    let signal: AbortSignal | undefined;
    const prepare = vi.fn(
      (_id, nextSignal: AbortSignal) =>
        new Promise((_resolve, reject) => {
          signal = nextSignal;
          nextSignal.addEventListener("abort", () => reject(failure("network_error")), {
            once: true,
          });
        }),
    );
    const channel = new CodexVoiceProviderChannel(
      vi.fn(),
      failed,
      () => false,
      vi.fn(),
      vi.fn(),
      prepare,
    );
    channel.bind({
      readyState: "open",
      send: vi.fn(),
      close: vi.fn(),
    } as unknown as RTCDataChannel);
    channel.send(speakable("Pending."), "result");
    await vi.advanceTimersByTimeAsync(150);
    channel.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(signal?.aborted).toBe(true);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(failed).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels a scheduled preflight retry on close", async () => {
    vi.useFakeTimers();
    const prepare = vi.fn().mockRejectedValue(failure("network_error"));
    const channel = new CodexVoiceProviderChannel(
      vi.fn(),
      vi.fn(),
      () => false,
      vi.fn(),
      vi.fn(),
      prepare,
    );
    channel.bind({
      readyState: "open",
      send: vi.fn(),
      close: vi.fn(),
    } as unknown as RTCDataChannel);
    channel.send(speakable("Pending."), "result");
    await vi.advanceTimersByTimeAsync(150);
    expect(channel.outputStatus().blocked).toBe("retrying");
    channel.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not turn user speech into a barrier for context or control commands", () => {
    const { channel, wire } = fixture();
    channel.observe(turn("turn.created", "user-1", "user"));
    channel.send(speakable("A result."));
    channel.send({ type: "unrelated_control" });
    expect(wire.send).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(150);
    expect(wire.send).toHaveBeenCalledTimes(2);
    channel.observe(turn("turn.done", "user-1", "user"));
    // The provider controls speech without changing the delivered context.
    channel.observe(turn("turn.created", "answer"));
    vi.advanceTimersByTime(150);
    expect(wire.send).toHaveBeenCalledTimes(2);
    channel.observe(turn("turn.done", "answer"));
    vi.advanceTimersByTime(150);
    expect(wire.send).toHaveBeenCalledTimes(2);
    channel.close();
  });

  it("warns about a missing receipt without replaying or disconnecting", () => {
    const { wire, channel, failed, unconfirmed } = fixture();
    channel.send({ type: "delegation.context.append" });
    expect(channel.observe({ type: "session.context.appended" })).toBe(false);
    vi.advanceTimersByTime(30_000);
    expect(unconfirmed).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(unconfirmed).toHaveBeenCalledTimes(1);
    expect(wire.send).toHaveBeenCalledTimes(1);
    expect(wire.close).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
    channel.observe({ type: "delegation.context.appended" });
    expect(channel.receipt().pending).toBe(0);
    channel.send({ type: "session.context.append" });
    vi.advanceTimersByTime(30_000);
    expect(unconfirmed).toHaveBeenCalledTimes(2);
    channel.close();
  });

  it("starts receipt timeout only when the command is sent and cancels it on close", () => {
    const { wire, channel, unconfirmed } = fixture("connecting");
    channel.send({ type: "session.context.append" });
    vi.advanceTimersByTime(10_000);
    expect(unconfirmed).not.toHaveBeenCalled();
    expect(channel.receipt().sent).toBe(0);
    wire.readyState = "open";
    wire.onopen?.();
    expect(channel.receipt().pending).toBe(1);
    channel.close();
    vi.advanceTimersByTime(60_000);
    expect(unconfirmed).not.toHaveBeenCalled();
  });
});
