// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";
import layout from "../../i18n/locales/zh/layout.json";
import settings from "../../i18n/locales/zh/settings.json";
import { ConnectRemotePanel } from "./ConnectRemotePanel";
import { ConnectSidebar } from "./ConnectSidebar";
import { useConnectWorkbench } from "./useConnectWorkbench";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("../../services/api/base", () => ({ apiJson: request }));
const i18n = createInstance();
const admin = async () => true;
let host: HTMLDivElement, root: Root;

function Workbench() {
  const workbench = useConnectWorkbench(true, admin);
  return (
    <>
      <ConnectSidebar workbench={workbench} collapsed={false} onSelected={() => {}} />
      {workbench.selected && <ConnectRemotePanel workbench={workbench} onOpenSidebar={() => {}} />}
    </>
  );
}

beforeAll(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await i18n.init({
    lng: "zh",
    resources: { zh: { layout, settings } },
    interpolation: { escapeValue: false },
  });
});

beforeEach(async () => {
  const instances = [
    ["entry", "Office"],
    ["remote-aaaaaa", "Studio"],
    ["remote-bbbbbb", "Studio"],
    ["remote-cccccc", "Office"],
    ["remote-dddddd", "Laptop"],
  ].map(([id, name]) => ({
    instance_id: id,
    device_id: id,
    display_name: name,
    public_origin: null,
  }));
  request
    .mockReset()
    .mockResolvedValue({
      ok: true,
      result: {
        connect: {
          account_origin: "https://account.test",
          device_id: "entry",
          instance_id: "entry",
          directory: {
            account_id: "owner",
            expires_at: new Date(Date.now() + 120000).toISOString(),
            instances,
          },
        },
      },
    });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <Workbench />
      </I18nextProvider>,
    ),
  );
  await act(async () => host.querySelector<HTMLButtonElement>("[aria-controls]")!.click());
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function select(label: string) {
  const row = host.querySelector<HTMLButtonElement>(`button[aria-label="${label} · 缺少远程地址"]`);
  expect(row).not.toBeNull();
  await act(async () => row!.click());
  return host.querySelector<HTMLElement>('[data-testid="connect-remote-panel"]')!;
}

it("uses the selected sidebar name in the setup instructions even for names shared with the entry", async () => {
  for (const label of ["Studio · bbbbbb", "Office · cccccc", "Laptop"]) {
    const panel = await select(label);
    expect(panel.querySelector("section")?.textContent).toContain(`「${label}」`);
    expect(panel.firstElementChild?.textContent).toContain(label);
  }
});

it("shows the managed and self-hosted settings as separate routes on the target", async () => {
  const panel = await select("Laptop");
  expect(panel.textContent).toContain("设置 → 整个实例 → Web 访问");
  const routes = [...panel.querySelectorAll("li")].map((item) => item.textContent);
  expect(routes).toContainEqual(expect.stringContaining("「远程访问」"));
  expect(routes).toContainEqual(expect.stringContaining("公网 URL / 隧道 → 公网 URL"));
  expect(request.mock.calls.map(([path]) => path)).toEqual(["/api/v1/connect"]);
});
