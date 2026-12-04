import { describe, expect, it } from "vite-plus/test";
import type { CodexVoiceReadiness } from "../../services/api";
import en from "../../i18n/locales/en/modals.json";
import zh from "../../i18n/locales/zh/modals.json";
import ja from "../../i18n/locales/ja/modals.json";
import { codexVoiceReadinessProblem } from "./codexVoiceControllerText";

const ready: CodexVoiceReadiness = {
  supported_modes: ["assistant", "persona"],
  analyst_runtime: "antigravity",
  analyst_runtime_available: true,
  realtime_credentials_available: true,
};

describe("Voice readiness diagnostics", () => {
  it("gives the exact ACP setup command in every supported language", () => {
    for (const locale of [en, zh, ja] as const) {
      const text = codexVoiceReadinessProblem(
        (key) => locale[key as keyof typeof locale] as string,
        { ...ready, analyst_runtime_available: false, analyst_runtime_setup_required: true },
      );
      expect(text, locale.codexVoiceAnalystRuntimeMissing).toContain(
        "cccc setup --runtime antigravity --runtime-mode acp --login",
      );
      expect(text, locale.codexVoiceAnalystRuntimeMissing).not.toBe(
        locale.codexVoiceAnalystRuntimeMissing,
      );
    }
  });

  it("names a retired Chet runtime before any detection result", () => {
    const t = (key: string) => key;
    expect(
      codexVoiceReadinessProblem(t, {
        ...ready,
        analyst_runtime: "cursor",
        analyst_runtime_available: true,
        runtime_retired: true,
      }),
    ).toBe("common:daemonErrors.runtime_retired");
  });
});
