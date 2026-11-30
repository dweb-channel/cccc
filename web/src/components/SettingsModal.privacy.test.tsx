// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { SettingsModal } from "./SettingsModal";
import { writeSettingsLastLocation } from "./modals/settings/settingsLastLocation";
import { useModalStore } from "../stores";

vi.mock("./modals/settings/AccountTab", () => ({ AccountTab: () => <div>Account fixture</div> }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../services/api", async (original) => ({
  ...(await original<typeof import("../services/api")>()),
  fetchWebAccessSession: vi.fn(async () => ({
    ok: true,
    result: { web_access_session: { can_access_global_settings: true } },
  })),
  fetchObservability: vi.fn(async () => ({ ok: true, result: { observability: {} } })),
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let saved = false;
let failRead = false;
let failWrite = false;
let requests: Array<{ method: string; body: unknown }>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  saved = false;
  failRead = false;
  failWrite = false;
  requests = [];
  useModalStore.setState({ settingsTarget: null });
  writeSettingsLastLocation({ scope: "global", groupTab: "guidance", globalTab: "account" });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method || "GET";
      if (!String(url).endsWith("/api/v1/privacy"))
        return new Response(JSON.stringify({ ok: true, result: {} }));
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ method, body });
      if ((method === "GET" && failRead) || (method === "PUT" && failWrite)) {
        return new Response(
          JSON.stringify({
            ok: false,
            error: { code: "io_error", message: "fixture configuration error" },
          }),
        );
      }
      if (method === "PUT") saved = body.antigravity_hooks;
      return new Response(
        JSON.stringify({ ok: true, result: { privacy: { antigravity_hooks: saved } } }),
      );
    }),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function open() {
  await act(async () =>
    root.render(
      <SettingsModal
        codexVoice={{} as import("../features/codexVoice/useCodexVoiceShell").CodexVoiceShellState}
        isOpen
        onClose={() => {}}
        settings={null}
        onUpdateSettings={async () => {}}
        busy={false}
        isDark={false}
      />,
    ),
  );
  const button = Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent === "tabs.privacy",
  );
  expect(button, "Privacy is available in This instance above Account").toBeDefined();
  await act(async () => button!.click());
  // Flush the existing lazy tab boundary.
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}
function toggle() {
  return host.querySelector<HTMLInputElement>('input[role="switch"]')!;
}
async function clickToggle() {
  await act(async () => toggle().click());
}

describe("instance privacy", () => {
  it("reads the default off state and persists consent and opt-out through the API", async () => {
    await open();
    expect(toggle()).not.toBeNull();
    expect(toggle().checked).toBe(false);
    expect(requests).toEqual([{ method: "GET", body: undefined }]);
    await clickToggle();
    expect(toggle().checked).toBe(true);
    expect(requests.at(-1)).toEqual({ method: "PUT", body: { antigravity_hooks: true } });
    await clickToggle();
    expect(toggle().checked).toBe(false);
    expect(requests.at(-1)).toEqual({ method: "PUT", body: { antigravity_hooks: false } });
  });

  it("withholds changes on read failure and preserves consent when cleanup fails", async () => {
    failRead = true;
    await open();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "fixture configuration error",
    );
    expect(toggle()?.disabled ?? true).toBe(true);
    failRead = false;
    saved = true;
    const retry = Array.from(host.querySelectorAll("button")).find(
      (button) => button.textContent === "common:retry",
    );
    expect(retry).toBeDefined();
    await act(async () => retry!.click());
    expect(toggle().checked).toBe(true);
    failWrite = true;
    await clickToggle();
    expect(toggle().checked).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "fixture configuration error",
    );
  });
});
