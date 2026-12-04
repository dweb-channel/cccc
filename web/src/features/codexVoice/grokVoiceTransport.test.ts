import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GrokVoiceTransport } from "./grokVoiceTransport";

import type { GrokVoiceConnection } from "../../services/api";

const state = vi.hoisted(() => ({
  playing: new Set<string>(),
  chunks: [] as string[],
  capture: null as ((buffer: ArrayBuffer) => void) | null,
  drained: null as ((id: string) => void) | null,
  closed: false,
}));
vi.mock("./grokVoiceAudio", () => ({
  GrokVoiceAudio: class {
    constructor(
      _element: unknown,
      private speaking: (value: boolean) => void,
      drained: (id: string) => void,
    ) {
      state.drained = drained;
    }
    async startCapture(_stream: unknown, capture: (buffer: ArrayBuffer) => void) {
      state.capture = capture;
    }
    append(_bytes: string, id: string) {
      state.chunks.push(id);
      state.playing.add(id);
      this.speaking(true);
    }
    hasResponse(id: string) {
      return state.playing.has(id);
    }
    isPlaying() {
      return state.playing.size > 0;
    }
    interrupt() {
      state.playing.clear();
      this.speaking(false);
    }
    async resume() {
      return true;
    }
    close() {
      state.closed = true;
      state.playing.clear();
    }
  },
}));

class FakeSocket {
  static OPEN = 1;
  static latest: FakeSocket;
  readyState = 1;
  bufferedAmount = 0;
  frames: Record<string, unknown>[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    FakeSocket.latest = this;
  }
  send(data: string) {
    this.frames.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
  emit(event: unknown) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
}
const connection: GrokVoiceConnection = {
  transport: "websocket_pcm",
  url: "wss://fixture.invalid/voice",
  client_secret: "fixture-ephemeral",
  expires_at: 9_999_999_999,
  session: { voice: "eve" },
};
const live: GrokVoiceTransport[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
  state.playing.clear();
  state.chunks.length = 0;
  state.capture = null;
  state.closed = false;
});

afterEach(() => {
  for (const transport of live.splice(0)) transport.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function fixture(prepare?: (id: string, signal: AbortSignal) => Promise<unknown | null>) {
  const failed = vi.fn();
  const submitted = vi.fn();
  const unconfirmed = vi.fn();
  const transport = new GrokVoiceTransport(
    [
      (data) => transport.observe(JSON.parse(String(data))),
      failed,
      () => false,
      unconfirmed,
      submitted,
      prepare,
    ],
    vi.fn(),
    vi.fn(),
  );
  live.push(transport);
  transport.prepareAudio({} as HTMLAudioElement);
  return { transport, failed, submitted, unconfirmed };
}
async function connect(transport: GrokVoiceTransport) {
  const connected = transport.connect(connection, {} as MediaStream);
  const socket = FakeSocket.latest;
  socket.emit({ type: "session.created" });
  expect(state.capture).toBeNull();
  expect(socket.frames).toEqual([{ type: "session.update", session: { voice: "eve" } }]);
  socket.emit({ type: "session.updated" });
  await connected;
  return socket;
}
function context(text = "Investigation result") {
  return {
    type: "session.context.append",
    channel: "speakable",
    content: [{ type: "input_text", text }],
  };
}
function report(text: string, id: string) {
  return { ...context(text), _cccc_report_id: id };
}
function items(socket: FakeSocket) {
  return socket.frames
    .filter((frame) => frame.type === "conversation.item.create")
    .map((frame) => frame.item as Record<string, unknown>);
}
function functionDone(id = "tool-1") {
  return {
    type: "response.function_call_arguments.done",
    name: "cccc_investigate",
    call_id: id,
    arguments: '{"request":"Inspect this project"}',
  };
}

it("configures before capturing and uses real item receipts before requesting speech", async () => {
  const { transport, submitted } = fixture();
  transport.send(context());
  const socket = await connect(transport);
  expect(socket.protocols).toEqual(["xai-client-secret.fixture-ephemeral"]);
  state.capture!(new Int16Array([100, -100]).buffer);
  expect(socket.frames.at(-1)?.type).toBe("input_audio_buffer.append");
  await vi.advanceTimersByTimeAsync(150);
  const item = items(socket)[0];
  expect(item.role).toBe("user");
  expect(transport.receipt()).toMatchObject({
    sent: 1,
    acknowledged: 0,
    pending: 1,
    speech_turns_completed: 0,
  });
  await vi.advanceTimersByTimeAsync(150);
  expect(socket.frames.some((frame) => frame.type === "response.create")).toBe(false);
  socket.emit({ type: "session.context.appended" });
  expect(transport.receipt().pending).toBe(1);
  socket.emit({ type: "conversation.item.added", item: { id: item.id } });
  socket.emit({ type: "conversation.item.created", item: { id: item.id } });
  await vi.advanceTimersByTimeAsync(150);
  expect(transport.receipt()).toMatchObject({ acknowledged: 1, pending: 0 });
  expect(socket.frames.filter((frame) => frame.type === "response.create")).toHaveLength(1);
  expect(submitted).not.toHaveBeenCalled();
});

it("returns function acceptance only after host admission and does not re-open duplicate calls", async () => {
  const { transport } = fixture();
  const socket = await connect(transport);
  socket.emit(functionDone());
  expect(items(socket)).toHaveLength(0);
  transport.send({ type: "cccc.delegation.receipt", call_id: "unobserved", accepted: true });
  expect(items(socket)).toHaveLength(0);
  transport.send({ type: "cccc.delegation.receipt", call_id: "tool-1", accepted: true });
  expect(items(socket)[0]).toMatchObject({
    type: "function_call_output",
    call_id: "tool-1",
    output: '{"status":"received"}',
  });
  socket.emit(functionDone());
  transport.send({ type: "cccc.delegation.receipt", call_id: "tool-1", accepted: true });
  expect(items(socket)).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(150);
  expect(socket.frames.filter((frame) => frame.type === "response.create")).toHaveLength(1);
});

it.each([true, false])(
  "speaks a tool receipt independently of an older missing context ACK (accepted=%s)",
  async (accepted) => {
    const { transport, failed } = fixture();
    const socket = await connect(transport);
    transport.send(context("Older unconfirmed update"));
    await vi.advanceTimersByTimeAsync(150);
    socket.emit({ type: "response.created", response: { id: "tool-response" } });
    socket.emit(functionDone());
    socket.emit({ type: "response.done", response: { id: "tool-response", status: "completed" } });
    transport.send({ type: "cccc.delegation.receipt", call_id: "tool-1", accepted });
    await vi.advanceTimersByTimeAsync(450);
    expect(items(socket).at(-1)).toMatchObject({
      type: "function_call_output",
      output: JSON.stringify({ status: accepted ? "received" : "rejected" }),
    });
    expect(socket.frames.filter((frame) => frame.type === "response.create")).toHaveLength(1);
    expect(transport.receipt()).toMatchObject({ acknowledged: 0, pending: 1 });
    expect(failed).not.toHaveBeenCalled();
  },
);

it("reports a hundred rapidly queued results separately, in order, after prior playback drains", async () => {
  const { transport, failed } = fixture();
  const configured = {
    ...connection,
    session: { voice: "eve", instructions: "Keep the original authorization and language rules." },
  };
  const connected = transport.connect(configured, {} as MediaStream);
  const socket = FakeSocket.latest;
  socket.emit({ type: "session.created" });
  socket.emit({ type: "session.updated" });
  await connected;
  socket.emit({ type: "response.created", response: { id: "previous-answer" } });
  socket.emit({
    type: "response.output_audio.delta",
    response_id: "previous-answer",
    delta: "AAAA",
  });
  for (let index = 0; index < 100; index += 1)
    transport.send(report(`Independent completed result #${index}#`, `report-${index}`));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(items(socket)).toHaveLength(0);
  socket.emit({ type: "response.done", response: { id: "previous-answer", status: "completed" } });
  await vi.advanceTimersByTimeAsync(150);
  expect(socket.frames.some((frame) => frame.type === "response.create")).toBe(false);
  state.playing.delete("previous-answer");
  state.drained!("previous-answer");
  for (let index = 0; index < 100; index += 1) {
    await vi.advanceTimersByTimeAsync(150);
    expect(items(socket)).toHaveLength(index + 1);
    const item = items(socket).at(-1)!;
    expect(JSON.stringify(item)).toContain(`Independent completed result #${index}#`);
    socket.emit({ type: "conversation.item.added", item: { id: item.id } });
    await vi.advanceTimersByTimeAsync(150);
    const requests = socket.frames.filter((frame) => frame.type === "response.create");
    expect(requests).toHaveLength(index + 1);
    const instructions = (requests.at(-1)!.response as { instructions: string }).instructions;
    expect(instructions).toContain(configured.session.instructions);
    expect(instructions).toContain(`Independent completed result #${index}#`);
    if (index < 99)
      expect(instructions).not.toContain(`Independent completed result #${index + 1}#`);
    const id = `report-answer-${index}`;
    socket.emit({ type: "response.created", response: { id } });
    socket.emit({ type: "response.output_audio.delta", response_id: id, delta: "AAAA" });
    socket.emit({ type: "response.done", response: { id, status: "completed" } });
    await vi.advanceTimersByTimeAsync(150);
    expect(socket.frames.filter((frame) => frame.type === "response.create")).toHaveLength(
      index + 1,
    );
    state.playing.delete(id);
    state.drained!(id);
  }
  await vi.advanceTimersByTimeAsync(150);
  expect(socket.frames.filter((frame) => frame.type === "response.create")).toHaveLength(100);
  expect(transport.receipt()).toMatchObject({
    sent: 100,
    acknowledged: 100,
    pending: 0,
    speech_turns_completed: 101,
  });
  expect(failed).not.toHaveBeenCalled();
});

it("rechecks a report preflight when VAD starts while policy is being read", async () => {
  let release: (command: unknown) => void = () => {};
  const prepare = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    )
    .mockResolvedValue(context("Fresh authorized manual result"));
  const { transport, submitted, failed } = fixture(prepare);
  const socket = await connect(transport);
  transport.send(context("Queued manual result"), "manual-result");
  await vi.advanceTimersByTimeAsync(150);
  expect(prepare).toHaveBeenCalledTimes(1);
  socket.emit({ type: "input_audio_buffer.speech_started" });
  socket.emit({ type: "input_audio_buffer.speech_stopped" });
  release(context("First policy result"));
  await vi.advanceTimersByTimeAsync(340);
  expect(items(socket)).toHaveLength(0);
  expect(submitted).not.toHaveBeenCalled();
  expect(transport.unsentResultIds()).toEqual(["manual-result"]);
  socket.emit({ type: "response.created", response: { id: "vad-answer" } });
  socket.emit({ type: "response.done", response: { id: "vad-answer", status: "completed" } });
  await vi.advanceTimersByTimeAsync(150);
  expect(prepare).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(items(socket)[0])).toContain("Fresh authorized manual result");
  expect(submitted).toHaveBeenCalledExactlyOnceWith("manual-result");
  expect(failed).not.toHaveBeenCalled();
});

it("fails explicitly if the VAD response never starts, preserving unsent work", async () => {
  const { transport, failed } = fixture();
  const socket = await connect(transport);
  socket.emit({ type: "input_audio_buffer.speech_started" });
  socket.emit({ type: "input_audio_buffer.speech_stopped" });
  transport.send(context("Still unsent"), "unsent-result");
  await vi.advanceTimersByTimeAsync(15_001);
  expect(failed).toHaveBeenCalledExactlyOnceWith("provider_output_stalled");
  expect(transport.unsentResultIds()).toEqual(["unsent-result"]);
  expect(items(socket)).toHaveLength(0);
});

it("counts playback after queue drain and discards buffered and late audio on VAD interruption", async () => {
  const { transport } = fixture();
  const socket = await connect(transport);
  socket.emit({ type: "response.created", response: { id: "a1" } });
  socket.emit({ type: "response.output_audio.delta", response_id: "a1", delta: "AAAA" });
  socket.emit({ type: "response.done", response: { id: "a1", status: "completed" } });
  expect(transport.receipt().speech_turns_completed).toBe(0);
  state.playing.delete("a1");
  state.drained!("a1");
  expect(transport.receipt().speech_turns_completed).toBe(1);
  socket.emit({ type: "response.created", response: { id: "a2" } });
  socket.emit({ type: "response.output_audio.delta", response_id: "a2", delta: "AAAA" });
  socket.emit({ type: "input_audio_buffer.speech_started" });
  socket.emit({ type: "response.output_audio.delta", response_id: "a2", delta: "AAAA" });
  socket.emit({ type: "response.done", response: { id: "a2", status: "cancelled" } });
  expect(state.playing.size).toBe(0);
  expect(transport.receipt().speech_turns_completed).toBe(1);
  expect(socket.frames.some((frame) => frame.type === "response.cancel")).toBe(false);
});

it("keeps positively unsent IDs available before a failed wire starts teardown", async () => {
  const { transport, failed } = fixture(async () => context());
  const socket = await connect(transport);
  let unsent: string[] = [];
  failed.mockImplementation(() => {
    unsent = transport.unsentResultIds();
    transport.close();
  });
  transport.send(context(), "result-2");
  socket.bufferedAmount = 300_000;
  await vi.advanceTimersByTimeAsync(150);
  expect(failed).toHaveBeenCalledWith("provider_output_stalled");
  expect(unsent).toEqual(["result-2"]);
});

it("warns without replay when context confirmation is missing and cleans up pending connection", async () => {
  const { transport, unconfirmed } = fixture();
  const socket = await connect(transport);
  transport.send(context());
  await vi.advanceTimersByTimeAsync(31_000);
  expect(unconfirmed).toHaveBeenCalledTimes(1);
  expect(items(socket)).toHaveLength(1);
  const next = fixture().transport;
  const promise = next.connect(connection, {} as MediaStream);
  next.close();
  await expect(promise).rejects.toMatchObject({ code: "provider_event_channel_closed" });
  expect(state.closed).toBe(true);
});

it("does not repeat an automatic answer to new context because an older receipt is missing", async () => {
  const { transport } = fixture();
  const socket = await connect(transport);
  transport.send(context("Older update without a receipt"));
  await vi.advanceTimersByTimeAsync(150);
  transport.send(context("Newer update with a receipt"));
  await vi.advanceTimersByTimeAsync(150);
  socket.emit({ type: "conversation.item.added", item: { id: items(socket)[1].id } });
  socket.emit({ type: "response.created", response: { id: "automatic" } });
  socket.emit({ type: "response.done", response: { id: "automatic", status: "completed" } });
  await vi.advanceTimersByTimeAsync(150);
  expect(socket.frames.some((frame) => frame.type === "response.create")).toBe(false);
  expect(transport.receipt()).toMatchObject({ acknowledged: 1, pending: 1 });
  socket.emit({ type: "conversation.item.added", item: { id: items(socket)[0].id } });
  await vi.advanceTimersByTimeAsync(150);
  expect(socket.frames.some((frame) => frame.type === "response.create")).toBe(false);
});
