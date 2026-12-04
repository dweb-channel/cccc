// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { useScrimEntry } from "./useScrimEntry";

let host: HTMLDivElement;
let root: Root;
let clock = 0;

function Scrim({
  name,
  open = true,
  hidden = false,
}: {
  name: string;
  open?: boolean;
  hidden?: boolean;
}) {
  const ref = useScrimEntry<HTMLDivElement>(open);
  return hidden ? null : <div ref={ref} data-name={name} />;
}

const entering = (name: string) =>
  host.querySelector(`[data-name="${name}"]`)?.hasAttribute("data-scrim-enter");

const render = (node: React.ReactNode) => act(async () => root.render(node));

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  // Each test starts long after the previous one hid its last scrim.
  clock += 10_000;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

describe("useScrimEntry", () => {
  it("marks only while the fade runs, so turning motion back on does not fade an open scrim", async () => {
    await render(<Scrim name="menu" />);
    expect(entering("menu")).toBe(true);
    act(() => {
      host.querySelector('[data-name="menu"]')!.dispatchEvent(new Event("animationend"));
    });
    expect(entering("menu")).toBe(false);
  });
});
