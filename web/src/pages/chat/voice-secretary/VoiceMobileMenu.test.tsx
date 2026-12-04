// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { VoiceMobileMenu } from "./VoiceMobileMenu";
import type { VoiceSecretaryCaptureMode } from "./voiceSecretaryTypes";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

describe("mobile voice options", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const onModeChange = vi.fn();
  const onLanguageChange = vi.fn();
  const onPromptAutoRefineChange = vi.fn();
  const onOptimize = vi.fn();
  const onWorkspace = vi.fn();
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  async function open(
    settingsLocked = false,
    promptAutoRefine = false,
    languageSaving = false,
    disabled = false,
    mode: VoiceSecretaryCaptureMode = "prompt",
  ) {
    await act(async () => {
      root.render(
        <VoiceMobileMenu
          disabled={disabled}
          settingsLocked={settingsLocked}
          promptAutoRefine={promptAutoRefine}
          onPromptAutoRefineChange={onPromptAutoRefineChange}
          mode={mode}
          modes={[
            { key: "prompt", label: "Prompt" },
            { key: "document", label: "Document" },
            { key: "instruction", label: "Ask" },
          ]}
          onModeChange={onModeChange}
          language="mixed"
          languageDisabled={settingsLocked || languageSaving}
          languages={[
            { value: "mixed", label: "Mixed" },
            { value: "en-US", label: "English" },
          ]}
          onLanguageChange={onLanguageChange}
          optimizeLabel="Optimize"
          optimizeDisabled={false}
          onOptimize={onOptimize}
          workspaceLabel="Workspace"
          onWorkspace={onWorkspace}
        />,
      );
    });
    if (host.querySelector("button")!.getAttribute("aria-expanded") !== "true") {
      await act(async () => host.querySelector("button")!.click());
    }
  }
  function option(text: string) {
    return [...document.querySelectorAll<HTMLButtonElement>(".voice-mobile-menu button")].find(
      (b) => b.textContent === text,
    )!;
  }
  it("changes language through the same menu", async () => {
    await open();
    await act(async () => option("English").click());
    expect(onLanguageChange).toHaveBeenCalledWith("en-US");
  });
  it("closes an open menu when its control becomes unavailable", async () => {
    await open();
    expect(option("Workspace")).toBeDefined();
    await open(false, true, false, true);
    expect(option("Workspace")).toBeUndefined();
    expect(host.querySelector("button")!.disabled).toBe(true);
    expect(onWorkspace).not.toHaveBeenCalled();
    expect(onModeChange).not.toHaveBeenCalled();
  });
});
