import type { TFunction } from "i18next";
import type { GlobalTabId } from "./types";

export function instanceSettingsTabs(
  globalSettingsEnabled: boolean,
  currentBrowserSignedIn: boolean,
  notificationsAllowed: boolean,
  t: TFunction<"settings">,
): { id: GlobalTabId; label: string }[] {
  return [
    ...(globalSettingsEnabled
      ? [
          { id: "privacy" as const, label: t("tabs.privacy") },
          { id: "account" as const, label: t("tabs.account") },
          { id: "capabilities" as const, label: t("tabs.capabilities") },
          { id: "actorProfiles" as const, label: t("tabs.actorProfiles") },
          { id: "voice" as const, label: t("tabs.voice") },
        ]
      : []),
    // Non-admin signed-in users see My Profiles; admin already has Actor Profiles covering all
    ...(currentBrowserSignedIn && !globalSettingsEnabled
      ? [{ id: "myProfiles" as const, label: t("tabs.myProfiles") }]
      : []),
    ...(notificationsAllowed && (globalSettingsEnabled || currentBrowserSignedIn)
      ? [{ id: "notifications" as const, label: t("tabs.notifications") }]
      : []),
    // Each signed-in identity keeps its own reply templates, administrator or not.
    ...(globalSettingsEnabled || currentBrowserSignedIn
      ? [{ id: "quickReplies" as const, label: t("tabs.quickReplies") }]
      : []),
    ...(globalSettingsEnabled
      ? [
          { id: "branding" as const, label: t("tabs.branding") },
          { id: "webAccess" as const, label: t("tabs.webAccess") },
          { id: "sessionAccess" as const, label: t("tabs.sessionAccess") },
          {
            id: "webModels" as const,
            label: t("tabs.webModels", { defaultValue: "ChatGPT Web Model" }),
          },
          { id: "update" as const, label: t("tabs.update") },
          { id: "developer" as const, label: t("tabs.developer") },
        ]
      : []),
  ];
}
