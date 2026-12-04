import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TrackerSettings, TrackerSettingsInput } from "../../../services/api/trackers";
import { SegmentedChoice } from "../../ui/segmented-choice";
import { MonoChip, TrackerSourceHeader } from "./trackerParts";
import {
  dangerButtonClass,
  inputClass,
  labelClass,
  primaryButtonClass,
  secondaryButtonClass,
} from "./types";

type JiraDraft = NonNullable<TrackerSettingsInput["jira"]>;
const emptyJira: JiraDraft = { site: "", mode: "cloud", email: "", project: "", token: "" };

function toJiraDraft(jira: TrackerSettings["jira"]): JiraDraft {
  return jira
    ? { site: jira.site, mode: jira.mode, email: jira.email, project: jira.project, token: "" }
    : { ...emptyJira };
}

function isSameJiraIdentity(draft: JiraDraft, saved: TrackerSettings["jira"]): boolean {
  if (!saved) return false;
  return (
    draft.site.trim().replace(/\/+$/, "") === saved.site &&
    draft.mode === saved.mode &&
    (draft.mode === "server" || draft.email.trim() === saved.email)
  );
}

function JiraMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M11.53 2.47a.75.75 0 0 1 1.06 0l8.94 8.94a.75.75 0 0 1 0 1.06l-3.68 3.68a.75.75 0 0 1-1.06 0l-4.73-4.73a1.5 1.5 0 0 0-2.12 0L5.21 16.15a.75.75 0 0 1-1.06 0L2.47 14.47a.75.75 0 0 1 0-1.06l9.06-10.94Z"
        fill="currentColor"
        opacity="0.9"
      />
      <path
        d="M12 12.94 15.53 16.47a.75.75 0 0 1 0 1.06l-3 3a.75.75 0 0 1-1.06 0l-3-3a.75.75 0 0 1 0-1.06L12 12.94Z"
        fill="currentColor"
        opacity="0.55"
      />
    </svg>
  );
}

/** Jira 议题来源的概览展示与按需编辑区，仅提交 jira 字段并按身份语义保留令牌。 */
export function TrackerJiraSection({
  savedJira,
  expanded,
  busy,
  onToggle,
  onClearStatus,
  onSaveJira,
}: {
  savedJira: TrackerSettings["jira"];
  expanded: boolean;
  busy: boolean;
  onToggle: () => void;
  onClearStatus: () => void;
  onSaveJira: (jira: JiraDraft | null) => void;
}) {
  const { t } = useTranslation("settings");
  const deploymentLabelId = useId();
  const [draft, setDraft] = useState<JiraDraft>(() => toJiraDraft(savedJira));
  const [showToken, setShowToken] = useState(false);

  // 每次展开或保存后同步草稿并重置明文显示与令牌输入框
  useEffect(() => {
    setDraft(toJiraDraft(savedJira));
    setShowToken(false);
  }, [savedJira, expanded]);

  const configured = !!savedJira;
  const sameIdentity = isSameJiraIdentity(draft, savedJira);

  function updateDraft(patch: Partial<JiraDraft>) {
    setDraft((prev) => ({ ...prev, ...patch }));
    onClearStatus();
  }

  return (
    <div data-tracker-provider="jira">
      <TrackerSourceHeader
        icon={<JiraMark />}
        title="Jira"
        configured={configured}
        statusLabel={configured ? t("tracker.configured") : t("tracker.unconfigured")}
        badgeExtra={
          configured && savedJira ? (
            <MonoChip>{savedJira.mode === "cloud" ? "Jira Cloud" : "Jira Server / DC"}</MonoChip>
          ) : undefined
        }
        summary={
          configured && savedJira ? (
            <>
              <span>{savedJira.site}</span>
              <span className="text-[var(--color-text-muted)]" aria-hidden="true">
                ·
              </span>
              <span className="inline-flex items-center gap-1">
                <span>{t("tracker.project")}</span>
                <MonoChip>{savedJira.project}</MonoChip>
              </span>
              <span className="text-[var(--color-text-muted)]" aria-hidden="true">
                ·
              </span>
              <span>{t("tracker.tokenStoredBadge")}</span>
            </>
          ) : (
            <span>{t("tracker.jiraSummaryEmpty")}</span>
          )
        }
        expanded={expanded}
        actionLabel={
          expanded ? t("tracker.collapse") : configured ? t("tracker.edit") : t("tracker.configure")
        }
        busy={busy}
        onToggle={onToggle}
      />

      {expanded && (
        <form
          className="border-t border-dashed border-[var(--glass-border-subtle)] bg-[var(--color-bg-secondary)] px-4 py-4 @min-[600px]/settings:px-5 @min-[600px]/settings:pl-[68px]"
          onSubmit={(e) => {
            e.preventDefault();
            onSaveJira(draft);
          }}
        >
          <fieldset disabled={busy} className="space-y-4">
            <div className="grid grid-cols-1 gap-3.5 @min-[600px]/settings:grid-cols-2">
              <div className="@min-[600px]/settings:col-span-2">
                <span id={deploymentLabelId} className={labelClass()}>
                  {t("tracker.deployment")}
                </span>
                <SegmentedChoice<"cloud" | "server">
                  kind="value"
                  labelledBy={deploymentLabelId}
                  fill={false}
                  value={draft.mode}
                  disabled={busy}
                  onChange={(mode) => updateDraft({ mode, token: "" })}
                  options={[
                    { value: "cloud", label: "Jira Cloud" },
                    { value: "server", label: "Jira Server / Data Center" },
                  ]}
                />
              </div>

              <div>
                <label htmlFor="tracker-jira-site" className={labelClass()}>
                  {t("tracker.site")}
                </label>
                <input
                  id="tracker-jira-site"
                  type="url"
                  required
                  className={inputClass()}
                  value={draft.site}
                  placeholder={
                    draft.mode === "cloud"
                      ? "https://example.atlassian.net"
                      : "https://jira.company.com"
                  }
                  onChange={(e) => updateDraft({ site: e.target.value })}
                />
              </div>

              <div>
                <label htmlFor="tracker-jira-project" className={labelClass()}>
                  {t("tracker.project")}
                </label>
                <input
                  id="tracker-jira-project"
                  required
                  className={inputClass()}
                  value={draft.project}
                  placeholder="ENG"
                  onChange={(e) => updateDraft({ project: e.target.value })}
                />
              </div>

              {draft.mode === "cloud" && (
                <div>
                  <label htmlFor="tracker-jira-email" className={labelClass()}>
                    {t("tracker.email")}
                  </label>
                  <input
                    id="tracker-jira-email"
                    required
                    type="email"
                    className={inputClass()}
                    value={draft.email}
                    placeholder="you@company.com"
                    onChange={(e) => updateDraft({ email: e.target.value })}
                  />
                </div>
              )}

              <div className={draft.mode === "cloud" ? "" : "@min-[600px]/settings:col-span-2"}>
                <label htmlFor="tracker-jira-token" className={labelClass()}>
                  {draft.mode === "cloud" ? t("tracker.apiToken") : t("tracker.pat")}
                </label>
                <div className="relative flex items-center">
                  <input
                    id="tracker-jira-token"
                    type={showToken ? "text" : "password"}
                    required={!sameIdentity}
                    autoComplete="new-password"
                    className={`${inputClass()} pr-14`}
                    placeholder={sameIdentity ? t("tracker.tokenKeepPlaceholder") : ""}
                    value={draft.token}
                    onChange={(e) => updateDraft({ token: e.target.value })}
                  />
                  <button
                    type="button"
                    className="absolute right-2 rounded-md px-2 py-1 text-xs text-[var(--color-text-muted)] hover:bg-[var(--color-bg-tertiary)] hover:text-[var(--color-text-primary)]"
                    onClick={() => setShowToken((v) => !v)}
                  >
                    {showToken ? t("tracker.hideToken") : t("tracker.showToken")}
                  </button>
                </div>
              </div>

              {configured && (
                <div className="@min-[600px]/settings:col-span-2">
                  <p
                    className={
                      sameIdentity
                        ? "rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs leading-5 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300"
                        : "rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300"
                    }
                  >
                    {sameIdentity ? t("tracker.tokenSaved") : t("tracker.tokenReenter")}
                  </p>
                </div>
              )}
            </div>

            <div className="flex flex-col-reverse gap-2 border-t border-[var(--glass-border-subtle)] pt-3.5 @min-[600px]/settings:flex-row @min-[600px]/settings:items-center @min-[600px]/settings:justify-between">
              <div className="flex flex-col gap-2 @min-[600px]/settings:flex-row @min-[600px]/settings:items-center">
                <button type="submit" disabled={busy} className={primaryButtonClass()}>
                  {busy ? t("tracker.saving") : t("tracker.saveJira")}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  className={secondaryButtonClass()}
                  onClick={onToggle}
                >
                  {t("tracker.cancel")}
                </button>
              </div>
              {configured && (
                <button
                  type="button"
                  disabled={busy}
                  className={dangerButtonClass("sm")}
                  onClick={() => onSaveJira(null)}
                >
                  {t("tracker.clear")}
                </button>
              )}
            </div>
          </fieldset>
        </form>
      )}
    </div>
  );
}
