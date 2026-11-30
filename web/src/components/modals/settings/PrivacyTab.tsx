import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../ui/button";
import { SettingsCard, SettingsPage, SettingsRow, SettingsSwitch } from "./SettingsKit";
import { usePrivacySettings } from "./usePrivacySettings";

export function PrivacyTab() {
  const { t } = useTranslation("settings");
  const id = useId();
  const state = usePrivacySettings();
  return (
    <SettingsPage title={t("privacy.title")} description={t("privacy.description")}>
      <SettingsCard>
        <SettingsRow
          labelId={id}
          label={t("privacy.antigravityHooks")}
          help={t("privacy.antigravityHooksHelp")}
        >
          <SettingsSwitch
            labelledBy={id}
            checked={state.settings?.antigravity_hooks ?? false}
            disabled={state.loading || state.busy || !state.settings}
            onChange={state.change}
          />
        </SettingsRow>
        <p className="px-5 pb-4 text-xs leading-5 text-[var(--color-text-muted)]">
          {t("privacy.restartHint")}
        </p>
      </SettingsCard>
      {state.loading && <p role="status">{t("common:loading")}</p>}
      {state.error && (
        <div role="alert" className="text-sm text-[var(--color-text-secondary)]">
          <p>{state.error}</p>
          {!state.settings && (
            <Button variant="secondary" onClick={() => void state.refresh()}>
              {t("common:retry")}
            </Button>
          )}
        </div>
      )}
      {state.saved && (
        <p role="status" className="text-sm text-[var(--color-text-secondary)]">
          {t("saveFeedback.saved")}
        </p>
      )}
    </SettingsPage>
  );
}
