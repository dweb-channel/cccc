import { afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import i18n, { i18nReady } from "../i18n";
import { formatDaemonError } from "./daemonErrorText";

const MAPPED_CODES = [
  "delivery_in_progress",
  "delivery_ambiguous",
  "already_delivered",
  "shutdown_in_progress",
  "runtime_shutting_down",
  "daemon_unavailable",
  "path_not_found",
  "not_dir",
  "invalid_project_root",
  "no_enabled_recipients",
  "file_too_large",
  "actor_browser_busy",
  "actor_switch_pending",
  "group_copy_invalid_package",
] as const;

const LIMIT_MAPPED_CODES = [
  { code: "avatar_too_large", maxBytes: 2 * 1024 * 1024, expectedLimit: "2 MiB" },
  { code: "branding_asset_too_large", maxBytes: 2 * 1024 * 1024, expectedLimit: "2 MiB" },
  { code: "group_copy_too_large", maxBytes: 1024 * 1024 * 1024, expectedLimit: "1 GiB" },
] as const;

describe("formatDaemonError", () => {
  beforeAll(async () => {
    await i18nReady;
    await i18n.changeLanguage("en");
  });

  afterEach(async () => {
    if (i18n.language !== "en") await i18n.changeLanguage("en");
  });

  it.each(["en", "zh", "ja"] as const)("formats actionable daemon errors in %s", async (lang) => {
    await i18n.changeLanguage(lang);
    const suffix = (code: string) => (lang === "en" ? `(${code})` : `（${code}）`);

    const examples = [
      ...MAPPED_CODES.map((code) => ({
        error: { code, message: "raw daemon text" },
        visible: [suffix(code)],
        hidden: ["raw daemon text", "daemonErrors."],
      })),
      ...LIMIT_MAPPED_CODES.map(({ code, maxBytes, expectedLimit }) => ({
        error: { code, message: "raw daemon text", details: { max_bytes: maxBytes } },
        visible: [expectedLimit, suffix(code)],
        hidden: ["raw daemon text", "{{limit}}"],
      })),
      ...["branding_asset_unsupported_type", "avatar_unsupported_type"].map((code) => ({
        error: {
          code,
          message: "unsupported asset type: text/plain",
          details: { accepted: ["PNG", "JPEG", "WebP"] },
        },
        visible: ["PNG, JPEG, WebP", suffix(code)],
        hidden: ["text/plain", "{{types}}"],
      })),
      {
        error: { code: "qoder_login_required", message: "raw authorization error" },
        visible: ["qoder login"],
        hidden: ["raw authorization error", "qoder_login_required", "vibe-acp"],
      },
      {
        error: { code: "vibe_credentials_required", message: "raw credentials error" },
        visible: ["vibe-acp --setup"],
        hidden: ["qoder login", "raw credentials error", "vibe_credentials_required"],
      },
    ];

    for (const { error, visible, hidden } of examples) {
      const message = formatDaemonError(error);
      const row = `${lang} / ${error.code}`;
      for (const text of visible) expect(message, row).toContain(text);
      for (const text of hidden) expect(message, row).not.toContain(text);
    }
  });

  it("falls back to raw diagnostic when max_bytes is missing or invalid", async () => {
    await i18n.changeLanguage("zh");
    for (const { code } of LIMIT_MAPPED_CODES) {
      expect(formatDaemonError({ code, message: "raw limit text" })).toBe(
        `${code}: raw limit text`,
      );
      expect(
        formatDaemonError({ code, message: "raw limit text", details: { max_bytes: 0 } }),
      ).toBe(`${code}: raw limit text`);
      expect(
        formatDaemonError({ code, message: "raw limit text", details: { max_bytes: "2 MiB" } }),
      ).toBe(`${code}: raw limit text`);
    }
  });

  it("falls back to the raw message when the accepted types are missing", async () => {
    await i18n.changeLanguage("zh");
    for (const code of ["branding_asset_unsupported_type", "avatar_unsupported_type"] as const) {
      expect(formatDaemonError({ code, message: "raw type text" }, "failed")).toBe("raw type text");
      expect(formatDaemonError({ code, message: "raw type text", details: { accepted: [] } })).toBe(
        `${code}: raw type text`,
      );
    }
  });
});
