import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vite-plus/test";

const script = readFileSync(new URL("../../../public/push/sw.js", import.meta.url), "utf8");

type WorkerEvent = {
  data?: { json(): unknown };
  notification?: { title?: string; body?: string; tag?: string; data: unknown; close?(): void };
  waitUntil(promise: Promise<unknown>): void;
};

function worker() {
  const handlers = new Map<string, (event: WorkerEvent) => void>();
  const showNotification = vi.fn().mockResolvedValue(undefined);
  const matchAll = vi.fn().mockResolvedValue([]);
  const openWindow = vi.fn().mockResolvedValue(undefined);
  class FakeChannel {
    port1 = { onmessage: (_event: { data: unknown }) => {}, close: () => {} };
    port2 = {
      postMessage: (data: unknown) => queueMicrotask(() => this.port1.onmessage({ data })),
    };
  }
  runInNewContext(script, {
    self: {
      location: { origin: "https://cccc.example" },
      registration: { showNotification },
      clients: { matchAll, openWindow },
      addEventListener: (name: string, handler: (event: WorkerEvent) => void) => {
        handlers.set(name, handler);
      },
    },
    URL,
    MessageChannel: FakeChannel,
    setTimeout,
    clearTimeout,
    Date,
  });
  return { handlers, showNotification, matchAll, openWindow };
}

async function click(handler: (event: WorkerEvent) => void, target: unknown) {
  let completion: Promise<unknown> | undefined;
  const close = vi.fn();
  handler({
    notification: { data: target, close },
    waitUntil: (promise: Promise<unknown>) => {
      completion = promise;
    },
  });
  expect(completion).toBeDefined();
  await completion;
  expect(close).toHaveBeenCalledOnce();
}

describe("push-only service worker", () => {
  // The former capability center address now opens the workbench, which can show the message.

  it("does not replace a focused page that cannot acknowledge the click", async () => {
    vi.useFakeTimers();
    try {
      const w = worker();
      const focus = vi.fn().mockResolvedValue({});
      const postMessage = vi.fn();
      w.matchAll.mockResolvedValue([{ url: "https://cccc.example/ui/", focus, postMessage }]);
      const completion = click(w.handlers.get("notificationclick")!, {
        group_id: "g-1",
        event_id: "event-1",
      });
      await vi.advanceTimersByTimeAsync(651);
      await completion;
      expect(focus).toHaveBeenCalledOnce();
      expect(postMessage).toHaveBeenCalledOnce();
      expect(w.openWindow).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not open another window if the accepted page cannot be focused", async () => {
    const w = worker();
    const focus = vi.fn().mockRejectedValue(new Error("focus denied"));
    const postMessage = vi.fn((_: unknown, ports: { postMessage(data: unknown): void }[]) => {
      ports[0].postMessage({ handled: true });
    });
    w.matchAll.mockResolvedValue([{ url: "https://cccc.example/ui/", focus, postMessage }]);
    await click(w.handlers.get("notificationclick")!, { group_id: "g-1", event_id: "event-1" });
    expect(focus).toHaveBeenCalledOnce();
    expect(w.openWindow).not.toHaveBeenCalled();
  });

  it("does not replace an existing page if focus and acknowledgement fail", async () => {
    vi.useFakeTimers();
    try {
      const w = worker();
      const focus = vi.fn().mockRejectedValue(new Error("focus denied"));
      w.matchAll.mockResolvedValue([
        { url: "https://cccc.example/ui/", focus, postMessage: vi.fn() },
      ]);
      const completion = click(w.handlers.get("notificationclick")!, {
        group_id: "g-1",
        event_id: "event-1",
      });
      await vi.advanceTimersByTimeAsync(651);
      await completion;
      expect(w.openWindow).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("hands the target to an open page that a slow lookup finds late", async () => {
    vi.useFakeTimers();
    try {
      const w = worker();
      const focus = vi.fn().mockRejectedValue(new Error("focus denied"));
      const postMessage = vi.fn();
      w.matchAll.mockReturnValue(
        new Promise((resolve) =>
          setTimeout(
            () => resolve([{ url: "https://cccc.example/ui/", focus, postMessage }]),
            20_000,
          ),
        ),
      );
      const completion = click(w.handlers.get("notificationclick")!, {
        group_id: "g-1",
        event_id: "event-1",
      });
      await vi.advanceTimersByTimeAsync(20_001);
      await completion;
      expect(focus).toHaveBeenCalledOnce();
      expect(postMessage).toHaveBeenCalledOnce();
      expect(postMessage.mock.calls[0][0]).toEqual(
        expect.objectContaining({ type: "cccc:push:open", group_id: "g-1", event_id: "event-1" }),
      );
      expect(w.openWindow).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves the page alone when the lookup ends after a page would act on the click", async () => {
    vi.useFakeTimers();
    try {
      const w = worker();
      const focus = vi.fn().mockResolvedValue({});
      const postMessage = vi.fn();
      w.matchAll.mockReturnValue(
        new Promise((resolve) =>
          setTimeout(
            () => resolve([{ url: "https://cccc.example/ui/", focus, postMessage }]),
            650 + 60_000 + 1,
          ),
        ),
      );
      const completion = click(w.handlers.get("notificationclick")!, {
        group_id: "g-1",
        event_id: "event-1",
      });
      await vi.advanceTimersByTimeAsync(650 + 60_000 + 2);
      await completion;
      expect(focus).not.toHaveBeenCalled();
      expect(postMessage).not.toHaveBeenCalled();
      expect(w.openWindow).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens the workbench when a notification target is empty or contains a control character", async () => {
    for (const target of ["", "event\0-1"]) {
      const w = worker();
      await click(w.handlers.get("notificationclick")!, { group_id: "g-1", event_id: target });
      expect(w.openWindow, JSON.stringify(target)).toHaveBeenCalledExactlyOnceWith(
        "https://cccc.example/ui/",
      );
    }
  });

  it("focuses an existing page instead of replacing it for a notification without a target", async () => {
    const w = worker();
    const focus = vi.fn().mockResolvedValue({});
    w.matchAll.mockResolvedValue([{ url: "https://cccc.example/ui/", focus }]);
    await click(w.handlers.get("notificationclick")!, null);
    expect(focus).toHaveBeenCalledOnce();
    expect(w.openWindow).not.toHaveBeenCalled();
  });
});
