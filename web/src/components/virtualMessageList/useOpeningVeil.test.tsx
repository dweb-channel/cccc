// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { OPENING_LIMIT_MS, OPENING_STILL_FRAMES, useOpeningVeil } from "./useOpeningVeil";

let host: HTMLDivElement;
let root: Root;
let frames: FrameRequestCallback[];
let now: number;
let place: { scrollTop: number; scrollHeight: number };

function Probe({ waiting }: { waiting: boolean }) {
  const scroller = useRef<HTMLDivElement>(null);
  const opening = useOpeningVeil(scroller, waiting);
  return <div ref={scroller} data-opening={opening ? "yes" : "no"} />;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  frames = [];
  now = 0;
  place = { scrollTop: 0, scrollHeight: 0 };
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(HTMLElement.prototype, "scrollTop", "get").mockImplementation(() => place.scrollTop);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
    () => place.scrollHeight,
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Runs the frames due now, as one browser frame would. */
async function frame(ms = 16) {
  now += ms;
  const due = frames.splice(0);
  await act(async () => due.forEach((callback) => callback(now)));
}
const opening = () => host.firstElementChild?.getAttribute("data-opening");

it("waits for a view that is still reading its messages, but never past the limit", async () => {
  await act(async () => root.render(<Probe waiting />));
  for (let i = 0; i < OPENING_STILL_FRAMES * 3; i += 1) await frame();
  expect(opening()).toBe("yes");
  await frame(OPENING_LIMIT_MS);
  expect(opening()).toBe("no");
});
