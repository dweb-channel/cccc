// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { CodexVoiceAnalystInfo } from "../../services/api/codexVoice";
import type { CodexVoiceSessionController } from "../../features/codexVoice/useCodexVoiceSessionController";
import { controlCodexVoiceAnalyst, fetchActiveCodexVoiceCall } from "../../services/api/codexVoice";
import { CodexVoiceAnalystModal } from "./CodexVoiceAnalystModal";
import { chetConversationStub } from "../../features/chet/chetTestSupport";

const backend = vi.hoisted(() => ({ analyst: null as CodexVoiceAnalystInfo | null }));
vi.mock("../../services/api/chet", async (original) => ({
  ...(await original<typeof import("../../services/api/chet")>()),
  fetchChetUnattended: vi.fn(async () => ({ ok: true, result: { enabled: false, since: null } })),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../hooks/useModalA11y", () => ({
  useModalA11y: () => ({ modalRef: createRef<HTMLDivElement>() }),
}));
vi.mock("../../features/codexVoice/CodexVoiceMessageSources", () => ({
  CodexVoiceMessageSources: () => null,
}));
vi.mock("../../features/codexVoice/VoiceAnalystTerminal", () => ({
  VoiceAnalystTerminal: () => <div>native-terminal</div>,
}));
vi.mock("../../services/api/codexVoice", () => ({
  fetchActiveCodexVoiceCall: vi.fn(async () => ({
    ok: true,
    result: { analyst: backend.analyst },
  })),
  controlCodexVoiceAnalyst: vi.fn(async () => ({ ok: true, result: { accepted: true } })),
}));

function fixtureController(): CodexVoiceSessionController {
  return {
    audioDeviceSnapshot: null,
    audioRef: createRef<HTMLAudioElement>(),
    phase: "listening",
    call: null,
    analyst: {
      generation: "fixture-acp",
      structured: true,
      tui_ready: false,
      phase: "working",
      progress: "",
      last_result: "",
      warning: "",
    },
    owned: true,
    checking: false,
    conversation: [],
    notificationPaused: false,
    microphoneMuted: false,
    playbackBlocked: false,
    outputStatus: { queued: 0, blocked: null },
    error: "",
    recoveryOwners: [],
    refreshError: "",
    isStarting: false,
    isEngaged: true,
    externalCall: false,
    analystWorking: true,
    analystWarning: "",
    preferences: { voice: "cove", inputDeviceId: "", outputDeviceId: "" },
    supportedVoices: ["cove"],
    readiness: {
      analyst_runtime: "antigravity",
      analyst_runtime_available: true,
      supported_modes: ["assistant", "persona"],
      realtime_credentials_available: true,
    },
    updatePreferences: vi.fn(),
    updateAnalystSnapshot: vi.fn(),
    refresh: vi.fn(async () => undefined),
    start: vi.fn(async () => undefined),
    disconnect: vi.fn(async () => undefined),
    cancelInvestigation: vi.fn(async () => true),
    toggleMicrophone: vi.fn(),
    resumeAudio: vi.fn(async () => undefined),
    startNewAnalyst: vi.fn(async () => true),
    clearError: vi.fn(),
  };
}

describe("Voice ACP console in the complete modal", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let controller: CodexVoiceSessionController;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.mocked(fetchActiveCodexVoiceCall).mockClear();
    vi.mocked(controlCodexVoiceAnalyst).mockClear();
    controller = fixtureController();
    backend.analyst = {
      ...controller.analyst!,
      permissions: [
        {
          request_id: "0",
          title: "Run search_web?",
          kind: "search",
          details: { query: "Tokyo weather today" },
        },
      ],
    };
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function button(label: string): HTMLButtonElement {
    const found = [...host.querySelectorAll("button")].find((item) => item.textContent === label);
    expect(found, label).toBeDefined();
    return found!;
  }

  async function render(desktop = true, isOpen = true, expandAnalyst = desktop) {
    vi.stubGlobal("matchMedia", () => ({
      matches: desktop,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    await act(async () =>
      root.render(
        <CodexVoiceAnalystModal
          isOpen={isOpen}
          isDark={false}
          isSmallScreen={!desktop}
          controller={controller}
          chet={chetConversationStub()}
          onClose={vi.fn()}
        />,
      ),
    );
    const show = [...host.querySelectorAll("button")].find(
      (item) => item.textContent === "codexVoiceShowAnalyst",
    );
    if (expandAnalyst && isOpen && show) await act(async () => show.click());
  }

  it("marks the narrow Analyst tab without switching to it", async () => {
    controller.analyst = { ...controller.analyst!, permissions: backend.analyst!.permissions };
    await render(false);
    const tab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((item) =>
      item.textContent?.startsWith("chet.activity"),
    )!;
    expect(tab.getAttribute("aria-selected")).toBe("false");
    expect(tab.querySelector("[data-codex-voice-analyst-dot]")).not.toBeNull();
    expect(tab.textContent).toBe("chet.activity · codexVoiceAnalystHasUpdates");
    await act(async () => tab.click());
    expect(tab.querySelector("[data-codex-voice-analyst-dot]")).toBeNull();
  });

  it("keeps ACP task failure details in the output pane and retains disconnection warnings", async () => {
    controller.analyst = {
      ...controller.analyst!,
      phase: "needs_attention",
      warning: "analyst_turn_failed",
      last_error: "Synthetic provider failure",
    };
    controller.analystWarning = "Task failure summary";
    backend.analyst = controller.analyst;
    await render();
    expect(host.textContent).toContain("Synthetic provider failure");
    expect(host.textContent).not.toContain("Task failure summary");
    controller.analyst = { ...controller.analyst, warning: "analyst_disconnected" };
    controller.analystWarning = "Analyst disconnected";
    backend.analyst = controller.analyst;
    await render();
    expect(host.textContent).toContain("Analyst disconnected");
    expect(host.textContent).toContain("Synthetic provider failure");
  });
  async function fill(value: string) {
    // Chet's composer is also a textarea; this is the Analyst console's own input.
    const field = host.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="acpControls.investigationInput"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        field,
        value,
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    return field;
  }

  function ownCall(generation: string) {
    controller.call = {
      generation,
      analyst_generation: "fixture-acp",
      mode: "assistant",
      voice: "cove",
      connected: true,
    };
    controller.owned = true;
  }

  it("preserves the original task ID and call on a failed request, including keyboard retry", async () => {
    ownCall("call-a");
    await render();
    const failure = {
      ok: false,
      error: { code: "fixture_error", message: "Synthetic control failure" },
    };
    vi.mocked(controlCodexVoiceAnalyst).mockResolvedValueOnce(failure as never);
    const field = await fill("fixture investigation");
    await act(async () => button("acpControls.submitInvestigation").click());
    const first = vi.mocked(controlCodexVoiceAnalyst).mock.calls.at(-1)![1];
    expect(field.value).toBe("fixture investigation");
    ownCall("call-b");
    await render();
    vi.mocked(controlCodexVoiceAnalyst).mockResolvedValueOnce(failure as never);
    await act(async () =>
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
      ),
    );
    expect(vi.mocked(controlCodexVoiceAnalyst).mock.calls.at(-1)![1]).toEqual(first);
    await fill("explicit new investigation");
    await act(async () => button("acpControls.submitInvestigation").click());
    const last = vi.mocked(controlCodexVoiceAnalyst).mock.calls.at(-1)![1];
    expect(last).toMatchObject({ text: "explicit new investigation", call_generation: "call-b" });
    if (last.action === "input" && first.action === "input")
      expect(last.input_id).not.toBe(first.input_id);
  });

  it("offers its own input only during this page's assistant call; Enter and IME do not submit", async () => {
    const field = () =>
      host.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="acpControls.investigationInput"]',
      );
    // Without this page's call, typed requests go through Chet's composer.
    controller.owned = false;
    await render();
    expect(field()).toBeNull();
    ownCall("foreign");
    controller.owned = false;
    await render();
    expect(field()).toBeNull();
    ownCall("persona");
    controller.call = { ...controller.call!, mode: "persona", analyst_generation: null };
    await render();
    expect(field()).toBeNull();

    ownCall("call-a");
    await render();
    const input = await fill("call task");
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          ctrlKey: true,
          isComposing: true,
          bubbles: true,
        }),
      );
    });
    expect(controlCodexVoiceAnalyst).not.toHaveBeenCalled();
    // Text typed during the call stays when it ends, and then stays here.
    controller.call = null;
    controller.owned = false;
    await render();
    expect(field()?.value).toBe("call task");
    expect(host.textContent).toContain("acpControls.localHint");
    await act(async () => button("acpControls.submitInvestigation").click());
    expect(vi.mocked(controlCodexVoiceAnalyst).mock.calls.at(-1)![1]).toMatchObject({
      call_generation: null,
    });
  });

  it("shows a failed investigation once with its partial result and original task", async () => {
    backend.analyst = {
      ...backend.analyst!,
      permissions: [],
      manual_task_id: "failed-one",
      last_error: "Synthetic task failure",
      last_result: "Partial result",
      manual_tasks: [
        {
          id: "failed-one",
          text: "original investigation",
          call_generation: null,
          status: "failed",
          result: "Partial result",
          error: "Synthetic task failure",
        },
      ],
    };
    await render();
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(host.textContent).toContain("original investigation");
    expect(host.textContent).toContain("Partial result");
    expect(host.textContent).toContain("acpControls.partialOutput");
    expect(host.textContent).toContain("acpControls.localResult");
    expect(host.textContent!.indexOf("acpControls.partialOutput")).toBeLessThan(
      host.textContent!.indexOf("Partial result"),
    );
    backend.analyst = {
      ...backend.analyst,
      manual_tasks: [
        { ...backend.analyst.manual_tasks![0], status: "unconfirmed", error: "Disconnected" },
      ],
    };
    await act(async () => vi.advanceTimersByTimeAsync(1200));
    expect(host.textContent).toContain("acpControls.taskStatus.unconfirmed");
    expect(host.textContent).toContain("acpControls.outcomeUnconfirmed");
    expect(host.textContent).not.toContain("acpControls.turnFailed");
  });
  it("does not let an older GET or socket snapshot erase an accepted task", async () => {
    let releaseRead!: (value: unknown) => void;
    vi.mocked(fetchActiveCodexVoiceCall).mockReturnValueOnce(
      new Promise((resolve) => {
        releaseRead = resolve as (value: unknown) => void;
      }) as never,
    );
    ownCall("call-a");
    await render();
    const accepted = {
      ...controller.analyst!,
      manual_task_id: null,
      manual_tasks: [
        {
          id: "accepted",
          text: "Accepted task",
          call_generation: "call-a",
          status: "queued",
          result: "",
          error: "",
        },
      ],
    };
    vi.mocked(controlCodexVoiceAnalyst).mockResolvedValueOnce({
      ok: true,
      result: { accepted: true, analyst: accepted },
    });
    await fill("Accepted task");
    await act(async () => button("acpControls.submitInvestigation").click());
    expect(host.textContent).toContain("Accepted task");
    await act(async () =>
      releaseRead({ ok: true, result: { analyst: { ...controller.analyst, manual_tasks: [] } } }),
    );
    expect(host.textContent).toContain("Accepted task");
    controller.analyst = { ...controller.analyst!, manual_tasks: [], phase: "working" };
    await render();
    expect(host.textContent).toContain("Accepted task");
    backend.analyst = accepted;
  });
});
