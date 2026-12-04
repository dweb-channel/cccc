// @vitest-environment happy-dom
import { createInstance } from "i18next";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Actor, LocalSessionRecovery } from "../../types";
import { useGroupStore } from "../../stores/useGroupStore";
import enActors from "../../i18n/locales/en/actors.json";
import enCommon from "../../i18n/locales/en/common.json";
import zhActors from "../../i18n/locales/zh/actors.json";
import zhCommon from "../../i18n/locales/zh/common.json";
import jaActors from "../../i18n/locales/ja/actors.json";
import jaCommon from "../../i18n/locales/ja/common.json";

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  refresh: vi.fn(),
  refreshActors: vi.fn(),
  clipboard: vi.fn(),
  fallback: vi.fn(),
}));
vi.mock("../../services/api/localSessions", () => ({
  fetchLocalSessionRecovery: mocks.load,
  refreshLocalSessionRecovery: mocks.refresh,
}));
import { NativeSessionPanel } from "./NativeSessionPanel";

type Props = ComponentProps<typeof NativeSessionPanel>;
const GROUP_ID = "g_original";
const nativeActor: Actor = {
  id: "native",
  generation: "generation-original",
  runtime: "codex",
  external_session_id: "codex:native-thread-from-server",
  enabled: false,
  running: false,
};
const originalCwd = "/synthetic/original workspace/日本";
const originalCommand =
  "cd -- '/synthetic/original workspace/日本' && CCCC_HOME='/synthetic/cccc home' CODEX_HOME='/synthetic/codex home' codex resume 'native-thread-from-server'";
const locales = {
  en: { actors: enActors, common: enCommon },
  zh: { actors: zhActors, common: zhCommon },
  ja: { actors: jaActors, common: jaCommon },
};
const i18n = createInstance();
const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const execCommandDescriptor = Object.getOwnPropertyDescriptor(document, "execCommand");
let host: HTMLDivElement;
let root: Root;

function recoveryResponse(
  metadata: Partial<LocalSessionRecovery["recovery"]> = {},
  actor = nativeActor,
  groupId = GROUP_ID,
) {
  return {
    ok: true as const,
    result: {
      group_id: groupId,
      actor_id: actor.id,
      source_id: actor.external_session_id || "",
      refresh_status: "checked" as "checked" | "unavailable" | "not_checked",
      recovery: {
        state: "disconnected" as LocalSessionRecovery["recovery"]["state"],
        cwd: originalCwd,
        shell: "posix" as const,
        command: originalCommand,
        ...metadata,
      },
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

beforeAll(async () => {
  await i18n
    .use(initReactI18next)
    .init({
      lng: "en",
      fallbackLng: "en",
      defaultNS: "actors",
      resources: locales,
      interpolation: { escapeValue: false },
    });
});

async function setupCase() {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.resetAllMocks();
  if (i18n.language !== "en") await i18n.changeLanguage("en");
  vi.useFakeTimers();
  useGroupStore.setState({ groupDoc: null, refreshActors: mocks.refreshActors });
  mocks.refreshActors.mockResolvedValue(undefined);
  mocks.load.mockResolvedValue(recoveryResponse());
  mocks.refresh.mockResolvedValue(recoveryResponse({ state: "connected" }));
  mocks.clipboard.mockResolvedValue(undefined);
  mocks.fallback.mockReturnValue(false);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: mocks.clipboard },
    configurable: true,
  });
  Object.defineProperty(document, "execCommand", { value: mocks.fallback, configurable: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
}

async function teardownCase() {
  await act(async () => root.unmount());
  host.remove();
  if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  else Reflect.deleteProperty(navigator, "clipboard");
  if (execCommandDescriptor) Object.defineProperty(document, "execCommand", execCommandDescriptor);
  else Reflect.deleteProperty(document, "execCommand");
  vi.useRealTimers();
}

beforeEach(setupCase);

afterEach(teardownCase);

async function render(patch: Partial<Props> = {}) {
  const props: Props = {
    actor: nativeActor,
    groupId: GROUP_ID,
    statusText: "CCCC access paused",
    isVisible: true,
    canAccessRecovery: true,
    ...patch,
  };
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <NativeSessionPanel {...props} />
      </I18nextProvider>,
    ),
  );
}

async function clickButton(label: string) {
  const button = [...host.querySelectorAll("button")].find((item) => item.textContent === label);
  expect(button).toBeDefined();
  expect(button!.disabled).toBe(false);
  await act(async () => button!.click());
}

async function advance(milliseconds: number) {
  await act(async () => vi.advanceTimersByTimeAsync(milliseconds));
}

async function expand(open: boolean) {
  const details = host.querySelector("details")!;
  await act(async () => {
    if (details.open !== open) details.querySelector("summary")!.click();
  });
}

it("shows unknown metadata and the server's Claude picker without substituting a source/host ID", async () => {
  const actor = { ...nativeActor, runtime: "claude", external_session_id: "claude:original-host" };
  const command = "CCCC_HOME='/synthetic/cccc' claude --resume";
  mocks.load.mockResolvedValue(recoveryResponse({ state: "unknown", cwd: null, command }, actor));
  await render({ actor });
  expect(host.textContent).toContain("Native state unknown");
  expect(host.textContent).toContain(enActors.nativeSession.recovery.hints.unknown);
  expect(host.textContent).toContain(enActors.nativeSession.recovery.claudeReconnect);
  expect(host.querySelector("pre code")?.textContent).toBe(command);
  expect(host.textContent).toContain(enActors.nativeSession.recovery.cwdUnknown);
  expect(
    [...host.querySelectorAll("button")].some((button) => button.textContent === "Copy directory"),
  ).toBe(false);
  expect(host.textContent).not.toContain("Native host exited");
  expect(host.textContent).not.toContain("Native session ended");
  await clickButton("Copy command");
  expect(mocks.clipboard).toHaveBeenCalledExactlyOnceWith(command);
});

it("keeps recovery in the original application", async () => {
  let firstIter = true;
  for (const runtime of ["pi", "opencode"]) {
    if (!firstIter) {
      await teardownCase();
      await setupCase();
    }
    firstIter = false;
    const actor = { ...nativeActor, runtime, external_session_id: `${runtime}:original-host` };
    const command =
      runtime === "pi"
        ? "PI_CODING_AGENT_DIR='/synthetic/pi' pi --session 'original-session'"
        : "XDG_CONFIG_HOME='/synthetic/config' opencode --session 'ses_original'";
    mocks.load.mockResolvedValue(recoveryResponse({ state: "session_ended", command }, actor));
    await render({ actor });
    expect(host.textContent).toContain(
      runtime === "pi"
        ? enActors.nativeSession.recovery.piReconnect
        : enActors.nativeSession.recovery.opencodeReconnect,
    );
    expect(host.textContent).not.toContain(enActors.nativeSession.recovery.claudeReconnect);
    expect(host.querySelector("pre code")?.textContent).toBe(command);
    await clickButton("Copy command");
    expect(mocks.clipboard).toHaveBeenCalledExactlyOnceWith(command);
  }
});

it("removes previously displayed recovery details when a refresh fails", async () => {
  mocks.load
    .mockResolvedValueOnce(recoveryResponse({ state: "connected" }))
    .mockResolvedValueOnce({
      ok: false,
      error: { code: "read_failed", message: "Synthetic refresh failure" },
    });
  await render();
  expect(host.querySelector("pre code")?.textContent).toBe(originalCommand);
  await render({ actor: { ...nativeActor, enabled: true } });
  expect(host.querySelector("pre")).toBeNull();
  expect(host.textContent).not.toContain(originalCwd);
  expect(host.textContent).not.toContain("Receive integration connected");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    enActors.nativeSession.recovery.loadFailed,
  );
  await clickButton("Refresh status");
  expect(host.querySelector("pre code")?.textContent).toBe(originalCommand);
});

it("defaults connected guidance to collapsed and offline guidance to expanded; opening does not make requests", async () => {
  mocks.load.mockResolvedValueOnce(recoveryResponse({ state: "connected" }));
  await render({ actor: { ...nativeActor, enabled: true, running: true } });
  expect(host.querySelector("details")?.open).toBe(false);
  expect(host.textContent).toContain(enActors.nativeSession.recovery.freshnessHint);
  await expand(true);
  expect(host.querySelector("details")?.open).toBe(true);
  await expand(false);
  await expand(true);
  expect(mocks.load).toHaveBeenCalledOnce();
  expect(mocks.refresh).not.toHaveBeenCalled();
  await render({ actor: { ...nativeActor, generation: "offline-generation" } });
  expect(host.querySelector("details")?.open).toBe(true);
});

it("keeps the validated snapshot when qualification is inconclusive, without a second GET", async () => {
  const confirmed = { command: "authorized recovery command", cwd: "/synthetic/confirmed-source" };
  const response = recoveryResponse(confirmed);
  response.result.refresh_status = "unavailable";
  mocks.refresh.mockResolvedValueOnce(response);
  await render();
  await clickButton("Refresh status");
  expect(host.querySelector("pre code")?.textContent).toBe(confirmed.command);
  expect(host.textContent).toContain(confirmed.cwd);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    enActors.nativeSession.recovery.refreshFailed,
  );
  expect(host.textContent).toContain(enActors.nativeSession.recovery.hints.disconnectedCodex);
  expect(mocks.load).toHaveBeenCalledOnce();
  expect(mocks.refresh).toHaveBeenCalledOnce();
});

it("clears private details after during refresh", async () => {
  let firstIter = true;
  for (const failure of [
    { name: "backend source replacement before props update", binding: { source_id: "codex:new" } },
    { name: "wrong Group", binding: { group_id: "g_other" } },
    { name: "wrong Actor", binding: { actor_id: "other" } },
    { name: "permission denied", error: "permission_denied" },
    { name: "read failure", error: "read_failed" },
    { name: "rejected read", rejected: true },
  ]) {
    if (!firstIter) {
      await teardownCase();
      await setupCase();
    }
    firstIter = false;
    if (failure.rejected) mocks.refresh.mockRejectedValueOnce(new Error("Synthetic read failure"));
    else if (failure.error)
      mocks.refresh.mockResolvedValueOnce({
        ok: false,
        error: { code: failure.error, message: "Synthetic denied/failed read" },
      });
    else {
      const response = recoveryResponse({
        command: "wrong-binding-command",
        cwd: "/synthetic/other",
      });
      response.result.refresh_status = "unavailable";
      mocks.refresh.mockResolvedValueOnce({
        ...response,
        result: { ...response.result, ...failure.binding },
      });
    }
    await render();
    await clickButton("Refresh status");
    expect(mocks.load).toHaveBeenCalledOnce();
    expect(host.querySelector("pre")).toBeNull();
    expect(host.textContent).not.toContain(originalCwd);
    expect(host.textContent).not.toContain("wrong-binding-command");
    expect(host.textContent).not.toContain("/synthetic/other");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      enActors.nativeSession.recovery.refreshFailed,
    );
    await advance(60000);
    expect(mocks.load).toHaveBeenCalledOnce();
    expect(mocks.refresh).toHaveBeenCalledOnce();
    await render({ actor: { ...nativeActor, enabled: true } });
    expect(host.querySelector("pre code")?.textContent).toBe(originalCommand);
    expect(mocks.refresh).toHaveBeenCalledOnce();
  }
});

it("keeps explicit refresh feedback when runtime synchronization arrives its response", async () => {
  let firstIter = true;
  for (const order of ["before", "after"]) {
    if (!firstIter) {
      await teardownCase();
      await setupCase();
    }
    firstIter = false;
    const refresh = deferred<ReturnType<typeof recoveryResponse>>();
    mocks.refresh.mockReturnValueOnce(refresh.promise);
    const offline = { ...nativeActor, enabled: true, running: false };
    const online = { ...offline, running: true };
    await render({ actor: offline });
    mocks.load.mockResolvedValue(recoveryResponse({ state: "connected" }));
    await clickButton("Refresh status");
    if (order === "before") await render({ actor: online });
    await act(async () => refresh.resolve(recoveryResponse({ state: "connected" })));
    if (order === "after") await render({ actor: online });
    expect(host.textContent).toContain(enActors.nativeSession.recovery.refreshConnected);
    expect(host.querySelector('section[aria-busy="true"]')).toBeNull();
    expect(mocks.refresh).toHaveBeenCalledOnce();

    mocks.load.mockResolvedValue(recoveryResponse());
    await render({ actor: offline });
    expect(host.textContent).toContain(enActors.nativeSession.recovery.states.disconnected);
    expect(host.textContent).not.toContain(enActors.nativeSession.recovery.refreshConnected);
  }
});

it("reports a negative refresh without re-enabling access or retrying automatically", async () => {
  mocks.refresh.mockResolvedValue(recoveryResponse());
  await render();
  await clickButton("Refresh status");
  expect(host.textContent).toContain(enActors.nativeSession.recovery.refreshUnavailableCodex);
  expect(host.textContent).toContain(enActors.nativeSession.recovery.hints.disconnectedCodex);
  expect(host.textContent).not.toContain(enActors.nativeSession.recovery.refreshUnavailable);
  expect(host.querySelector('[role="status"]')?.textContent).toBe("CCCC access paused");
  await advance(60000);
  expect(mocks.refresh).toHaveBeenCalledOnce();
  expect(mocks.load).toHaveBeenCalledOnce();
});

it("ignores a late explicit refresh after ", async () => {
  let firstIter = true;
  for (const change of ["new source", "lost permission"]) {
    if (!firstIter) {
      await teardownCase();
      await setupCase();
    }
    firstIter = false;
    const refresh = deferred<ReturnType<typeof recoveryResponse>>();
    mocks.refresh.mockReturnValueOnce(refresh.promise);
    await render();
    await clickButton("Refresh status");
    if (change === "new source") {
      const actor = {
        ...nativeActor,
        external_session_id: "codex:replacement",
        generation: "replacement",
      };
      mocks.load.mockResolvedValueOnce(recoveryResponse({ command: "new-source-command" }, actor));
      await render({ actor });
    } else await render({ canAccessRecovery: false });
    await act(async () =>
      refresh.resolve(recoveryResponse({ state: "connected", command: "late-refresh-command" })),
    );
    expect(host.textContent).not.toContain("late-refresh-command");
    expect(host.textContent).not.toContain(enActors.nativeSession.recovery.refreshConnected);
    if (change === "new source")
      expect(host.querySelector("pre code")?.textContent).toBe("new-source-command");
    else expect(host.querySelector("section")).toBeNull();
  }
});

it("reports inline for both fields even while Actor access is paused", async () => {
  let firstIter = true;
  for (const { modern, fallback, success } of [
    { name: "modern clipboard success", modern: true, fallback: false, success: true },
    { name: "fallback success", modern: false, fallback: true, success: true },
    { name: "both clipboard methods failing", modern: false, fallback: false, success: false },
  ]) {
    if (!firstIter) {
      await teardownCase();
      await setupCase();
    }
    firstIter = false;
    if (!modern) mocks.clipboard.mockRejectedValue(new Error("Synthetic clipboard denial"));
    mocks.fallback.mockReturnValue(fallback);
    await render();
    for (const [label, value] of [
      ["Copy command", originalCommand],
      ["Copy directory", originalCwd],
    ]) {
      await clickButton(label);
      expect(mocks.clipboard).toHaveBeenLastCalledWith(value);
      if (success) {
        expect(host.textContent).toContain("Copied");
        expect(host.querySelector('[role="alert"]')).toBeNull();
      } else {
        expect(host.querySelector('[role="alert"]')?.textContent).toBe(
          enActors.nativeSession.recovery.copyFailed,
        );
        expect(host.textContent).not.toContain("Copied");
      }
      expect(host.querySelector("textarea")).toBeNull();
    }
    expect(mocks.fallback).toHaveBeenCalledTimes(modern ? 0 : 2);
    expect(host.querySelector("pre code")?.textContent).toBe(originalCommand);
    expect(mocks.load).toHaveBeenCalledOnce();
  }
});

it("ignores late copy feedback after a change", async () => {
  let firstIter = true;
  for (const change of ["binding", "permission"]) {
    if (!firstIter) {
      await teardownCase();
      await setupCase();
    }
    firstIter = false;
    const pendingCopy = deferred<void>();
    mocks.clipboard.mockReturnValueOnce(pendingCopy.promise);
    await render();
    await clickButton("Copy command");
    if (change === "binding") {
      const actor = { ...nativeActor, external_session_id: "codex:new-thread" };
      mocks.load.mockResolvedValueOnce(recoveryResponse({}, actor));
      await render({ actor });
    } else {
      await render({ canAccessRecovery: false });
      await render();
    }
    await act(async () => pendingCopy.resolve());
    expect(host.textContent).not.toContain("Copied");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  }
});
