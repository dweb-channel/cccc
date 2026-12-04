// @vitest-environment happy-dom
// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ConnectEmbeddedApp } from "./ConnectEmbeddedApp";
import { CONNECT_CHANNEL } from "./protocol";
import { useGroupStore } from "../../stores";
import { useModalStore } from "../../stores/useModalStore";
import { useComposerStore } from "../../stores/useComposerStore";
import { usePendingPageWork } from "../../stores/usePendingPageWork";
import { useWorkspaceNavigation } from "../../stores/workspaceNavigation";
import { frameAccessPaused } from "./frameAccess";

const mocks = vi.hoisted(() => ({ request: vi.fn(), admitted: true }));
vi.mock("../../App", () => ({
  default: () => (
    <div>
      Native workbench
      <input aria-label="fixture draft" />
    </div>
  ),
}));
vi.mock("../../components/AuthGate", () => ({
  AuthGate: ({ children }: { children: ReactNode }) => (mocks.admitted ? children : null),
}));
vi.mock("../../services/api/base", () => ({
  apiJson: mocks.request,
  apiFrameControl: mocks.request,
}));
vi.mock("../../services/api", () => ({
  fetchGroups: async () => ({ ok: true, result: { groups: useGroupStore.getState().groups } }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
const parent = { postMessage: vi.fn() } as unknown as Window;
async function select(revision: number, group = "b", origin = "https://entry.test") {
  await act(async () =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: parent,
        origin,
        data: {
          channel: CONNECT_CHANNEL,
          frame_id: "frame",
          type: "select",
          group_id: group,
          revision,
          action: "connections",
        },
      }),
    ),
  );
}
const setupCase = () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.admitted = true;
  useComposerStore.setState(useComposerStore.getInitialState(), true);
  usePendingPageWork.setState({ owners: new Set() });
  useWorkspaceNavigation.setState({ owners: new Set(), pending: null });
  mocks.request.mockReset().mockResolvedValue({ ok: true, result: {} });
  vi.spyOn(window, "parent", "get").mockReturnValue(parent);
  const proof = btoa(
    JSON.stringify({
      frame_id: "frame",
      target_instance_id: "target",
      target_device_id: "device",
      parent_origin: "https://entry.test",
      expires_at: new Date(Date.now() + 120000).toISOString(),
      signature: "fixture",
    }),
  );
  window.history.replaceState(null, "", `/ui/connect?proof=${encodeURIComponent(proof)}`);
  useGroupStore.setState({ selectedGroupId: "a", groups: [{ group_id: "a" }, { group_id: "b" }] });
  useModalStore.setState({ groupConnectionsId: null });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
};
beforeEach(setupCase);

const teardownCase = async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
  useModalStore.setState({ groupConnectionsId: null });
};
afterEach(teardownCase);

it("reports a late failed send after the sign-in gate has unmounted the workbench", async () => {
  await act(async () => root.render(<ConnectEmbeddedApp />));
  vi.mocked(parent.postMessage).mockClear();
  mocks.admitted = false;
  await act(async () => root.render(<ConnectEmbeddedApp />));
  await act(async () =>
    useComposerStore.setState({
      failedSendsByGroup: {
        a: [
          {
            id: "fixture",
            originGroupId: "a",
            destGroupId: "a",
            retryKey: null,
            composerText: "Unconfirmed message",
            composerFiles: [],
            toText: "",
            replyTarget: null,
            quotedPresentationRef: null,
            quotedVoiceDocumentRef: null,
            messageMode: "send",
          },
        ],
      },
    }),
  );
  expect(parent.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ type: "workspace_dirty", dirty: true }),
    "https://entry.test",
  );
  await act(async () => useComposerStore.setState({ failedSendsByGroup: {} }));
  expect(parent.postMessage).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "workspace_dirty", dirty: false }),
    "https://entry.test",
  );
});

it("opens the requested remote Group once and rejects stale, foreign and absent targets", async () => {
  await act(async () => root.render(<ConnectEmbeddedApp />));
  await select(1, "b", "https://wrong.test");
  expect(useModalStore.getState().groupConnectionsId).toBeNull();
  await select(1);
  expect(useGroupStore.getState().selectedGroupId).toBe("b");
  expect(useModalStore.getState().groupConnectionsId).toBe("b");
  useModalStore.getState().setGroupConnections(null);
  await select(1);
  expect(useModalStore.getState().groupConnectionsId).toBeNull();
  await select(3, "a");
  await select(2, "b");
  expect(useModalStore.getState().groupConnectionsId).toBe("a");
  await select(4, "deleted");
  expect(useModalStore.getState().groupConnectionsId).toBeNull();
  expect(useGroupStore.getState().selectedGroupId).toBe("a");
});

// A transport failure is not proof that the signed frame has been revoked.
const responseFailure = (code: string, httpStatus?: number) => ({
  ok: false,
  error: { code, message: "fixture", ...(httpStatus === undefined ? {} : { httpStatus }) },
});
function frameSequence(codes: string[], httpStatus?: number) {
  let reads = 0;
  mocks.request.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/v1/connect/frame?")) {
      const code = codes[Math.min(reads++, codes.length - 1)];
      return code === "ok" ? { ok: true, result: {} } : responseFailure(code, httpStatus);
    }
    return { ok: true, result: {} };
  });
  return () => reads;
}
async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function useRealFrameApi(responses: Response[]) {
  const { apiJson } =
    await vi.importActual<typeof import("../../services/api/base")>("../../services/api/base");
  const fetchFrame = vi.fn();
  for (const response of responses) fetchFrame.mockResolvedValueOnce(response);
  vi.stubGlobal("fetch", fetchFrame);
  mocks.request.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path.startsWith("/api/v1/connect/frame?")) return apiJson(path, init);
    return { ok: true, result: {} };
  });
  return fetchFrame;
}

const successfulFrameResponse = () =>
  new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });

it("reports a 401 to the login gate without terminating the frame", async () => {
  vi.useFakeTimers();
  const { onAuthRequired } =
    await vi.importActual<typeof import("../../services/api/base")>("../../services/api/base");
  const onLoginRequired = vi.fn();
  const unsubscribe = onAuthRequired(onLoginRequired);
  try {
    const fetchFrame = await useRealFrameApi([
      successfulFrameResponse(),
      new Response(JSON.stringify({ ok: false, error: { code: "auth_required" } }), {
        status: 401,
      }),
    ]);
    await act(async () => root.render(<ConnectEmbeddedApp />));
    vi.mocked(parent.postMessage).mockClear();
    await tick(15000);
    expect(fetchFrame).toHaveBeenCalledTimes(2);
    expect(onLoginRequired).toHaveBeenCalled();
    expect(host.textContent).toContain("Native workbench");
    expect(parent.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "expired" }),
      expect.anything(),
    );
    expect(parent.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "identity_changed" }),
      expect.anything(),
    );
  } finally {
    unsubscribe();
  }
});

it("closes for a 403 even if reading the response body is interrupted", async () => {
  vi.useFakeTimers();
  const denied = new Response("partial", { status: 403 });
  vi.spyOn(denied, "text").mockRejectedValue(new DOMException("interrupted", "NetworkError"));
  const fetchFrame = await useRealFrameApi([successfulFrameResponse(), denied]);
  await act(async () => root.render(<ConnectEmbeddedApp />));
  vi.mocked(parent.postMessage).mockClear();
  await tick(15000);
  expect(fetchFrame).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("connect.reopen");
  expect(parent.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ type: "expired" }),
    "https://entry.test",
  );
});

it("uses the renewed proof deadline while intermittent network failures continue", async () => {
  vi.useFakeTimers();
  frameSequence(["ok", "NETWORK_ERROR"]);
  await act(async () => root.render(<ConnectEmbeddedApp />));
  await tick(90000);
  const renewed = {
    frame_id: "frame",
    target_instance_id: "target",
    target_device_id: "device",
    parent_origin: "https://entry.test",
    expires_at: new Date(Date.now() + 120000).toISOString(),
    signature: "fixture-renewed",
  };
  await act(async () =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: parent,
        origin: "https://entry.test",
        data: { channel: CONNECT_CHANNEL, frame_id: "frame", type: "renew", proof: renewed },
      }),
    ),
  );
  vi.mocked(parent.postMessage).mockClear();
  await tick(31000);
  expect(host.textContent).toContain("Native workbench");
  expect(parent.postMessage).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: "expired" }),
    expect.anything(),
  );
  await tick(90000);
  expect(host.textContent).toContain("connect.reopen");
  expect(parent.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ type: "expired" }),
    "https://entry.test",
  );
});

it("does not retry or restore a workbench after an in-flight check outlives admission", async () => {
  vi.useFakeTimers();
  let finish: ((value: unknown) => void) | undefined;
  let reads = 0;
  mocks.request.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/v1/connect/frame?")) {
      reads += 1;
      return new Promise((resolve) => {
        finish = resolve;
      });
    }
    return { ok: true, result: {} };
  });
  await act(async () => root.render(<ConnectEmbeddedApp />));
  expect(reads).toBe(1);
  mocks.admitted = false;
  await act(async () => root.render(<ConnectEmbeddedApp />));
  vi.mocked(parent.postMessage).mockClear();
  await act(async () => {
    finish?.(responseFailure("NETWORK_ERROR"));
  });
  await tick(30000);
  expect(reads).toBe(1);
  expect(host.textContent).not.toContain("Native workbench");
  expect(parent.postMessage).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: "expired" }),
    expect.anything(),
  );
});

it("retains an admitted document until the same-account recovery handshake commits", async () => {
  vi.useFakeTimers();
  mocks.request.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/v1/connect/frame?"))
      return { ok: true, result: { account_id: "owner" } };
    if (path === "/api/v1/connect")
      return { ok: true, result: { connect: { directory: { account_id: "owner" } } } };
    return { ok: true, result: {} };
  });
  await act(async () => root.render(<ConnectEmbeddedApp />));
  const input = host.querySelector<HTMLInputElement>("input")!;
  input.value = "unsent work";
  const encoded = new URLSearchParams(window.location.search).get("proof")!;
  const original = JSON.parse(atob(encoded));
  await tick(120000);
  expect(host.querySelector("input")).toBe(input);
  expect(document.body.inert).toBe(true);
  expect(parent.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ type: "expired", recoverable: true }),
    "https://entry.test",
  );
  const next = {
    ...original,
    nonce: "fresh",
    expires_at: new Date(Date.now() + 120000).toISOString(),
  };
  await act(async () =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: parent,
        origin: "https://entry.test",
        data: {
          channel: CONNECT_CHANNEL,
          frame_id: "frame",
          type: "resume",
          account_id: "owner",
          proof: next,
        },
      }),
    ),
  );
  expect(parent.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ type: "resume_ready", nonce: "fresh" }),
    "https://entry.test",
  );
  expect(document.body.inert).toBe(true);
  await act(async () =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: parent,
        origin: "https://entry.test",
        data: {
          channel: CONNECT_CHANNEL,
          frame_id: "frame",
          type: "resume_commit",
          nonce: "fresh",
        },
      }),
    ),
  );
  expect(document.body.inert).toBe(false);
  expect(host.querySelector("input")).toBe(input);
  expect(input.value).toBe("unsent work");
  expect(parent.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ type: "resumed", nonce: "fresh" }),
    "https://entry.test",
  );
  const reads = () =>
    mocks.request.mock.calls.filter(([path]) => path.startsWith("/api/v1/connect/frame?")).length;
  const before = reads();
  await tick(15000);
  expect(reads()).toBeGreaterThan(before);
});

it("does not restore an old document under a different target account", async () => {
  vi.useFakeTimers();
  let changed = false;
  mocks.request.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/v1/connect/frame?"))
      return { ok: true, result: { account_id: "owner" } };
    if (path === "/api/v1/connect")
      return {
        ok: true,
        result: { connect: { directory: { account_id: changed ? "other" : "owner" } } },
      };
    return { ok: true, result: {} };
  });
  await act(async () => root.render(<ConnectEmbeddedApp />));
  const original = JSON.parse(atob(new URLSearchParams(window.location.search).get("proof")!));
  await tick(120000);
  changed = true;
  await act(async () =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: parent,
        origin: "https://entry.test",
        data: {
          channel: CONNECT_CHANNEL,
          frame_id: "frame",
          type: "resume",
          account_id: "owner",
          proof: {
            ...original,
            nonce: "fresh",
            expires_at: new Date(Date.now() + 120000).toISOString(),
          },
        },
      }),
    ),
  );
  expect(parent.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({ type: "identity_changed" }),
    "https://entry.test",
  );
  expect(host.textContent).toContain("connect.reopen");
  expect(mocks.request.mock.calls.some(([path]) => path === "/api/v1/connect/frame/resume")).toBe(
    false,
  );
  expect(frameAccessPaused()).toBe(true);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const actual =
    await vi.importActual<typeof import("../../services/api/base")>("../../services/api/base");
  expect((await actual.apiJson("/api/v1/groups/g/settings", { method: "PUT" })).ok).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});
