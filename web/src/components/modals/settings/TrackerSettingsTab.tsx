import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  getTrackerSettings,
  saveTrackerSettings,
  type TrackerSettings,
  type TrackerSettingsInput,
} from "../../../services/api/trackers";
import { SettingsCard, SettingsPage } from "./SettingsKit";
import { TrackerGithubSection } from "./TrackerGithubSection";
import { TrackerJiraSection } from "./TrackerJiraSection";

type ProviderKind = "github" | "jira";

export function TrackerSettingsTab({ groupId }: { groupId: string }) {
  const { t } = useTranslation("settings");
  const [saved, setSaved] = useState<TrackerSettings | null>(null);
  const [expanded, setExpanded] = useState<ProviderKind | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState(false);
  const active = useRef(true);

  useEffect(() => {
    active.current = true;
    let current = true;
    void getTrackerSettings(groupId).then((result) => {
      if (!current) return;
      if (result.ok) {
        setSaved(result.result);
      } else {
        setError(result.error.message);
      }
    });
    return () => {
      current = false;
      active.current = false;
    };
  }, [groupId]);

  function clearStatus() {
    setError("");
    setSuccess(false);
  }

  function toggleProvider(provider: ProviderKind) {
    clearStatus();
    setExpanded((prev) => (prev === provider ? null : provider));
  }

  // 仅提交变更侧字段（省略未改动的来源），避免并发修改覆盖另一侧配置
  async function persistPatch(patch: TrackerSettingsInput) {
    if (busy) return;
    setBusy(true);
    clearStatus();
    const result = await saveTrackerSettings(groupId, patch);
    if (!active.current) return;
    setBusy(false);
    if (!result.ok) {
      setError(result.error.code === "invalid_args" ? t("tracker.invalid") : result.error.message);
      return;
    }
    setSaved(result.result);
    setExpanded(null);
    setSuccess(true);
  }

  return (
    <SettingsPage title={t("tabs.trackers")} description={t("tracker.scope")}>
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300"
        >
          {error}
        </div>
      )}
      {success && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300"
        >
          {t("tracker.saved")}
        </div>
      )}
      {!saved && !error && (
        <p role="status" className="text-sm text-[var(--color-text-secondary)]">
          {t("tracker.loading")}
        </p>
      )}

      {saved && (
        <>
          <SettingsCard tone="default">
            <div className="divide-y divide-[var(--glass-border-subtle)] overflow-hidden rounded-[14px] border border-[var(--glass-border-subtle)] bg-[var(--color-bg-primary)]">
              <TrackerGithubSection
                savedRepo={saved.github_repo}
                expanded={expanded === "github"}
                busy={busy}
                onToggle={() => toggleProvider("github")}
                onClearStatus={clearStatus}
                onSaveRepo={(github_repo) => void persistPatch({ github_repo })}
              />
              <TrackerJiraSection
                savedJira={saved.jira}
                expanded={expanded === "jira"}
                busy={busy}
                onToggle={() => toggleProvider("jira")}
                onClearStatus={clearStatus}
                onSaveJira={(jira) => void persistPatch({ jira })}
              />
            </div>
          </SettingsCard>

          <p className="px-1 text-xs leading-5 text-[var(--color-text-muted)]">
            {t("tracker.importHint")}
          </p>
        </>
      )}
    </SettingsPage>
  );
}
