// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useHoverIntent } from "./useHoverIntent";

type Api = ReturnType<typeof useHoverIntent>;

let root: Root;
let host: HTMLDivElement;
let api: Api;
const setOpen = vi.fn();

function Probe({ openDelayMs, closeDelayMs }: { openDelayMs?: number; closeDelayMs?: number }) {
  api = useHoverIntent(setOpen, { openDelayMs, closeDelayMs });
  return null;
}

async function mount(options: { openDelayMs?: number; closeDelayMs?: number } = {}) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<Probe {...options} />));
}

beforeEach(() => {
  vi.useFakeTimers();
  setOpen.mockClear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("useHoverIntent", () => {
  it("keeps the menu open when the pointer crosses into it before the close delay", async () => {
    await mount({ closeDelayMs: 220 });

    act(() => api.scheduleClose());
    act(() => void vi.advanceTimersByTime(150));
    act(() => api.cancel());
    act(() => void vi.advanceTimersByTime(500));

    expect(setOpen).not.toHaveBeenCalled();
  });
});
