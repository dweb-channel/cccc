// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { GroupStatusIndicator } from "./GroupStatusIndicator";
import { type GroupStatus } from "../../utils/groupStatus";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function render(status: GroupStatus, connectionStatus?: "connecting" | "disconnected") {
  await act(async () =>
    root.render(<GroupStatusIndicator status={status} connectionStatus={connectionStatus} />),
  );
  return host.querySelector<HTMLElement>(".lcd-group-symbol")!;
}

// Without colour each state needs its own shape, drawn by CSS from the key.

it("marks a Group the daemon could not observe with a question mark and no run shape", async () => {
  const symbol = await render({ key: "unknown" });
  expect(symbol.dataset.lcdShape).toBeUndefined();
  expect(symbol.textContent).toBe("?");
  expect(symbol.getAttribute("aria-label")).toBe("statusUnknown");
});
