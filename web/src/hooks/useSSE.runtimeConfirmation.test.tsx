// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import * as api from "../services/api";
import { useGroupStore } from "../stores";
import type { Actor } from "../types";

const network = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("../services/realtime/eventStream", () => ({ openEventStream: network.open }));
import { useSSE } from "./useSSE";

class Stream extends EventTarget {
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
  emit(
    actorId: string,
    id: string,
    type: string,
    data: object = { stream_id: "s", delta: "Fixture output" },
  ) {
    this.dispatchEvent(
      new MessageEvent("headless", {
        data: JSON.stringify({
          id,
          type,
          group_id: "g",
          actor_id: actorId,
          ts: "2026-11-02T10:00:00Z",
          data,
        }),
      }),
    );
  }
}

async function withStream(
  actors: Actor[],
  run: (stream: Stream, updateServer: (actor: Actor) => void) => Promise<void>,
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const original = useGroupStore.getState();
  useGroupStore.setState({ selectedGroupId: "g", actors, chatByGroup: {} });
  let serverActors = actors;
  vi.spyOn(api, "fetchActors").mockImplementation(async () => ({
    ok: true,
    result: { actors: serverActors },
  }));
  const sources: { path: string; stream: Stream }[] = [];
  network.open.mockImplementation((path: string) => {
    const stream = new Stream();
    sources.push({ path, stream });
    return stream;
  });
  let connection: ReturnType<typeof useSSE>;
  function Probe() {
    connection = useSSE({
      activeTabRef: { current: actors[0].id },
      chatAtBottomRef: { current: true },
      actorsRef: { current: actors },
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Probe />));
    await act(async () => connection.connectStream("g"));
    await run(
      sources.find((source) => source.path.includes("/headless/stream"))!.stream,
      (actor) => {
        serverActors = serverActors.map((item) => (item.id === actor.id ? actor : item));
      },
    );
  } finally {
    await act(async () => root.unmount());
    useGroupStore.setState(original, true);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    network.open.mockReset();
  }
}

it("refreshes each confirmation PTY on lifecycle events but not on surrounding output", async () => {
  const events = [
    "headless.session.started",
    "headless.session.stopped",
    "headless.session.exited",
    "headless.turn.failed",
  ];
  const actors: Actor[] = events.map((type) => ({
    id: "claude-" + type,
    runtime: "claude",
    runner: "pty",
    running: true,
    runtime_state_source: "terminal",
    runtime_confirmation_required: true,
  }));
  await withStream(actors, async (stream, updateServer) => {
    for (const [index, type] of events.entries()) {
      const actor = actors[index];
      const admitted = type === "headless.session.started";
      updateServer({
        ...actor,
        runtime_confirmation_required: false,
        running: admitted,
        runtime_state_source: admitted ? "managed_session" : "terminal",
      });
      await act(async () => stream.emit(actor.id, "delta", "headless.message.delta"));
      expect(api.fetchActors, type).toHaveBeenCalledTimes(index);
      await act(async () => stream.emit(actor.id, "lifecycle", type));
      expect(api.fetchActors, type).toHaveBeenCalledTimes(index + 1);
      expect(
        useGroupStore.getState().actors.find((item) => item.id === actor.id),
        type,
      ).toMatchObject({ runtime_confirmation_required: false, running: admitted });
      await act(async () => stream.emit(actor.id, "later-delta", "headless.message.delta"));
      expect(api.fetchActors, type).toHaveBeenCalledTimes(index + 1);
    }
  });
});

it("reads each runtime pause only when its closed confirmation arrives", async () => {
  const reasons = [
    { runtime: "claude", runner: "pty", reason: "interactive_confirmation_ended" },
    { runtime: "qoder", runner: "headless", reason: "qoder_login_required" },
    { runtime: "vibe", runner: "headless", reason: "vibe_credentials_required" },
  ] as const;
  const actors: Actor[] = reasons.map(({ runtime, runner }) => ({
    id: runtime,
    runtime,
    runner,
    running: false,
    effective_working_updated_at: "2026-11-02T09:00:00Z",
  }));
  await withStream(actors, async (stream, updateServer) => {
    for (const [index, { reason }] of reasons.entries()) {
      const actor = actors[index];
      updateServer({ ...actor, runtime_confirmation_paused: true });
      await act(async () => stream.emit(actor.id, "ordinary-exit", "headless.session.exited", {}));
      expect(api.fetchActors, reason).toHaveBeenCalledTimes(index);
      await act(async () => stream.emit(actor.id, "closed", "headless.session.exited", { reason }));
      expect(api.fetchActors, reason).toHaveBeenCalledTimes(index + 1);
      expect(
        useGroupStore.getState().actors.find((item) => item.id === actor.id)
          ?.runtime_confirmation_paused,
        reason,
      ).toBe(true);
    }
  });
});
