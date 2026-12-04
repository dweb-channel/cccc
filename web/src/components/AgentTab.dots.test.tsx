// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Actor, GroupDoc } from "../types";

const mocks = vi.hoisted(() => ({
  pause: vi.fn(),
  launch: vi.fn(),
  edit: vi.fn(),
  browser: vi.fn(),
  settings: vi.fn(),
  load: vi.fn(),
  recovery: vi.fn(),
  update: vi.fn(),
  release: vi.fn(),
  refresh: vi.fn(),
  error: vi.fn(),
  access: true,
  settingsOpen: false,
  connectionFailed: false,
  groupDoc: null as GroupDoc | null,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    constructor() {
      throw new Error("Dots must not create a native terminal");
    }
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class {} }));
vi.mock("../stores", () => ({
  useGroupStore: (select: (state: unknown) => unknown) =>
    select({ chatByGroup: {}, groupDoc: mocks.groupDoc, refreshActors: mocks.refresh }),
  useUIStore: (select: (state: unknown) => unknown) =>
    select({ actorBusy: {}, canAccessGlobalSettings: mocks.access, showError: mocks.error }),
  useObservabilityStore: (select: (state: unknown) => unknown) =>
    select({ loaded: true, terminalScrollbackLines: 1000 }),
  useTerminalSignalsStore: (select: (state: unknown) => unknown) => select({}),
  useModalStore: (select: (state: unknown) => unknown) =>
    select({
      openActorEditor: mocks.edit,
      openSettingsTarget: mocks.settings,
      modals: { settings: mocks.settingsOpen },
    }),
}));
vi.mock("../hooks/useActorDisplayState", () => ({
  useActorDisplayState: ({ actor }: { actor: Actor }) => ({
    isRunning: actor.running,
    workingState: actor.effective_working_state,
  }),
}));
vi.mock("./agentTerminal/useAgentTerminalConnection", () => ({
  useAgentTerminalConnection: () => ({
    connectionStatus: "disconnected",
    connectionFailed: mocks.connectionFailed,
    terminalReady: false,
    terminalWritable: false,
    canSendInput: () => false,
  }),
}));
vi.mock("./webModel/WebModelRuntimePanel", () => ({ WebModelRuntimePanel: mocks.browser }));
vi.mock("./headless/ActorAcpControls", () => ({ ActorAcpControls: () => null }));
vi.mock("../services/api/localSessions", () => ({
  fetchLocalSessionRecovery: (...args: unknown[]) => mocks.recovery(...args),
}));
vi.mock("../services/api", () => ({
  fetchWebModelConnectors: async () => ({
    ok: true,
    result: {
      connectors: [{ connector_id: "shared", provider: "chatgpt_web" }],
      connector_base_url: "https://cccc.example.test",
    },
  }),
  fetchGrokActorState: (...args: unknown[]) => mocks.load(...args),
  fetchDotsActorState: (...args: unknown[]) => mocks.load(...args),
  updateDotsActorConnection: (...args: unknown[]) => mocks.update(...args),
  releaseActorStartupInput: (...args: unknown[]) => mocks.release(...args),
}));
import { AgentTab } from "./AgentTab";
import { STARTUP_INPUT_WAIT_SHOWN_AFTER_MS } from "../hooks/useStartupInputWaiting";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const actor = {
  id: "dot",
  runtime: "chatgpt_dots",
  enabled: true,
  running: false,
  runner_effective: "headless",
  runtime_state_source: "terminal",
  effective_working_state: "stopped",
} as Actor;
const dotsState = (patch = {}) => ({
  ok: true,
  result: {
    group_id: "g_dot",
    actor_id: "dot",
    enabled: true,
    connected: false,
    subscribed: false,
    phase: "unconfigured",
    pending_count: 0,
    ...patch,
  },
});
const setupCase = () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  mocks.access = true;
  mocks.settingsOpen = false;
  mocks.connectionFailed = false;
  mocks.groupDoc = { group_id: "g_dot", state: "active" };
  vi.useFakeTimers();
  mocks.load.mockResolvedValue(dotsState());
  mocks.recovery.mockImplementation(async (groupId: string, actorId: string) => ({
    ok: true,
    result: {
      group_id: groupId,
      actor_id: actorId,
      source_id: "codex:fixture",
      recovery: {
        state: "connected",
        cwd: "/synthetic/native",
        command: "CCCC_HOME='/synthetic/cccc' codex resume 'fixture'",
      },
    },
  }));
  mocks.update.mockResolvedValue({ ok: true, result: { instructions: "native setup only" } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
};
beforeEach(setupCase);
const teardownCase = async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
};
afterEach(teardownCase);
async function render(
  compact: boolean,
  currentActor = actor,
  groupId = "g_dot",
  readOnly = false,
  isVisible = true,
) {
  await act(async () =>
    root.render(
      <AgentTab
        actor={currentActor}
        groupId={groupId}
        agentState={null}
        isVisible={isVisible}
        compact={compact}
        readOnly={readOnly}
        actorStatusProvisional={false}
        onQuit={mocks.pause}
        onLaunch={mocks.launch}
        onRelaunch={vi.fn()}
        onNewSession={vi.fn()}
        onEdit={mocks.edit}
        onRemove={vi.fn()}
        onInbox={vi.fn()}
        busy=""
        isDark={false}
        isSmallScreen={false}
      />,
    ),
  );
}

it("marks the central reconnect control as the terminal's primary recovery action", async () => {
  const running: Actor = {
    id: "claude",
    title: "Claude",
    runtime: "claude",
    runner_effective: "pty",
    enabled: true,
    running: true,
    runtime_state_source: "terminal",
  };
  mocks.connectionFailed = true;
  await render(false, running, "g_reconnect");
  const actions = [...host.querySelectorAll<HTMLButtonElement>("[data-terminal-primary-action]")];
  expect(actions).toHaveLength(1);
  expect(actions[0].textContent).toContain("reconnect");
});

it("keeps confirmation visible after Actor refresh without adding read-only controls", async () => {
  const waiting: Actor = {
    id: "claude",
    title: "Claude",
    runtime: "claude",
    runner_effective: "pty",
    running: true,
    runtime_state_source: "terminal",
    runtime_confirmation_required: true,
  };
  // The existing transport mock keeps this a component contract, not a real PTY test.
  await render(true, waiting, "g_confirmation", true, false);
  const notice = host.querySelector("[data-runtime-confirmation]")!;
  expect(notice.getAttribute("role")).toBe("status");
  // The header names the state; the notice says once what to do.
  expect(notice.textContent).toBe("runtimeConfirmationHint");
  expect(host.textContent).toContain("runtimeConfirmationPending");
  expect(notice.querySelector("button,input")).toBeNull();
  expect(mocks.launch).not.toHaveBeenCalled();
  expect(mocks.pause).not.toHaveBeenCalled();
  await render(
    true,
    { ...waiting, runtime_confirmation_required: false },
    "g_confirmation",
    true,
    false,
  );
  expect(host.querySelector("[data-runtime-confirmation]")).toBeNull();
});

it("says why a stopped Claude waits only when the daemon reports the paused confirmation", async () => {
  const stopped: Actor = {
    id: "claude",
    title: "Claude",
    runtime: "claude",
    runner_effective: "pty",
    enabled: true,
    running: false,
  };
  await render(false, { ...stopped, runtime_confirmation_paused: true }, "g_confirmation");
  const notice = host.querySelector('[data-runtime-confirmation="paused"]')!;
  expect(notice.getAttribute("role")).toBe("status");
  expect(notice.textContent).toBe("runtimeConfirmationPausedHint");
  expect(host.textContent).toContain("runtimeConfirmationPaused");
  // Without a Launch control the state stays named, but no instruction is shown.
  await render(false, { ...stopped, runtime_confirmation_paused: true }, "g_confirmation", true);
  expect(host.querySelector("[data-runtime-confirmation]")).toBeNull();
  expect(host.textContent).toContain("runtimeConfirmationPaused");
  for (const paused of [false, undefined]) {
    await render(false, { ...stopped, runtime_confirmation_paused: paused }, "g_confirmation");
    expect(host.querySelector("[data-runtime-confirmation]")).toBeNull();
    expect(host.textContent).not.toContain("runtimeConfirmationPaused");
  }
});

it("shows a terminal's startup wait only after the delay and releases that terminal", async () => {
  const generation = "2026-11-18T00:00:00.000001Z";
  const waiting: Actor = {
    id: "kiro",
    title: "Kiro",
    runtime: "kiro",
    runner_effective: "pty",
    running: true,
    runtime_state_source: "terminal",
    runtime_startup_input: { generation },
  };
  mocks.release.mockResolvedValue({ ok: true, result: { released: true } });
  // The transport is mocked, as in the confirmation test: a hidden tab builds no terminal.
  await render(true, waiting, "g_startup", false, false);
  // An ordinary start reaches its input within seconds, so nothing is shown yet.
  expect(host.querySelector("[data-runtime-confirmation]")).toBeNull();
  expect(host.textContent).not.toContain("runtimeStartupInputPending");
  await act(async () => {
    vi.advanceTimersByTime(STARTUP_INPUT_WAIT_SHOWN_AFTER_MS);
  });
  const notice = host.querySelector('[data-runtime-confirmation="startup"]')!;
  expect(notice.getAttribute("role")).toBe("status");
  expect(notice.textContent).toContain("runtimeStartupInputHint");
  expect(host.textContent).toContain("runtimeStartupInputPending");
  const button = notice.querySelector("button")!;
  expect(button.textContent).toBe("runtimeStartupInputRelease");
  expect(button.title).toBe("runtimeStartupInputReleaseTitle");
  await act(async () => button.click());
  expect(mocks.release).toHaveBeenCalledTimes(1);
  expect(mocks.release).toHaveBeenCalledWith("g_startup", "kiro", generation);
  expect(mocks.refresh).toHaveBeenCalledWith("g_startup");
  expect(mocks.error).not.toHaveBeenCalled();
  expect(mocks.launch).not.toHaveBeenCalled();
  // A retired runtime takes no new work, so CCCC offers no release into it.
  await render(true, { ...waiting, runtime_retired: true }, "g_startup", false, false);
  expect(host.querySelector("[data-runtime-confirmation]")).toBeNull();
  // A read-only viewer sees the state but gets no control.
  await render(true, waiting, "g_startup", true, false);
  expect(host.querySelector("[data-runtime-confirmation]")).toBeNull();
  expect(host.textContent).toContain("runtimeStartupInputPending");
  // The terminal reached its input: the state and the notice go.
  await render(true, { ...waiting, runtime_startup_input: null }, "g_startup", false, false);
  expect(host.querySelector("[data-runtime-confirmation]")).toBeNull();
  expect(host.textContent).not.toContain("runtimeStartupInputPending");
});

it("explains a retired runtime above a stopped ACP member's history", async () => {
  const retired: Actor = {
    id: "old",
    title: "Old",
    runtime: "cursor",
    runtime_mode: "acp",
    runner_effective: "headless",
    enabled: true,
    running: false,
    runtime_retired: true,
  };
  await render(false, retired, "g_retired");
  const notice = host.querySelector('[data-settings-notice="warning"]');
  expect(notice?.textContent).toContain("runtime_retired");
  expect(notice?.getAttribute("role")).toBe("status");
});

it("reports a replaced terminal instead of releasing input into it", async () => {
  const waiting: Actor = {
    id: "kimi",
    runtime: "kimi",
    runner_effective: "pty",
    running: true,
    runtime_state_source: "terminal",
    runtime_startup_input: { generation: "2026-11-18T00:00:01.000001Z" },
  };
  mocks.release.mockResolvedValue({
    ok: false,
    error: { code: "runtime_session_changed", message: "the terminal session changed" },
  });
  await render(true, waiting, "g_startup", false, false);
  await act(async () => {
    vi.advanceTimersByTime(STARTUP_INPUT_WAIT_SHOWN_AFTER_MS);
  });
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-runtime-confirmation="startup"] button')!.click(),
  );
  expect(mocks.error).toHaveBeenCalledWith("runtime_session_changed: the terminal session changed");
  expect(mocks.refresh).toHaveBeenCalledWith("g_startup");
});

it("keeps distinct LCD status shapes and their accessible Actor labels", async () => {
  const managed: Actor = {
    id: "managed",
    runtime: "pi",
    enabled: true,
    running: true,
    runner_effective: "headless",
    runtime_state_source: "managed_session",
    effective_working_state: "working",
  };
  await render(true, managed, "g_managed");
  const status = () => host.querySelector('[data-terminal-title-bar] [role="img"]');
  expect(status()?.getAttribute("aria-label")).toBe("working");
  expect(status()?.getAttribute("data-lcd-shape")).toBe("run");

  await render(true, { ...managed, effective_working_state: "error" }, "g_managed");
  expect(status()?.getAttribute("aria-label")).toBe("common:error");
  expect(status()?.textContent).toBe("×");

  await render(true, { ...managed, running: false }, "g_managed");
  expect(status()?.getAttribute("aria-label")).toBe("stopped");
  expect(status()?.getAttribute("data-lcd-shape")).toBe("stop");
});

it("does not show a running indicator for an unpaired Dot with a valid subscription", async () => {
  mocks.load.mockResolvedValue(
    dotsState({ connected: true, paired: false, subscribed: true, phase: "waiting_pairing" }),
  );
  await render(true, { ...actor, running: true, effective_working_state: "waiting" });
  const indicator = host.querySelector(
    '[role="img"][aria-label="settings:dotsActor.phases.waiting_pairing"]',
  );
  expect(indicator).not.toBeNull();
  expect(indicator?.getAttribute("data-lcd-shape")).toBe("stop");
});

it("shows an administrator-managed connection for a Group writer without fetching restricted Dots state or losing local Pause", async () => {
  mocks.access = false;
  await render(false, { ...actor, running: true, effective_working_state: "waiting" });
  expect(host.textContent).toContain("settings:dotsActor.adminStatus");
  expect(host.textContent).toContain("dotsActor.adminManaged");
  expect(mocks.load).not.toHaveBeenCalled();
  expect(mocks.update).not.toHaveBeenCalled();
  expect(host.querySelector('button[aria-label="dotsPause"]')).not.toBeNull();
  expect(host.textContent).not.toContain(" • waiting");
  await act(async () => vi.advanceTimersByTimeAsync(4_000));
  expect(mocks.load).not.toHaveBeenCalled();
});

it("keeps one Grok access control in the detail footer during work", async () => {
  let firstIter = true;
  for (const phase of ["working", "interrupted"]) {
    if (!firstIter) {
      await teardownCase();
      await setupCase();
    }
    firstIter = false;
    mocks.load.mockResolvedValue({
      ok: true,
      result: {
        group_id: "g_dot",
        actor_id: "bot",
        connected: true,
        bound: true,
        configured: true,
        enabled: true,
        phase,
        pending_count: 0,
        active_turn_id: "unfinished-turn",
      },
    });
    await render(false, { ...actor, id: "bot", runtime: "grok_web_model" });
    const controls = [...host.querySelectorAll<HTMLButtonElement>("button")].filter(
      (button) =>
        button.getAttribute("aria-label") === "dotsPause" ||
        button.textContent === "actors:dotsPause",
    );
    expect(controls).toHaveLength(1);
    expect(controls[0].getAttribute("aria-label")).toBe("dotsPause");
    await act(async () => controls[0].click());
    expect(mocks.pause).toHaveBeenCalledOnce();
    expect(mocks.update).not.toHaveBeenCalled();
  }
});

it("uses CCCC access controls and a shared-login destination for the browser runtime", async () => {
  const browserActor = { ...actor, runtime: "web_model", running: false } as Actor;
  await render(false, browserActor);
  expect(host.querySelector('[aria-label="dotsPause"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="quitAgent"]')).toBeNull();
  expect(host.querySelector('[aria-label="sendInterruptLabel"]')).toBeNull();
  expect(host.querySelector('[aria-label="relaunchAgent"]')).toBeNull();
  expect(host.textContent).toContain("webAccessEnabled");
  const props = mocks.browser.mock.calls.at(-1)![0];
  await act(async () => props.onOpenSharedSettings());
  expect(mocks.settings).toHaveBeenCalledWith({
    scope: "global",
    tab: "webModels",
    webModelProvider: "chatgpt_web",
    webModelSection: "login",
  });
});
it("does not fetch restricted Grok state for a Group writer", async () => {
  mocks.access = false;
  await render(false, { ...actor, runtime: "grok_web_model", running: true } as Actor);
  expect(mocks.load).not.toHaveBeenCalled();
  expect(mocks.browser).not.toHaveBeenCalled();
  expect(host.textContent).toContain("grokActor.adminManaged");
  expect(host.querySelector('button[aria-label="dotsPause"]')).not.toBeNull();
});

it("passes the same instance-connection permission to the ChatGPT browser panel", async () => {
  mocks.access = false;
  await render(false, { ...actor, runtime: "web_model" });
  expect(mocks.browser).toHaveBeenCalled();
  expect(mocks.browser.mock.calls.at(-1)?.[0].canAccessConnection).toBe(false);
});

const nativeActor: Actor = {
  id: "native",
  runtime: "codex",
  external_session_id: "codex:fixture",
  enabled: true,
  running: false,
  runner_effective: "headless",
  runtime_state_source: "external_session",
  effective_working_state: "waiting",
};

it("distinguishes native access, Group lifecycle and actual receive availability (compact= )", async () => {
  let firstIter = true;
  for (const compact of [false, true]) {
    if (!firstIter) {
      await teardownCase();
      await setupCase();
    }
    firstIter = false;
    const cases = [
      ["active", false, false, "webAccessPaused"],
      ["active", false, true, "webAccessPaused"],
      ["paused", true, false, "nativeSession.groupPaused"],
      ["paused", true, true, "nativeSession.groupPaused"],
      ["stopped", true, false, "nativeSession.groupStopped"],
      ["stopped", true, true, "nativeSession.groupStopped"],
      ["active", true, false, "nativeSession.unavailable"],
      ["idle", true, false, "nativeSession.unavailable"],
      ["idle", true, true, "nativeSession.available"],
      ["active", true, true, "nativeSession.available"],
    ] as const;
    for (const [state, enabled, running, status] of cases) {
      mocks.groupDoc = { group_id: "g_dot", state };
      await render(compact, { ...nativeActor, enabled, running });
      expect(host.textContent).toContain(status);
      expect(host.querySelector('[role="status"]')?.textContent).toBe(status);
      if (status !== "nativeSession.unavailable")
        expect(host.textContent).not.toContain("nativeSession.unavailable");
      if (compact) {
        const header = host.querySelector("[data-terminal-title-bar]")!;
        expect(header.textContent).toContain(status);
        const indicator = header.querySelector('[role="img"]')!;
        expect(indicator.getAttribute("aria-label")).toBe(status);
        expect(indicator.getAttribute("data-lcd-shape")).toBe(
          status === "nativeSession.available" ? "idle" : "stop",
        );
      }
    }
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.browser).not.toHaveBeenCalled();
    expect(host.querySelector(".xterm")).toBeNull();
  }
});

it("resumes native membership without fake runtime controls and preserves read-only gating (compact= )", async () => {
  let firstIter = true;
  for (const compact of [false, true]) {
    if (!firstIter) {
      await teardownCase();
      await setupCase();
    }
    firstIter = false;
    mocks.access = false;
    await render(compact, { ...nativeActor, enabled: false });
    const resume = host.querySelector<HTMLButtonElement>('button[aria-label="dotsResume"]')!;
    expect(resume).not.toBeNull();
    expect(host.querySelector('button[aria-label="dotsEnable"]')).toBeNull();
    await act(async () => resume.click());
    expect(mocks.launch).toHaveBeenCalledOnce();
    await render(compact, nativeActor);
    if (compact) {
      await act(async () =>
        host.querySelector<HTMLButtonElement>('button[aria-label="actorControls"]')!.click(),
      );
      const pause = [...document.querySelectorAll("button")].find(
        (button) => button.textContent === "dotsPause",
      )!;
      expect(document.body.textContent).not.toContain("terminalHistory");
      expect(document.body.textContent).not.toContain("relaunch");
      expect(document.body.textContent).not.toContain("newSession");
      await act(async () => pause.click());
    } else {
      await act(async () =>
        host.querySelector<HTMLButtonElement>('button[aria-label="dotsPause"]')!.click(),
      );
      for (const label of [
        "newSessionAgent",
        "relaunchAgent",
        "sendInterruptLabel",
        "terminalHistory",
      ]) {
        expect(host.querySelector(`button[aria-label="${label}"]`)).toBeNull();
      }
    }
    expect(mocks.pause).toHaveBeenCalledOnce();
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    await render(compact, nativeActor, "g_dot", true);
    for (const label of [
      "dotsPause",
      "dotsResume",
      "editAgentConfig",
      "removeAgent",
      "actorControls",
    ]) {
      expect(host.querySelector(`button[aria-label="${label}"]`)).toBeNull();
    }
  }
});
