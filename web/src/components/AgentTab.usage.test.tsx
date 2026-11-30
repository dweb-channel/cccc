// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { Actor, AgentState } from "../types";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    constructor() {
      throw new Error("a stopped member's header needs no terminal");
    }
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class {} }));
vi.mock("../stores", () => ({
  useGroupStore: (select: (state: unknown) => unknown) =>
    select({ chatByGroup: {}, groupDoc: { group_id: "g_usage", state: "active" } }),
  useUIStore: (select: (state: unknown) => unknown) =>
    select({ actorBusy: {}, canAccessGlobalSettings: true, showError: vi.fn() }),
  useObservabilityStore: (select: (state: unknown) => unknown) =>
    select({ loaded: true, terminalScrollbackLines: 1000 }),
  useTerminalSignalsStore: (select: (state: unknown) => unknown) => select({}),
  useModalStore: (select: (state: unknown) => unknown) =>
    select({ openActorEditor: vi.fn(), openSettingsTarget: vi.fn(), modals: {} }),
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
    terminalReady: false,
    terminalWritable: false,
    canSendInput: () => false,
  }),
}));
vi.mock("./headless/ActorAcpControls", () => ({ ActorAcpControls: () => null }));
vi.mock("../services/api/diagnostics", () => ({
  fetchTerminalTail: async () => ({ ok: true, result: { text: "" } }),
}));
import { AgentTab } from "./AgentTab";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

const agentState: AgentState = {
  id: "dev",
  hot: {
    focus: "Refactor the parser",
    next_action: "Write the migration",
    active_task_id: "T1",
    blockers: [],
  },
  updated_at: "2026-11-30T05:00:00Z",
};
const claude: Actor = {
  id: "dev",
  title: "dev",
  runtime: "claude",
  role: "foreman",
  enabled: true,
  running: false,
  runner_effective: "headless",
  effective_working_state: "stopped",
};

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-30T10:00:00Z"));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

async function render(actor: Actor) {
  await act(async () =>
    root.render(
      <AgentTab
        actor={actor}
        groupId="g_usage"
        agentState={agentState}
        isVisible
        compact={false}
        actorStatusProvisional={false}
        onQuit={vi.fn()}
        onLaunch={vi.fn()}
        onRelaunch={vi.fn()}
        onNewSession={vi.fn()}
        onEdit={vi.fn()}
        onRemove={vi.fn()}
        onInbox={vi.fn()}
        busy=""
        isDark={false}
        isSmallScreen={false}
      />,
    ),
  );
}

const header = () => host.querySelector<HTMLElement>("[data-terminal-expanded-header]")!;

it("shows the usage summary in the header instead of the focus and next card", async () => {
  await render({
    ...claude,
    usage_limits: {
      windows: [
        {
          id: "five_hour",
          label_key: "five_hour",
          window_minutes: 300,
          used_percent: 39,
          resets_at: "2026-11-30T12:00:00Z",
          reached: false,
          stale: false,
        },
        {
          id: "seven_day",
          label_key: "seven_day",
          window_minutes: 10080,
          used_percent: 100,
          resets_at: "2026-12-03T00:00:00Z",
          reached: true,
          stale: false,
        },
      ],
      plan: null,
      source: "claude_statusline",
      updated_at: "2026-11-30T09:57:00Z",
    },
  });
  const card = header().querySelector<HTMLElement>("[data-terminal-usage]")!;
  expect(card).not.toBeNull();
  const rows = [...card.querySelectorAll<HTMLElement>("[data-usage-window]")];
  expect(rows.map((row) => row.dataset.usageWindow)).toEqual(["five_hour", "seven_day"]);
  expect(rows[0].textContent).toContain("39%");
  expect(rows[1].querySelector("[data-usage-reached]")).not.toBeNull();
  expect(card.querySelector("[data-usage-freshness]")?.textContent).toContain("usageUpdated");

  expect(header().querySelector("[data-terminal-agent-state]")).toBeNull();
  expect(header().textContent).not.toContain("Refactor the parser");
  expect(header().textContent).not.toContain("nextShort");
});

it("says the runtime has no usage data rather than estimating", async () => {
  await render({ ...claude, runtime: "kimi", usage_limits: null });
  const card = header().querySelector<HTMLElement>("[data-terminal-usage]")!;
  expect(card.querySelector("[data-usage-empty]")?.textContent).toBe("usageNoData");
  expect(card.querySelector("[data-usage-window]")).toBeNull();
});
