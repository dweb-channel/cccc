// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { LedgerEvent } from "../../types";

const api = vi.hoisted(() => ({
  fetchPinnedIds: vi.fn(),
  fetchPinnedMessages: vi.fn(),
  setMessagePinned: vi.fn(),
}));
vi.mock("../../services/api/pins", () => api);

import { setPinned, usePinStore } from "./pinStore";
import { usePinnedMessages } from "./usePinnedMessages";

type View = ReturnType<typeof usePinnedMessages>;
let view: View;

function Probe({ groupId, active }: { groupId: string; active: boolean }) {
  view = usePinnedMessages(groupId, active);
  return null;
}

const message = (id: string): LedgerEvent => ({
  id,
  kind: "chat.message",
  group_id: "g1",
  by: "worker",
  data: { text: id },
});
const at = "2026-11-03T00:00:00Z";

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  usePinStore.setState({ groups: {} });
  vi.clearAllMocks();
});

async function mount(active: boolean) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Probe groupId="g1" active={active} />));
  return {
    rerender: (next: boolean) => act(async () => root.render(<Probe groupId="g1" active={next} />)),
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

it("keeps an unpinned row until the view is left, and drops the notice for a removed pin", async () => {
  api.fetchPinnedMessages.mockResolvedValue({
    ok: true,
    result: {
      pins: [
        { event_id: "m1", pinned_at: at, event: message("m1") },
        { event_id: "gone", pinned_at: at, event: null },
      ],
    },
  });
  const probe = await mount(true);
  try {
    expect(view.events.map((event) => event.id)).toEqual(["m1"]);
    expect(view.unavailable).toEqual(["gone"]);
    api.setMessagePinned
      .mockResolvedValueOnce({ ok: true, result: { pins: [{ event_id: "gone", pinned_at: at }] } })
      .mockResolvedValueOnce({ ok: true, result: { pins: [] } });
    await act(async () => {
      await setPinned("g1", "m1", false);
    });
    expect(view.events.map((event) => event.id)).toEqual(["m1"]);
    expect(view.unavailable).toEqual(["gone"]);
    await act(async () => {
      await setPinned("g1", "gone", false);
    });
    expect(view.unavailable).toEqual([]);
    expect(api.fetchPinnedMessages).toHaveBeenCalledOnce();

    await probe.rerender(false);
    expect(view).toMatchObject({ active: false, events: [], unavailable: [] });
  } finally {
    await probe.unmount();
  }
});

it("keeps what it showed when reading again fails, under the error", async () => {
  api.fetchPinnedMessages.mockResolvedValueOnce({
    ok: true,
    result: { pins: [{ event_id: "m1", pinned_at: at, event: message("m1") }] },
  });
  const probe = await mount(true);
  try {
    api.fetchPinnedMessages.mockResolvedValueOnce({
      ok: false,
      error: { code: "NETWORK_ERROR", message: "offline" },
    });
    await act(async () => {
      view.refresh();
    });
    expect(view.error).toBe(true);
    expect(view.events.map((event) => event.id)).toEqual(["m1"]);
  } finally {
    await probe.unmount();
  }
});
