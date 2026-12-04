// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { DotsActorState } from "../../services/api/webModel";

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  update: vi.fn(),
  copy: vi.fn(),
  connectors: vi.fn(),
  create: vi.fn(),
  stop: vi.fn(),
  language: "en",
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { time?: string; elapsed?: string }) =>
      options?.time
        ? `${key}: ${options.time}`
        : options?.elapsed
          ? `${key}: ${options.elapsed}`
          : key,
    i18n: { language: mocks.language },
  }),
}));
vi.mock("../../services/api", () => ({
  fetchWebModelConnectors: () => mocks.connectors(),
  createWebModelConnector: (...args: unknown[]) => mocks.create(...args),
  fetchDotsActorState: (...args: unknown[]) => mocks.load(...args),
  updateDotsActorConnection: (...args: unknown[]) => mocks.update(...args),
  stopActor: (...args: unknown[]) => mocks.stop(...args),
}));
import { DotsActorPanel } from "./DotsActorPanel";

const state = (patch: Partial<DotsActorState> = {}) => ({
  ok: true as const,
  result: {
    group_id: "g_a",
    actor_id: "dot",
    enabled: false,
    connected: false,
    paired: Boolean(patch.subscribed),
    subscribed: false,
    phase: "unconfigured" as const,
    pending_count: 0,
    ...patch,
  },
});
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const setupCase = () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.language = "en";
  mocks.load.mockResolvedValue(state());
  mocks.stop.mockResolvedValue({ ok: true, result: {} });
  mocks.connectors.mockResolvedValue({
    ok: true,
    result: {
      connectors: [{ connector_id: "shared", provider: "chatgpt_web" }],
      connector_base_url: "https://cccc.example.test",
    },
  });
  mocks.update.mockResolvedValue({
    ok: true,
    result: {
      connected: true,
      instructions: "Create a native Work event task: cccc.dots.ready; actor_token=synthetic-only",
    },
  });
  vi.stubGlobal("confirm", vi.fn().mockReturnValue(true));
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: mocks.copy.mockResolvedValue(undefined) },
    configurable: true,
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
};
beforeEach(setupCase);
const teardownCase = async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
};
afterEach(teardownCase);
const render = async (props: Partial<React.ComponentProps<typeof DotsActorPanel>> = {}) => {
  await act(async () =>
    root.render(<DotsActorPanel groupId="g_a" actorId="dot" isVisible {...props} />),
  );
};
const button = (text: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === text)!;

it("keeps task-update guidance reachable for an enabled Actor waiting for its Dot to claim", async () => {
  mocks.load.mockResolvedValue(
    state({
      enabled: true,
      connected: true,
      subscribed: true,
      phase: "delivered",
      pending_count: 1,
    }),
  );
  await render({ setup: true });
  expect(mocks.update).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("dotsActor.nativeStepPasteConfirm");
  await act(async () => button("dotsActor.getInstructions").click());
  expect(mocks.update).toHaveBeenCalledTimes(1);
  expect(mocks.update).toHaveBeenCalledWith("g_a", "dot", "connect", undefined);
  expect(host.textContent).toContain("dotsActor.nativeStepPasteConfirm");
  expect(host.querySelector("dl")).toBeNull();
  expect(host.querySelector("li[data-step]")).toBeNull();
  expect(button("dotsActor.disconnect").disabled).toBe(false);
  await act(async () => button("dotsActor.copyInstructions").click());
  expect(mocks.copy).toHaveBeenCalledWith(host.querySelector("textarea")!.value);
});

it("pauses only after disconnect confirmation and never disconnects if pausing fails", async () => {
  mocks.load.mockResolvedValue(
    state({ enabled: true, connected: true, subscribed: true, phase: "ready" }),
  );
  await render({ setup: true });
  vi.mocked(confirm).mockReturnValue(false);
  await act(async () => button("dotsActor.disconnect").click());
  expect(mocks.stop).not.toHaveBeenCalled();
  expect(mocks.update).not.toHaveBeenCalled();
  vi.mocked(confirm).mockReturnValue(true);
  mocks.stop.mockResolvedValue({ ok: false, error: { message: "pause failed" } });
  await act(async () => button("dotsActor.disconnect").click());
  expect(mocks.stop).toHaveBeenCalledExactlyOnceWith("g_a", "dot");
  expect(mocks.update).not.toHaveBeenCalled();
  expect(host.textContent).toContain("pause failed");
});

it("waits for pause before disconnecting the same Actor and preserves a newly discovered unfinished turn", async () => {
  mocks.load.mockResolvedValue(
    state({ enabled: true, connected: true, subscribed: true, phase: "ready" }),
  );
  await render({ setup: true, isRunning: true });
  let finish!: (value: unknown) => void;
  mocks.stop.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  await act(async () => button("dotsActor.disconnect").click());
  expect(mocks.stop).toHaveBeenCalledOnce();
  expect(mocks.update).not.toHaveBeenCalled();
  mocks.load.mockResolvedValue(
    state({
      enabled: false,
      connected: true,
      subscribed: true,
      phase: "interrupted",
      active_turn_id: "just-claimed",
    }),
  );
  mocks.update.mockResolvedValue({
    ok: false,
    error: { code: "delivery_unresolved", message: "unfinished" },
  });
  await act(async () => finish({ ok: true, result: {} }));
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith("g_a", "dot", "disconnect", undefined);
  expect(host.textContent).toContain("nativeActor.connectionBusy");
  expect(button("dotsActor.disconnect").disabled).toBe(true);
  expect(button("nativeActor.endTurn")).toBeDefined();
});
it("requires review confirmation and sends only the exact unfinished turn", async () => {
  mocks.load.mockResolvedValue(
    state({ connected: true, subscribed: true, phase: "failed", active_turn_id: "turn_exact" }),
  );
  await render();
  vi.mocked(confirm).mockReturnValue(false);
  await act(async () => button("nativeActor.endTurn").click());
  expect(mocks.update).not.toHaveBeenCalled();
  vi.mocked(confirm).mockReturnValue(true);
  await act(async () => button("nativeActor.endTurn").click());
  expect(mocks.update).toHaveBeenCalledWith("g_a", "dot", "resolve", "turn_exact");
});

it("keeps late read errors out of a new Actor visit", async () => {
  let finish!: (value: unknown) => void;
  mocks.load.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  mocks.load.mockResolvedValue(state({ group_id: "g_b", phase: "ready", subscribed: true }));
  await render({ groupId: "g_b" });
  await act(async () => finish({ ok: false, error: { message: "old group read failed" } }));
  expect(host.textContent).toContain("dotsActor.phases.ready");
  expect(host.textContent).not.toContain("old group read failed");
});
it("shows a neutral completion timestamp and subscription expiry", async () => {
  let firstIter = true;
  for (const [language, expiry] of [
    ["en", "10/12/2026, 1:34:56 PM"],
    ["zh", "2026/10/12 13:34:56"],
    ["ja", "2026/10/12 13:34:56"],
  ]) {
    if (!firstIter) {
      await teardownCase();
      await setupCase();
    }
    firstIter = false;
    mocks.language = language;
    const now = new Date(2026, 9, 12, 12, 34, 56);
    vi.setSystemTime(now);
    mocks.load.mockResolvedValue(
      state({
        connected: true,
        subscribed: true,
        phase: "ready",
        subscription_expires_at: new Date(2026, 9, 12, 13, 34, 56).getTime(),
        last_execution: {
          turn_id: "turn-fixture",
          event_ids: ["event-fixture"],
          status: "done",
          completed_at: new Date(now.getTime() - 1_000).toISOString(),
        },
      }),
    );
    await render();
    expect(host.textContent).toContain("dotsActor.lastExecution.done · 12:34");
    expect(host.textContent).not.toContain("just now");
    expect(host.textContent).toContain(`dotsActor.subscriptionExpires: ${expiry}`);
  }
});
it("keeps the last authoritative status through read failure and preserves action errors after read recovery", async () => {
  mocks.load.mockResolvedValue(state({ connected: true, subscribed: true, phase: "stopped" }));
  await render({ setup: true });
  mocks.update.mockResolvedValue({ ok: false, error: { message: "action rejected" } });
  await act(async () => button("dotsActor.disconnect").click());
  mocks.load.mockResolvedValue({ ok: false, error: { message: "status unavailable" } });
  await act(async () => vi.advanceTimersByTimeAsync(2_000));
  expect(button("dotsActor.disconnect").disabled).toBe(false);
  expect(host.textContent).toContain("status unavailable");
  mocks.load.mockResolvedValue(state({ connected: true, subscribed: true, phase: "stopped" }));
  await act(async () => vi.advanceTimersByTimeAsync(2_000));
  expect(host.textContent).not.toContain("status unavailable");
  expect(host.textContent).toContain("action rejected");
});

it("keeps connection-changing controls locked for an unfinished turn and exposes no writable setup to read-only users", async () => {
  mocks.load.mockResolvedValue(
    state({ connected: true, phase: "working", active_turn_id: "turn-active" }),
  );
  await render({ setup: true });
  expect(button("dotsActor.getInstructions").disabled).toBe(true);
  await render({ setup: true, readOnly: true });
  expect(button("dotsActor.getInstructions")).toBeUndefined();
  expect(button("dotsActor.disconnect")).toBeUndefined();
  expect(button("dotsActor.sharedSettings")).toBeUndefined();
  expect(mocks.update).not.toHaveBeenCalled();
});

it("explains an unconnected read-only Actor and keeps the expired subscription time visible in the runtime pane", async () => {
  vi.setSystemTime(new Date(2026, 9, 12, 14, 34, 56));
  mocks.load.mockResolvedValue(state());
  await render({ setup: false, readOnly: true });
  expect(host.textContent).toContain("dotsActor.adminSetup");
  mocks.load.mockResolvedValue(
    state({
      connected: true,
      subscribed: false,
      phase: "waiting_subscription",
      subscription_expires_at: new Date(2026, 9, 12, 13, 34, 56).getTime(),
    }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(2_000));
  expect(host.textContent).toContain("dotsActor.subscriptionExpired:");
});

it("publishes only the current Actor's accepted GET snapshot and retains it on a later read failure", async () => {
  const onStateChange = vi.fn();
  mocks.load.mockResolvedValueOnce(state({ group_id: "g_other", phase: "ready" }));
  await render({ setup: false, onStateChange });
  expect(onStateChange).not.toHaveBeenCalled();
  mocks.load.mockResolvedValue(state({ connected: true, subscribed: true, phase: "ready" }));
  await act(async () => vi.advanceTimersByTimeAsync(2_000));
  expect(onStateChange).toHaveBeenCalledWith(expect.objectContaining({ phase: "ready" }));
  mocks.load.mockRejectedValue(new Error("synthetic read failure"));
  await act(async () => vi.advanceTimersByTimeAsync(2_000));
  expect(onStateChange).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("dotsActor.phases.ready");
  expect(host.textContent).toContain("dotsActor.readFailed");
});

it("does not label a reopened setup as copied when an earlier clipboard operation finishes late", async () => {
  let copied!: () => void;
  mocks.copy.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        copied = resolve;
      }),
  );
  await render();
  await act(async () => button("dotsActor.connect").click());
  await act(async () => button("dotsActor.copyInstructions").click());
  await render({ isVisible: false });
  await render();
  await act(async () => button("dotsActor.connect").click());
  await act(async () => copied());
  expect(button("dotsActor.copied")).toBeUndefined();
  expect(button("dotsActor.copyInstructions")).toBeDefined();
});

it("retires private instructions and rejects a pending action across an administrator-role change", async () => {
  let finish!: (value: unknown) => void;
  mocks.update.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  await act(async () => button("dotsActor.connect").click());
  await render({ canAccessConnection: false });
  await act(async () =>
    finish({ ok: true, result: { instructions: "synthetic retired private setup" } }),
  );
  expect(host.textContent).not.toContain("synthetic retired private setup");
  expect(host.querySelector("textarea")).toBeNull();
  const reads = mocks.load.mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(4_000));
  expect(mocks.load).toHaveBeenCalledTimes(reads);
  await render();
  expect(host.textContent).not.toContain("synthetic retired private setup");
  expect(button("dotsActor.connect").disabled).toBe(false);
});

it("shows the current stage and its working mark only while sending notifications", async () => {
  const cases = [
    ["pending", "notify", false],
    ["delivering", "notify", true],
    ["delivered", "waiting", false],
    ["working", "working", false],
    ["interrupted", "working", false],
    ["failed", "notify", false],
  ] as const;
  for (const [index, [phase, stage, spinning]] of cases.entries()) {
    mocks.load.mockResolvedValue(
      state({ enabled: true, connected: true, subscribed: true, phase }),
    );
    if (index === 0) await render();
    else await act(async () => vi.advanceTimersByTimeAsync(2_000));
    const current = host.querySelector('li[aria-current="step"]')!;
    expect(current.getAttribute("data-step")).toBe(stage);
    if (spinning) {
      // The working mark appears after a short delay, keeping brief sends still.
      await act(async () => vi.advanceTimersByTimeAsync(250));
      expect(current.querySelector(".lcd-spinner[data-shown]")).not.toBeNull();
    } else if (phase !== "interrupted" && phase !== "failed") {
      expect(current.querySelector(".lcd-spinner")).toBeNull();
      expect(current.querySelector("svg")?.getAttribute("class")).toContain("clock");
    } else {
      expect(current.querySelector(".lcd-spinner")).toBeNull();
    }
    if (phase === "delivering") expect(current.textContent).toContain("nativeActor.steps.sending");
    if (phase === "failed") {
      expect(current.textContent).toContain("nativeActor.failed");
      expect(current.textContent).not.toContain("dotsActor.steps.notifyHint");
    }
    if (phase === "interrupted") {
      expect(current.textContent).toContain("nativeActor.interrupted");
      expect(current.textContent).not.toContain("dotsActor.steps.workingHint");
    }
  }
  expect(mocks.update).not.toHaveBeenCalled();
});

it("does not ask an administrator to connect a read-only Actor whose first status read failed", async () => {
  mocks.load.mockResolvedValue({ ok: false, error: { message: "status unavailable" } });
  await render({ readOnly: true });
  expect([...host.querySelectorAll("dl dd")].map((cell) => cell.textContent)).toEqual(
    Array(3).fill("dotsActor.unavailable"),
  );
  expect(host.textContent).not.toContain("dotsActor.adminSetup");
  expect(host.querySelectorAll("button")).toHaveLength(0);

  mocks.load.mockResolvedValue(state());
  await act(async () => vi.advanceTimersByTimeAsync(2_000));
  expect(host.textContent).toContain("dotsActor.adminSetup");
  expect(mocks.update).not.toHaveBeenCalled();
});

it("creates the missing shared connector from step 1 and hands over its private URL only by copy", async () => {
  mocks.connectors.mockResolvedValue({
    ok: true,
    result: { connectors: [], connector_base_url: "https://cccc.example.test" },
  });
  mocks.create.mockResolvedValue({
    ok: true,
    result: {
      connector: {
        connector_id: "shared",
        connector_url_path_token: "https://cccc.example.test/mcp/web-model/shared/token/test-only",
      },
    },
  });
  await render({ onOpenSharedSettings: vi.fn() });
  const step = host.querySelector("[data-dots-plugin-step]")!;
  expect(step.textContent).toContain("dotsActor.setup.noConnector");
  // The shared settings stay reachable beside the one-click creation.
  expect(button("dotsActor.sharedSettings")).toBeTruthy();
  await act(async () => button("dotsActor.setup.createConnector").click());
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith("chatgpt_web", { createOnly: true });
  expect(step.querySelector("[data-chatgpt-plugin-setup]")).not.toBeNull();
  expect(host.textContent).not.toContain("test-only");
  expect(button("dotsActor.setup.createConnector")).toBeUndefined();
  await act(async () => button("webModelShared.copy").click());
  expect(mocks.copy).toHaveBeenLastCalledWith(
    "https://cccc.example.test/mcp/web-model/shared/token/test-only",
  );
});

it("offers no creation when a connector exists or the Web address is not public HTTPS", async () => {
  await render({ onOpenSharedSettings: vi.fn() });
  expect(button("dotsActor.setup.createConnector")).toBeUndefined();
  expect(mocks.create).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  root = createRoot(host);
  mocks.connectors.mockResolvedValue({
    ok: true,
    result: { connectors: [], connector_base_url: "http://localhost:8848" },
  });
  await render({ onOpenSharedSettings: vi.fn() });
  expect(button("dotsActor.setup.createConnector")).toBeUndefined();
  expect(host.textContent).toContain("webModelShared.publicUrlInvalid");
});

it("leaves a connector created elsewhere untouched when the page was stale", async () => {
  mocks.connectors.mockResolvedValue({
    ok: true,
    result: { connectors: [], connector_base_url: "https://cccc.example.test" },
  });
  mocks.create.mockResolvedValue({
    ok: true,
    result: { outcome: "existing", connector: { connector_id: "shared" } },
  });
  await render({ onOpenSharedSettings: vi.fn() });
  await act(async () => button("dotsActor.setup.createConnector").click());
  expect(host.textContent).toContain("dotsActor.setup.connectorExists");
  expect(host.querySelector("[data-chatgpt-plugin-setup]")).toBeNull();
  expect(button("dotsActor.setup.createConnector")).toBeUndefined();
  expect(button("dotsActor.sharedSettings")).toBeTruthy();
});

it("reports a connector-read failure and allows an explicit retry", async () => {
  let firstIter = true;
  for (const failure of ["network", "api"]) {
    if (!firstIter) {
      await teardownCase();
      await setupCase();
    }
    firstIter = false;
    mocks.connectors.mockResolvedValue({
      ok: true,
      result: { connectors: [], connector_base_url: "https://cccc.example.test" },
    });
    if (failure === "network") mocks.connectors.mockRejectedValueOnce(new Error("offline"));
    else
      mocks.connectors.mockResolvedValueOnce({
        ok: false,
        error: { code: "io_error", message: "probe-only failure" },
      });
    await render({ onOpenSharedSettings: vi.fn() });
    const step = host.querySelector("[data-dots-plugin-step]")!;
    expect(step.querySelector('[role="alert"]')?.textContent).toContain(
      "dotsActor.setup.connectorReadFailed",
    );
    expect(button("dotsActor.setup.createConnector")).toBeUndefined();
    expect(mocks.create).not.toHaveBeenCalled();
    await act(async () => button("common:retry").click());
    expect(mocks.connectors).toHaveBeenCalledTimes(2);
    expect(step.querySelector('[role="alert"]')).toBeNull();
    expect(button("dotsActor.setup.createConnector")).toBeTruthy();
    expect(mocks.create).not.toHaveBeenCalled();
  }
});

it("retains setup guidance and read-only restrictions in the daily pane", async () => {
  const onSettings = vi.fn();
  await render({ setup: false, onSettings });
  expect(button("dotsActor.connect")).toBeDefined();
  expect(host.querySelector("li[data-setup-step]")).not.toBeNull();
  await render({ setup: false, readOnly: true, onSettings });
  expect(button("dotsActor.connectionSettings")).toBeUndefined();
  expect(button("dotsActor.connect")).toBeUndefined();
  expect(host.textContent).toContain("dotsActor.adminSetup");
  expect(onSettings).not.toHaveBeenCalled();
  expect(mocks.update).not.toHaveBeenCalled();
});

it("keeps compact setup and interrupted task recovery reachable without automatic writes", async () => {
  const onExpand = vi.fn();
  await render({ compact: true, onExpand });
  await act(async () => button("dotsActor.openDetails").click());
  expect(onExpand).toHaveBeenCalledOnce();
  expect(mocks.update).not.toHaveBeenCalled();
  mocks.load.mockResolvedValue(
    state({
      connected: true,
      paired: true,
      subscribed: true,
      phase: "interrupted",
      active_turn_id: "unfinished",
      error_code: "dots_execution_interrupted",
    }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(host.textContent).toContain("dotsActor.errors.executionInterrupted");
  expect(button("nativeActor.endTurn")).not.toBeUndefined();
  await act(async () => button("nativeActor.endTurn").click());
  expect(mocks.update).toHaveBeenCalledWith("g_a", "dot", "resolve", "unfinished");
});
