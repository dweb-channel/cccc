import { afterEach, expect, it, vi } from "vitest";
import { CodexVoiceProviderChannel } from "./codexVoiceProviderChannel";

afterEach(() => vi.useRealTimers());

const context = (text: string, delegation?: string) => ({
  type: delegation ? "delegation.context.append" : "session.context.append",
  ...(delegation ? { delegation_item_id: delegation } : {}),
  channel: "speakable",
  content: [{ type: "input_text", text }],
});

function fixture(prepare?: (id: string, signal: AbortSignal) => Promise<unknown | null>) {
  vi.useFakeTimers();
  const wire = {
    readyState: "open" as RTCDataChannelState,
    bufferedAmount: 0,
    send: vi.fn(),
    close: vi.fn(),
    onbufferedamountlow: null as null | (() => void),
    onopen: null as null | (() => void),
  };
  let unsent: string[] = [];
  const submitted = vi.fn();
  const failed = vi.fn(() => {
    unsent = channel.unsentResultIds();
    channel.close();
  });
  const channel = new CodexVoiceProviderChannel(
    vi.fn(),
    failed,
    () => false,
    vi.fn(),
    submitted,
    prepare,
  );
  channel.bind(wire as unknown as RTCDataChannel);
  return { channel, wire, failed, submitted, unsent: () => unsent };
}

it.each(["connection", "backpressure"])(
  "fails explicitly and releases positively unsent results if %s never recovers",
  async (reason) => {
    const { channel, wire, failed, unsent } = fixture();
    if (reason === "connection") wire.readyState = "connecting";
    else wire.bufferedAmount = 512 * 1024;
    channel.send(context("Retained."), "first");
    await vi.advanceTimersByTimeAsync(9000);
    channel.send(context("Also retained."), "second");
    await vi.advanceTimersByTimeAsync(7000);
    expect(failed).toHaveBeenCalledExactlyOnceWith("provider_output_stalled");
    expect(unsent()).toEqual(["first", "second"]);
    expect(wire.send).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    wire.readyState = "open";
    wire.bufferedAmount = 0;
    wire.onopen?.();
    wire.onbufferedamountlow?.();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(wire.send).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("rechecks suppression if capacity is lost during preflight and then recovers", async () => {
  let prepared: ((result: unknown) => void) | undefined;
  const prepare = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          prepared = resolve;
        }),
    )
    .mockResolvedValueOnce(null)
    .mockResolvedValue(context("Next result."));
  const { channel, wire, submitted } = fixture(prepare);
  channel.send(context("First."), "viewed-later");
  channel.send(context("Next."), "next");
  await vi.advanceTimersByTimeAsync(150);
  wire.bufferedAmount = 512 * 1024;
  prepared?.(context("Allowed at the previous check."));
  await vi.advanceTimersByTimeAsync(0);
  expect(channel.outputStatus()).toEqual({ queued: 2, blocked: "backpressure" });
  expect(channel.unsentResultIds()).toEqual(["viewed-later", "next"]);
  wire.bufferedAmount = 0;
  wire.onbufferedamountlow?.();
  await vi.advanceTimersByTimeAsync(500);
  expect(prepare.mock.calls.map(([id]) => id)).toEqual(["viewed-later", "viewed-later", "next"]);
  expect(submitted).toHaveBeenCalledExactlyOnceWith("next");
  expect(wire.send).toHaveBeenCalledTimes(1);
  channel.close();
});
