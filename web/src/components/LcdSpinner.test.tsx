// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { LcdSpinner } from "./LcdSpinner";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const mark = () => host.querySelector<SVGSVGElement>("svg.lcd-spinner");

it("ends the wait without a flash when the work finishes first", async () => {
  await act(async () =>
    root.render(
      <LcdSpinner>
        <i data-own-icon />
      </LcdSpinner>,
    ),
  );
  await act(async () => vi.advanceTimersByTime(100));
  await act(async () => root.render(<i data-own-icon />));
  await act(async () => vi.advanceTimersByTime(500));
  expect(mark()).toBeNull();
  expect(host.querySelector("[data-own-icon]")).not.toBeNull();
});
