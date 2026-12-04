// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import type { CodexVoiceSessionController } from "../../features/codexVoice/useCodexVoiceSessionController";

import { CodexVoiceMobileDock } from "../../features/codexVoice/CodexVoiceShellSurfaces";
import { chetConversationStub } from "../../features/chet/chetTestSupport";
import type { CodexVoiceShellState } from "../../features/codexVoice/useCodexVoiceShell";
import { CodexVoiceDock } from "./CodexVoiceDock";

const unattended = vi.hoisted(() => ({ enabled: false, refresh: vi.fn(async () => undefined) }));
vi.mock("../../stores/useUnattendedStore", () => ({
  useUnattendedStore: (select: (state: unknown) => unknown) =>
    select({
      unattended: unattended.enabled ? { enabled: true, since: "t" } : null,
      refresh: unattended.refresh,
    }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

function controller(
  overrides: Partial<CodexVoiceSessionController> = {},
): CodexVoiceSessionController {
  return {
    audioDeviceSnapshot: null,
    audioRef: createRef<HTMLAudioElement>(),
    phase: "idle",
    call: null,
    analyst: null,
    owned: false,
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
    isEngaged: false,
    externalCall: false,
    analystWorking: false,
    analystWarning: "",
    preferences: { voice: "cove", inputDeviceId: "", outputDeviceId: "" },
    supportedVoices: ["cove"],
    readiness: {
      analyst_runtime: "codex",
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
    ...overrides,
  };
}

describe("CodexVoiceDock", () => {
  it("marks something new in Chet's history on the entry, naming it only in its tooltip", () => {
    for (const surface of ["sidebar", "mobile", "collapsed"] as const) {
      const markup = (unread: boolean) =>
        renderToStaticMarkup(
          <CodexVoiceDock
            controller={controller()}
            chetUnread={unread}
            variant={surface === "mobile" ? "mobile" : "sidebar"}
            collapsed={surface === "collapsed"}
            onOpen={vi.fn()}
            onStart={vi.fn()}
          />,
        );
      expect(markup(false)).not.toContain("data-chet-unread");
      const unread = markup(true);
      expect(unread).toContain("data-chet-unread");
      expect(unread).toContain('aria-label="modals:chet.open · modals:chet.unread"');
      expect(unread).toContain("Chet · modals:chet.subtitle · modals:chet.unread");
    }
  });

  it("shows Chet's head in the dock, moving only while Chet itself works", () => {
    for (const surface of ["sidebar", "mobile", "collapsed"] as const) {
      const markup = (overrides: Partial<CodexVoiceSessionController>, chetWorking = false) =>
        renderToStaticMarkup(
          <CodexVoiceDock
            controller={controller(overrides)}
            chetWorking={chetWorking}
            variant={surface === "mobile" ? "mobile" : "sidebar"}
            collapsed={surface === "collapsed"}
            onOpen={vi.fn()}
            onStart={vi.fn()}
          />,
        );
      expect(markup({})).toContain('data-chet-head="idle"');
      expect(markup({}, true)).toContain('data-chet-head="working"');
      expect(markup({ analystWorking: true })).toContain('data-chet-head="working"');
      // A live call is not Chet's work: the call controls show it and the head stays idle.
      expect(markup({ phase: "listening", owned: true, isEngaged: true })).toContain(
        'data-chet-head="idle"',
      );
      // Something that needs a look takes the head's place with the alert mark.
      expect(markup({ error: "Needs attention" })).not.toContain("data-chet-head");
    }
  });

  it("keeps the live call identity when next-call preferences differ", () => {
    const html = renderToStaticMarkup(
      <CodexVoiceDock
        controller={controller({
          phase: "idle",
          isEngaged: true,
          externalCall: true,
          call: {
            provider: "grok",
            voice: "aurora",
            generation: "call-1",
            analyst_generation: null,
            mode: "assistant",
            connected: true,
          },
          preferences: { provider: "codex", voice: "cove", inputDeviceId: "", outputDeviceId: "" },
        })}
        onOpen={vi.fn()}
        onStart={vi.fn()}
      />,
    );
    expect(html).toContain("modals:codexVoiceProviders.grok");
    expect(html).toContain("Aurora");
    expect(html).toContain("modals:codexVoiceActiveElsewhere");
    expect(html).not.toContain("Cove");
  });

  it("shows stale status instead of advertising ready after a failed snapshot read", () => {
    const html = renderToStaticMarkup(
      <CodexVoiceDock
        controller={controller({ refreshError: "read failed" })}
        onOpen={vi.fn()}
        onStart={vi.fn()}
      />,
    );
    expect(html).toContain("modals:codexVoiceStatusStaleLabel");
    expect(html).not.toContain("modals:codexVoicePhase.failed");
    expect(html).not.toContain("modals:codexVoicePhase.idle");
  });

  it("claims nothing about readiness before the first snapshot", () => {
    const html = renderToStaticMarkup(
      <CodexVoiceDock
        controller={controller({ readiness: null })}
        onOpen={vi.fn()}
        onStart={vi.fn()}
      />,
    );
    expect(html).toContain("modals:chet.subtitle");
    expect(html).not.toContain("modals:codexVoicePhase.idle");
  });

  it("marks dock as needing attention when Chet cannot start due to a host problem", () => {
    for (const surface of ["sidebar", "mobile", "collapsed"] as const) {
      const renderDock = (chetAttention: boolean) =>
        renderToStaticMarkup(
          <CodexVoiceDock
            controller={controller()}
            chetAttention={chetAttention}
            variant={surface === "mobile" ? "mobile" : "sidebar"}
            collapsed={surface === "collapsed"}
            onOpen={vi.fn()}
            onStart={vi.fn()}
          />,
        );

      unattended.enabled = true;
      try {
        const blocked = renderDock(true);
        expect(blocked).toContain("modals:chet.unattendedOn · layout:codexVoiceAttention");
        expect(blocked).not.toContain("data-chet-head");

        const cleared = renderDock(false);
        expect(cleared).not.toContain("layout:codexVoiceAttention");
        expect(cleared).toContain('data-chet-head="idle"');
      } finally {
        unattended.enabled = false;
      }

      const blockedWithoutUnattended = renderDock(true);
      expect(blockedWithoutUnattended).toContain("layout:codexVoiceAttention");
      expect(blockedWithoutUnattended).not.toContain("data-chet-head");
    }
  });

  it("reads unattended mode again when the page becomes visible", () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    unattended.refresh.mockClear();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() =>
      root.render(<CodexVoiceDock controller={controller()} onOpen={vi.fn()} onStart={vi.fn()} />),
    );
    expect(unattended.refresh).toHaveBeenCalledTimes(1);
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(unattended.refresh).toHaveBeenCalledTimes(2);
    act(() => root.unmount());
    document.dispatchEvent(new Event("visibilitychange"));
    expect(unattended.refresh).toHaveBeenCalledTimes(2);
    host.remove();
  });

  it("shows the mobile dock bar for every attention state even when idle and not engaged", () => {
    const voiceFor = (
      controllerOverrides: Partial<CodexVoiceSessionController> = {},
      chetOverrides: Parameters<typeof chetConversationStub>[0] = {},
    ): CodexVoiceShellState =>
      ({
        controller: controller(controllerOverrides),
        chet: chetConversationStub(chetOverrides),
        analystSettings: { hasChanges: false },
        setAnalystSettingsActive: vi.fn(),
        detailsOpen: false,
        start: vi.fn(),
        openDetails: vi.fn(),
        closeDetails: vi.fn(),
      }) as unknown as CodexVoiceShellState;

    expect(renderToStaticMarkup(<CodexVoiceMobileDock voice={voiceFor()} />)).toBe("");

    const withStartProblem = renderToStaticMarkup(
      <CodexVoiceMobileDock
        voice={voiceFor(
          {},
          {
            status: {
              generation: null,
              preparing: [],
              queued: [],
              working: [],
              history_write_failed: false,
              start_problem: { code: "start_failed" },
              owner_busy: false,
            },
          },
        )}
      />,
    );
    expect(withStartProblem).toContain("layout:codexVoiceAttention");

    const withPermission = renderToStaticMarkup(
      <CodexVoiceMobileDock
        voice={voiceFor({
          analyst: {
            generation: "a1",
            tui_ready: false,
            phase: "needs_attention",
            last_result: "",
            warning: "",
            structured: true,
            permissions: [{ request_id: "p1", kind: "permission", title: "Approve" }],
          },
        })}
      />,
    );
    expect(withPermission).toContain("layout:codexVoiceAttention");

    unattended.enabled = true;
    try {
      const withUnavailableRuntime = renderToStaticMarkup(
        <CodexVoiceMobileDock
          voice={voiceFor({
            readiness: { ...controller().readiness!, analyst_runtime_available: false },
          })}
        />,
      );
      expect(withUnavailableRuntime).toContain(
        "modals:chet.unattendedOn · layout:codexVoiceAttention",
      );
    } finally {
      unattended.enabled = false;
    }
  });
});
