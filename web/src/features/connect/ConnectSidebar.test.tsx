// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { ConnectSidebar } from "./ConnectSidebar";
import type { ConnectWorkbench } from "./useConnectWorkbench";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it("shows a missing address in the row and keeps sign-in specific to addressable instances", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const select = vi.fn();
  const workbench = {
    instances: [
      { instance_id: "pending", device_id: "device", display_name: "Remote", public_origin: null },
      {
        instance_id: "ready",
        device_id: "other",
        display_name: "Studio",
        public_origin: "https://studio.test",
      },
    ],
    collapsedInstances: [],
    listings: {
      pending: {
        deviceId: "device",
        origin: null,
        checkedAt: Date.now(),
        groups: [{ group_id: "old", title: "Previously open group", running: true }],
      },
    },
    selected: null,
    select,
  } as unknown as ConnectWorkbench;
  try {
    await act(async () =>
      root.render(<ConnectSidebar workbench={workbench} collapsed={false} onSelected={() => {}} />),
    );
    await act(async () => host.querySelector<HTMLButtonElement>("button[aria-controls]")!.click());
    const [pending, ready] = host.querySelectorAll<HTMLButtonElement>("button[title]");
    expect(pending.textContent).toContain("connect.noRemoteAccess");
    expect(host.textContent).not.toContain("Previously open group");
    expect(pending.getAttribute("aria-label")).toContain("Remote · connect.noRemoteAccess");
    expect(pending.querySelector(".lucide-lock-keyhole")).toBeNull();
    expect(ready.getAttribute("aria-label")).toContain("Studio · connect.signIn");
    expect(ready.querySelector(".lucide-lock-keyhole")).not.toBeNull();
    await act(async () => pending.click());
    expect(select).toHaveBeenCalledExactlyOnceWith("pending", "");
    await act(async () =>
      root.render(<ConnectSidebar workbench={workbench} collapsed onSelected={() => {}} />),
    );
    expect(host.querySelector<HTMLButtonElement>("button[title]")?.title).toContain(
      "connect.noRemoteAccess",
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("opens a remote Group's connections through its own instance navigation", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host),
    select = vi.fn(),
    onSelected = vi.fn();
  const instance = {
    instance_id: "remote",
    device_id: "remote-device",
    public_origin: "https://remote.test",
    display_name: "Remote",
  };
  const workbench = {
    instances: [instance],
    collapsedInstances: [],
    selected: null,
    select,
    listings: {
      remote: {
        deviceId: instance.device_id,
        origin: instance.public_origin,
        checkedAt: Date.now(),
        groups: [{ group_id: "other-group", title: "Remote Group", running: true }],
      },
    },
  } as unknown as ConnectWorkbench;
  try {
    await act(async () =>
      root.render(
        <ConnectSidebar workbench={workbench} collapsed={false} onSelected={onSelected} />,
      ),
    );
    const sectionToggle = host.querySelector<HTMLButtonElement>("button[aria-controls]")!;
    const content = document.getElementById(sectionToggle.getAttribute("aria-controls")!)!;
    expect(sectionToggle.getAttribute("aria-expanded")).toBe("false");
    expect(content.hidden).toBe(true);
    expect(select).not.toHaveBeenCalled();
    await act(async () => sectionToggle.click());
    expect(sectionToggle.getAttribute("aria-expanded")).toBe("true");
    expect(content.hidden).toBe(false);
    await act(async () => sectionToggle.click());
    expect(sectionToggle.getAttribute("aria-expanded")).toBe("false");
    expect(content.hidden).toBe(true);
    expect(select).not.toHaveBeenCalled();
    await act(async () => sectionToggle.click());
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
    await act(async () => trigger.click());
    expect(select).not.toHaveBeenCalled();
    const action = document.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
    expect(action.textContent).toBe("groupConnections.title");
    await act(async () => action.click());
    expect(select).toHaveBeenCalledExactlyOnceWith("remote", "other-group", "connections");
    expect(onSelected).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
