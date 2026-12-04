import { createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { CodexVoiceSessionController } from "../../features/codexVoice/useCodexVoiceSessionController";
import { CodexVoiceAnalystModal } from "./CodexVoiceAnalystModal";
import { chetConversationStub } from "../../features/chet/chetTestSupport";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../hooks/useModalA11y", () => ({
  useModalA11y: () => ({ modalRef: createRef<HTMLDivElement>() }),
}));
vi.mock("../../features/codexVoice/VoiceAnalystTerminal", () => ({
  VoiceAnalystTerminal: ({ isVisible }: { isVisible: boolean }) => (
    <div data-visible={String(isVisible)}>embedded-analyst-terminal</div>
  ),
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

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

describe("CodexVoiceAnalystModal", () => {
  it("does not animate muted, external or blocked voice activity", () => {
    const markup = (overrides: Partial<CodexVoiceSessionController>) =>
      renderToStaticMarkup(
        <CodexVoiceAnalystModal
          chet={chetConversationStub()}
          isOpen
          isDark={false}
          isSmallScreen={false}
          controller={controller({ phase: "listening", isEngaged: true, ...overrides })}
          onClose={vi.fn()}
        />,
      );
    expect(markup({})).toContain('data-status-motion="working"');
    expect(markup({ microphoneMuted: true })).not.toContain('data-status-motion="working"');
    expect(markup({ externalCall: true })).not.toContain('data-status-motion="working"');
    expect(markup({ phase: "speaking", playbackBlocked: true })).not.toContain(
      'data-status-motion="working"',
    );
    const readiness = controller().readiness!;
    const blocked = markup({
      phase: "preparing",
      isEngaged: false,
      readiness: { ...readiness, analyst_runtime_available: false },
    });
    const dot = blocked.match(/<span[^>]*data-status-dot="attention"[^>]*>/)?.[0];
    expect(dot).toBeDefined();
    expect(dot).not.toContain("animate-pulse");
  });

  it("shows accumulated current-turn captions", () => {
    const html = renderToStaticMarkup(
      <CodexVoiceAnalystModal
        chet={chetConversationStub()}
        isOpen
        isDark={false}
        isSmallScreen={false}
        controller={controller({
          conversation: [
            { id: "user", role: "user", text: "今天天气怎么样", final: true },
            { id: "assistant", role: "assistant", text: "我来帮你查一下。", final: true },
          ],
        })}
        onClose={vi.fn()}
      />,
    );

    expect(html).toContain("今天天气怎么样");
    expect(html).toContain("我来帮你查一下。");
  });
});
