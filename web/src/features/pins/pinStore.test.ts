import { beforeEach, expect, it, vi } from "vite-plus/test";

const api = vi.hoisted(() => ({
  fetchPinnedIds: vi.fn(),
  fetchPinnedMessages: vi.fn(),
  setMessagePinned: vi.fn(),
}));
vi.mock("../../services/api/pins", () => api);

import { loadPinnedIds, setPinned, usePinStore } from "./pinStore";

const pin = (eventId: string) => ({ event_id: eventId, pinned_at: "2026-11-03T00:00:00Z" });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

beforeEach(() => {
  usePinStore.setState({ groups: {} });
  vi.clearAllMocks();
});

it("shares one read between overlapping loads of the same Group", async () => {
  const read = deferred<unknown>();
  api.fetchPinnedIds.mockReturnValue(read.promise);
  const first = loadPinnedIds("g1");
  const second = loadPinnedIds("g1");
  read.resolve({ ok: true, result: { pins: [pin("a")] } });
  await Promise.all([first, second]);
  expect(api.fetchPinnedIds).toHaveBeenCalledTimes(1);
});

it("hides pins where the daemon has none, and keeps what it shows after another failure", async () => {
  api.fetchPinnedIds.mockResolvedValueOnce({ ok: true, result: { pins: [pin("a")] } });
  await loadPinnedIds("g1");
  api.fetchPinnedIds.mockResolvedValueOnce({
    ok: false,
    error: { code: "NETWORK_ERROR", message: "offline" },
  });
  await loadPinnedIds("g1");
  expect(usePinStore.getState().groups.g1).toMatchObject({ ids: ["a"], unsupported: false });
  api.fetchPinnedIds.mockResolvedValueOnce({
    ok: false,
    error: { code: "unknown_op", message: "unknown op" },
  });
  await loadPinnedIds("g2");
  expect(usePinStore.getState().groups.g2).toMatchObject({ ids: [], unsupported: true });
});

it("reads the pins again after a failed change, once queued changes and reads have settled", async () => {
  // The Group's first read is under way when a change is refused and another one queues
  // behind it. The refusal sets that read aside, so the pins are read once more afterwards.
  const firstRead = deferred<unknown>();
  api.fetchPinnedIds
    .mockResolvedValue({ ok: true, result: { pins: [pin("a"), pin("c")] } })
    .mockReturnValueOnce(firstRead.promise);
  const loading = loadPinnedIds("g2");
  const queued = deferred<unknown>();
  api.setMessagePinned
    .mockResolvedValueOnce({ ok: false, error: { code: "pin_limit_reached", message: "limit" } })
    .mockReturnValueOnce(queued.promise);
  const refused = setPinned("g2", "b", true);
  const following = setPinned("g2", "c", true);
  await expect(refused).resolves.toMatchObject({ ok: false });
  firstRead.resolve({ ok: true, result: { pins: [pin("a")] } });
  await loading;
  expect(usePinStore.getState().groups.g2).toBeUndefined();
  // No second read while the queued change is still under way.
  await Promise.resolve();
  expect(api.fetchPinnedIds).toHaveBeenCalledTimes(1);
  queued.resolve({ ok: false, error: { code: "network", message: "lost" } });
  await following;
  await vi.waitFor(() => expect(usePinStore.getState().groups.g2?.ids).toEqual(["a", "c"]));
  // Each failed change asks for at most one more read, and a read never asks for another.
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(api.fetchPinnedIds.mock.calls.length).toBeLessThanOrEqual(3);
  expect(usePinStore.getState().groups.g2?.ids).toEqual(["a", "c"]);
});
