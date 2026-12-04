// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { WebModelConnector, WebModelView } from "../../../services/api";
const mocks = vi.hoisted(() => ({
  browser: vi.fn(),
  connectors: vi.fn(),
  create: vi.fn(),
  rotate: vi.fn(),
  revoke: vi.fn(),
  panel: vi.fn(),
  copy: vi.fn(),
}));
vi.mock("../../../utils/copy", () => ({ copyTextToClipboard: mocks.copy }));
vi.mock("react-i18next", () => ({
  // Shows the interpolated URL, so tests can tell which address a notice names.
  useTranslation: () => ({
    t: (k: string, o?: { url?: string }) => (o?.url ? `${k}<${o.url}>` : k),
  }),
}));
vi.mock("../../../services/api", () => ({
  fetchWebModelConnectors: () => mocks.connectors(),
  sharedWebModelBrowser: (...args: unknown[]) => mocks.browser(...args),
  createWebModelConnector: (...args: unknown[]) => mocks.create(...args),
  rotateWebModelConnector: (...args: unknown[]) => mocks.rotate(...args),
  revokeWebModelConnector: (...args: unknown[]) => mocks.revoke(...args),
  sharedWebModelBrowserWebSocketUrl: () => "ws://fixture/shared",
}));
vi.mock("../../browser/ProjectedBrowserSurfacePanel", () => ({
  ProjectedBrowserSurfacePanel: (props: unknown) => {
    mocks.panel(props);
    return <div data-testid="viewer" />;
  },
}));
import WebModelConnectorsTab from "./WebModelConnectorsTab";
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
const empty = {
  ok: true,
  result: {
    connectors: [] as WebModelConnector[],
    connector_base_url: "https://cccc.example.test",
  },
};
const existing = { connector_id: "shared", bound_actor_count: 2 };
const created = {
  ok: true,
  result: {
    connector: { ...existing, connector_url_path_token: "https://fixture.test/token/test-only" },
  },
};
describe("shared Web Model login and connector", () => {
  let host: HTMLDivElement, root: Root;
  const setupCase = () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.resetAllMocks();
    HTMLElement.prototype.scrollIntoView = vi.fn();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    mocks.connectors.mockResolvedValue(empty);
    mocks.browser.mockResolvedValue({ ok: true, result: { browser_session: { active: false } } });
    mocks.create.mockResolvedValue(created);
    mocks.rotate.mockResolvedValue(created);
    mocks.copy.mockResolvedValue(true);
  };
  beforeEach(setupCase);
  const teardownCase = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  afterEach(teardownCase);
  const button = (name: string) =>
    Array.from(host.querySelectorAll("button")).find(
      (b) => !b.closest("[hidden]") && b.textContent === `webModelShared.${name}`,
    )!;
  it("keeps the label and status mark consistent", async () => {
    let firstIter = true;
    for (const [state, browser, dot] of [
      ["verification", { active: true, verification_required: true, ready: true }, "attention"],
      ["ready", { active: true, ready: true }, "active"],
      ["openState", { active: true }, "active"],
      ["loginRequired", { active: true, login_required: true }, "inactive"],
      ["closed", { active: false }, "inactive"],
    ]) {
      if (!firstIter) {
        await teardownCase();
        await setupCase();
      }
      firstIter = false;
      mocks.browser.mockResolvedValue({ ok: true, result: { browser_session: browser } });
      await act(async () => root.render(<WebModelConnectorsTab isDark={false} />));
      const label = host.querySelector(`[data-login-state="${state}"]`);
      expect(label?.textContent).toContain(`webModelShared.${state}`);
      expect(label?.querySelector("[data-status-dot]")?.getAttribute("data-status-dot")).toBe(dot);
    }
  });
  it("can set up shared login without any Actor and does not start a browser on mount", async () => {
    await act(async () => root.render(<WebModelConnectorsTab isDark={false} />));
    expect(mocks.browser).toHaveBeenCalledExactlyOnceWith("status", false, "chatgpt_web");
    expect(mocks.create).not.toHaveBeenCalled();
    expect(host.querySelector("[data-testid=viewer]")).toBeNull();
    mocks.browser.mockResolvedValue({
      ok: true,
      result: { browser_session: { active: true, verification_required: true } },
    });
    await act(async () => button("open").click());
    expect(mocks.browser).toHaveBeenLastCalledWith("open", false, "chatgpt_web");
    expect(host.textContent).toContain("webModelShared.verification");
    expect(host.querySelector("[data-testid=viewer]")).not.toBeNull();
    await act(async () => button("open").click());
    expect(mocks.browser.mock.calls.every((c) => c[0] !== "close")).toBe(true);
  });
  it("checking login does not refresh or replace the browser viewer", async () => {
    mocks.browser.mockResolvedValue({ ok: true, result: { browser_session: { active: true } } });
    await act(async () => root.render(<WebModelConnectorsTab isDark={false} />));
    const viewer = host.querySelector("[data-testid=viewer]");
    await act(async () => button("check").click());
    expect(mocks.browser).toHaveBeenLastCalledWith("status", true, "chatgpt_web");
    expect(host.querySelector("[data-testid=viewer]")).toBe(viewer);
    expect(mocks.panel.mock.calls.every(([props]) => props.refreshNonce === 0)).toBe(true);
  });
  it("focuses without starting a login or changing credentials", async () => {
    let firstIter = true;
    for (const section of ["login", "connector"] as const) {
      if (!firstIter) {
        await teardownCase();
        await setupCase();
      }
      firstIter = false;
      await act(async () =>
        root.render(<WebModelConnectorsTab isDark={false} focusTarget={{ section, nonce: 1 }} />),
      );
      await vi.waitFor(() =>
        expect(document.activeElement).toBe(
          host.querySelector(`[data-web-model-section="${section}"]`),
        ),
      );
      expect(mocks.browser.mock.calls.every((call) => call[0] === "status")).toBe(true);
      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.revoke).not.toHaveBeenCalled();
    }
  });
  it("requires explicit confirmation for credential rotation and preserves error visibility", async () => {
    mocks.connectors.mockResolvedValue({
      ok: true,
      result: {
        connectors: [{ connector_id: "shared", bound_actor_count: 2 }],
        connector_base_url: "https://cccc.example.test",
      },
    });
    mocks.rotate.mockResolvedValue({ ok: false, error: { message: "Save failed" } });
    await act(async () => root.render(<WebModelConnectorsTab isDark={true} />));
    expect(host.textContent).toContain("webModelShared.notSeen");
    expect(host.querySelector("details")?.open).toBe(false);
    await act(async () => {
      host.querySelector("summary")!.click();
    });
    await act(async () => button("rotate").click());
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.rotate).not.toHaveBeenCalled();
    await act(async () => button("confirm").click());
    expect(mocks.rotate).toHaveBeenCalledExactlyOnceWith("chatgpt_web");
    expect(mocks.create).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Save failed");
    expect(host.textContent).toContain("2 webModelShared.pairedActors");
  });
  it("keeps a failed network load closed to writes until a successful retry", async () => {
    const failure = "network";
    if (failure === "network") mocks.connectors.mockRejectedValueOnce(new Error("Read failed"));
    else mocks.connectors.mockResolvedValueOnce({ ok: false, error: { message: "Read failed" } });
    await act(async () => root.render(<WebModelConnectorsTab isDark={false} />));
    expect(host.textContent).toContain("Read failed");
    expect(button("create").disabled).toBe(true);
    await act(async () => button("create").click());
    expect(mocks.create).not.toHaveBeenCalled();
    await act(async () => {
      Array.from(host.querySelectorAll("button"))
        .find((b) => b.textContent === "common:retry")!
        .click();
    });
    expect(host.textContent).not.toContain("Read failed");
    expect(button("create").disabled).toBe(false);
    await act(async () => button("create").click());
    expect(mocks.create).toHaveBeenCalledOnce();
    expect(button("copy")).toBeDefined();
  });
  it("ignores a superseded activation's read after a new credential is created", async () => {
    const old = deferred<typeof empty>();
    mocks.connectors.mockReturnValueOnce(old.promise);
    await act(async () => root.render(<WebModelConnectorsTab isDark={false} />));
    await act(async () => root.render(<WebModelConnectorsTab isDark={false} isActive={false} />));
    await act(async () => root.render(<WebModelConnectorsTab isDark={false} />));
    await act(async () => button("create").click());
    await act(async () => old.resolve(empty));
    expect(button("copy")).toBeDefined();
    expect(button("create")).toBeUndefined();
  });
  it("submits only one credential mutation before React renders the busy state", async () => {
    await act(async () => root.render(<WebModelConnectorsTab isDark={false} />));
    const write = deferred<typeof created>();
    mocks.create.mockReturnValue(write.promise);
    await act(async () => {
      button("create").click();
      button("create").click();
    });
    expect(mocks.create).toHaveBeenCalledOnce();
    await act(async () => write.resolve(created));
  });
  it("switches providers from the page tabs, including with arrow keys", async () => {
    const onProviderChange = vi.fn();
    await act(async () =>
      root.render(<WebModelConnectorsTab isDark={false} onProviderChange={onProviderChange} />),
    );
    const tabs = Array.from(host.querySelectorAll('[role="tablist"] [role="tab"]'));
    expect(tabs.map((tab) => [tab.textContent, tab.getAttribute("aria-selected")])).toEqual([
      ["ChatGPT", "true"],
      ["Grok Bot", "false"],
      ["Dots", "false"],
    ]);
    await act(async () => {
      tabs[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(onProviderChange).toHaveBeenCalledExactlyOnceWith("grok_web");
  });
  it("moves focus from the hidden Dots management action to ChatGPT (controlled=true)", async () => {
    const controlled = true;
    function SettingsFixture() {
      const [provider, setProvider] = useState<WebModelView>("chatgpt_web");
      return (
        <WebModelConnectorsTab
          isDark={false}
          {...(controlled ? { provider, onProviderChange: setProvider } : {})}
        />
      );
    }
    await act(async () => root.render(<SettingsFixture />));
    const tabs = Array.from(
      host.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]'),
    );
    await act(async () => tabs[2].click());
    const manage = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
      (element) =>
        !element.closest("[hidden]") && element.textContent === "dotsSettings.manageConnector",
    )!;
    manage.focus();
    expect(document.activeElement).toBe(manage);
    await act(async () => manage.click());
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(manage.closest("[hidden]")).not.toBeNull();
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(
        host.querySelector('[data-web-model-section="connector"]'),
      ),
    );
    expect(mocks.browser.mock.calls.every((call) => call[0] === "status")).toBe(true);
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it(" : %j with connector URL %j says ", async () => {
    let firstIter = true;
    for (const [provider, base, connectorUrl, expected] of [
      ["chatgpt_web", { connector_base_url: "" }, null, "webModelShared.publicUrlMissing"],
      [
        "chatgpt_web",
        { connector_base_url: "http://cccc.example.test/" },
        null,
        "webModelShared.publicUrlInvalid<http://cccc.example.test>",
      ],
      [
        "chatgpt_web",
        { connector_base_url: "data:text/plain,cccc" },
        null,
        "webModelShared.publicUrlMissing",
      ],
      [
        "grok_web",
        { connector_base_url: "http://cccc.example.test" },
        null,
        "grokShared.publicUrlInvalid<http://cccc.example.test>",
      ],
    ] as const) {
      if (!firstIter) {
        await teardownCase();
        await setupCase();
      }
      firstIter = false;
      mocks.connectors.mockResolvedValue({
        ok: true,
        result: {
          connectors: connectorUrl ? [{ ...existing, provider, connector_url: connectorUrl }] : [],
          ...base,
        },
      });
      await act(async () =>
        root.render(<WebModelConnectorsTab isDark={false} provider={provider} />),
      );
      const page = host.querySelector("div:not([hidden]) > [data-settings-page]")!;
      const notices = Array.from(page.querySelectorAll('[data-settings-notice="warning"]'))
        .map((notice) => notice.textContent)
        .filter((text) => text?.includes("publicUrl"));
      expect(notices).toEqual([expected]);
    }
  });
  it("reports a failed load in one alert that carries its retry", async () => {
    mocks.connectors.mockResolvedValueOnce({ ok: false, error: { message: "Read failed" } });
    await act(async () => root.render(<WebModelConnectorsTab isDark={false} />));
    const alert = host.querySelector('div:not([hidden]) [role="alert"]')!;
    expect(alert.getAttribute("data-settings-notice")).toBe("error");
    expect(alert.textContent).toBe("Read failedcommon:retry");
  });
  it("scopes provider actions and keeps one-time URLs when switching providers", async () => {
    await act(async () => root.render(<WebModelConnectorsTab isDark={false} />));
    await act(async () => button("create").click());
    expect(mocks.create).toHaveBeenLastCalledWith("chatgpt_web");
    mocks.connectors.mockResolvedValue({
      ok: true,
      result: { connectors: [existing], connector_base_url: "https://cccc.example.test" },
    });
    const select = (name: string) =>
      Array.from(host.querySelectorAll("button")).find((b) => b.textContent === name)!;
    await act(async () => select("Grok Bot").click());
    expect(mocks.browser.mock.calls.every((call) => call[2] === "chatgpt_web")).toBe(true);
    expect(button("login")).toBeUndefined();
    expect(button("copy")).toBeUndefined();
    expect(button("create").disabled).toBe(false);
    await act(async () => button("create").click());
    expect(mocks.create).toHaveBeenLastCalledWith("grok_web");
    await act(async () => select("ChatGPT").click());
    expect(button("copy")).toBeDefined();
    await act(async () => button("copy").click());
    expect(mocks.copy).toHaveBeenLastCalledWith("https://fixture.test/token/test-only");
  });
  it("lays out the one manual ChatGPT plugin step with every value one click away", async () => {
    await act(async () => root.render(<WebModelConnectorsTab isDark={false} />));
    await act(async () => button("create").click());
    const card = host.querySelector("[data-chatgpt-plugin-setup]")!;
    const fields = Array.from(card.querySelectorAll("[data-plugin-field]")).map((field) =>
      field.getAttribute("data-plugin-field"),
    );
    expect(fields).toEqual(["name", "url", "auth"]);
    expect(card.querySelector('[data-plugin-field="auth"]')!.textContent).toContain(
      "No authentication",
    );
    expect(card.querySelector("a")!.getAttribute("href")).toBe(
      "https://chatgpt.com/settings/plugins-settings",
    );
    // The private URL is only ever copied, never rendered.
    expect(host.textContent).not.toContain("test-only");
    await act(async () => button("pluginSetup.copyName").click());
    expect(mocks.copy).toHaveBeenLastCalledWith("CCCC");
    await act(async () => button("copy").click());
    expect(mocks.copy).toHaveBeenLastCalledWith("https://fixture.test/token/test-only");
  });
  it("reads connector diagnostics in its own settings without mutating credentials", async () => {
    let firstIter = true;
    for (const provider of ["chatgpt_web", "grok_web"] as const) {
      if (!firstIter) {
        await teardownCase();
        await setupCase();
      }
      firstIter = false;
      mocks.connectors.mockResolvedValue({
        ok: true,
        result: {
          connector_base_url: "https://cccc.example.test",
          connectors: [
            {
              ...existing,
              provider,
              events_log: [
                { at: "2026-10-22T00:00:00Z", method: "events/subscribe", ok: true, reason: null },
                {
                  at: "2026-10-23T00:00:00Z",
                  method: "tools/call",
                  tool_name: "cccc_pair",
                  ok: false,
                  reason: "pairing_expired",
                },
              ],
            },
          ],
        },
      });
      await act(async () =>
        root.render(<WebModelConnectorsTab isDark={false} provider={provider} />),
      );
      const page = host.querySelector("div:not([hidden]) > [data-settings-page]")!;
      expect(
        [...page.querySelectorAll("[data-web-model-call]")].map((e) =>
          e.getAttribute("data-web-model-call"),
        ),
      ).toEqual(["failed", "ok"]);
      expect(page.querySelector('[data-web-model-call="failed"]')?.textContent).toContain(
        "cccc_pair",
      );
      expect(page.textContent).toContain("webModelDiagnostics.reasons.pairingExpired");
      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.revoke).not.toHaveBeenCalled();
    }
  });
  it("keeps revocation available when a configured connector has lost its public HTTPS address", async () => {
    mocks.connectors.mockResolvedValue({
      ok: true,
      result: { connector_base_url: "", connectors: [existing] },
    });
    mocks.revoke.mockResolvedValue({ ok: true, result: {} });
    await act(async () => root.render(<WebModelConnectorsTab isDark={false} />));
    expect(button("rotate").disabled).toBe(true);
    expect(button("revoke").disabled).toBe(false);
    await act(async () => button("revoke").click());
    await act(async () => button("confirm").click());
    expect(mocks.revoke).toHaveBeenCalledExactlyOnceWith("shared");
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("collapses and expands the active browser preview without closing the browser session", async () => {
    mocks.browser.mockResolvedValue({ ok: true, result: { browser_session: { active: true } } });
    await act(async () => root.render(<WebModelConnectorsTab isDark={false} />));
    expect(host.querySelector("[data-testid=viewer]")).not.toBeNull();
    await act(async () => button("collapsePreview").click());
    expect(host.querySelector("[data-testid=viewer]")).toBeNull();
    expect(mocks.browser.mock.calls.every((c) => c[0] !== "close")).toBe(true);
    await act(async () => button("expandPreview").click());
    expect(host.querySelector("[data-testid=viewer]")).not.toBeNull();
  });
});
