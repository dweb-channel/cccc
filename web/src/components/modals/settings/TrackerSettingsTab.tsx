import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  getTrackerSettings,
  saveTrackerSettings,
  type TrackerSettings,
  type TrackerSettingsInput,
} from "../../../services/api/trackers";
import { SegmentedChoice } from "../../ui/segmented-choice";
import { SettingsCard, SettingsPage } from "./SettingsKit";
import {
  dangerButtonClass,
  inputClass,
  labelClass,
  primaryButtonClass,
  secondaryButtonClass,
} from "./types";

type ProviderKind = "github" | "jira";
type JiraDraft = NonNullable<TrackerSettingsInput["jira"]>;

const emptyJira: JiraDraft = { site: "", mode: "cloud", email: "", project: "", token: "" };

function toJiraInput(jira: TrackerSettings["jira"]): JiraDraft | null {
  return jira
    ? { site: jira.site, mode: jira.mode, email: jira.email, project: jira.project, token: "" }
    : null;
}

function isSameJiraIdentity(draft: JiraDraft | null, saved: TrackerSettings["jira"]): boolean {
  if (!draft || !saved) return false;
  return (
    draft.site.trim().replace(/\/+$/, "") === saved.site &&
    draft.mode === saved.mode &&
    (draft.mode === "server" || draft.email.trim() === saved.email)
  );
}

function StatusBadge({ configured, label }: { configured: boolean; label: string }) {
  return (
    <span
      className={
        configured
          ? "inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300"
          : "inline-flex items-center gap-1.5 rounded-full border border-[var(--glass-border-subtle)] bg-[var(--color-bg-tertiary)] px-2 py-0.5 text-xs font-medium text-[var(--color-text-secondary)]"
      }
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
      {label}
    </span>
  );
}

function MonoChip({ children }: { children: string }) {
  return (
    <span className="rounded-md border border-[var(--glass-border-subtle)] bg-[var(--color-bg-tertiary)] px-1.5 py-0.5 font-mono text-xs text-[var(--color-text-primary)]">
      {children}
    </span>
  );
}

function GitHubMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
    </svg>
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

export function TrackerSettingsTab({ groupId }: { groupId: string }) {
  const { t } = useTranslation("settings");
  const deploymentLabelId = useId();
  const [saved, setSaved] = useState<TrackerSettings | null>(null);
  const [expanded, setExpanded] = useState<ProviderKind | null>(null);
  const [githubDraft, setGithubDraft] = useState("");
  const [jiraDraft, setJiraDraft] = useState<JiraDraft | null>(null);
  const [showToken, setShowToken] = useState(false);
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
        setGithubDraft(result.result.github_repo ?? "");
        setJiraDraft(toJiraInput(result.result.jira));
      } else {
        setError(result.error.message);
      }
    });
    return () => {
      current = false;
      active.current = false;
    };
  }, [groupId]);

  function openEditor(provider: ProviderKind) {
    setError("");
    setSuccess(false);
    setShowToken(false);
    if (expanded === provider) {
      setExpanded(null);
      return;
    }
    if (provider === "github") {
      setGithubDraft(saved?.github_repo ?? "");
    } else {
      setJiraDraft(toJiraInput(saved?.jira ?? null) ?? { ...emptyJira });
    }
    setExpanded(provider);
  }

  // 提交单侧来源修改时保留另一侧已保存配置，避免覆盖
  async function persistSettings(patch: TrackerSettingsInput) {
    if (busy) return;
    setBusy(true);
    setError("");
    setSuccess(false);
    const result = await saveTrackerSettings(groupId, patch);
    if (!active.current) return;
    setBusy(false);
    if (!result.ok) {
      setError(result.error.code === "invalid_args" ? t("tracker.invalid") : result.error.message);
      return;
    }
    setSaved(result.result);
    setGithubDraft(result.result.github_repo ?? "");
    setJiraDraft(toJiraInput(result.result.jira));
    setShowToken(false);
    setExpanded(null);
    setSuccess(true);
  }

  function submitGithub() {
    void persistSettings({ github_repo: githubDraft, jira: toJiraInput(saved?.jira ?? null) });
  }

  function clearGithub() {
    void persistSettings({ github_repo: "", jira: toJiraInput(saved?.jira ?? null) });
  }

  function submitJira() {
    if (!jiraDraft) return;
    void persistSettings({ github_repo: saved?.github_repo ?? "", jira: jiraDraft });
  }

  function clearJira() {
    void persistSettings({ github_repo: saved?.github_repo ?? "", jira: null });
  }

  const ghConfigured = !!saved?.github_repo;
  const jiraConfigured = !!saved?.jira;
  const sameIdentity = isSameJiraIdentity(jiraDraft, saved?.jira ?? null);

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
            <div className="overflow-hidden rounded-[14px] border border-[var(--glass-border-subtle)] bg-[var(--color-bg-primary)] divide-y divide-[var(--glass-border-subtle)]">
              {/* GitHub 概览与按需编辑 */}
              <div data-tracker-provider="github">
                <div
                  className={
                    expanded === "github"
                      ? "flex flex-col gap-3 bg-[var(--color-bg-secondary)] px-4 py-4 @min-[600px]/settings:flex-row @min-[600px]/settings:items-start @min-[600px]/settings:justify-between @min-[600px]/settings:px-5"
                      : "flex flex-col gap-3 px-4 py-4 @min-[600px]/settings:flex-row @min-[600px]/settings:items-start @min-[600px]/settings:justify-between @min-[600px]/settings:px-5"
                  }
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-[var(--glass-border-subtle)] bg-[var(--color-bg-secondary)] text-[var(--color-text-primary)]">
                      <GitHubMark />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-[var(--color-text-primary)]">
                          GitHub
                        </span>
                        <StatusBadge
                          configured={ghConfigured}
                          label={ghConfigured ? t("tracker.configured") : t("tracker.unconfigured")}
                        />
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] leading-5 text-[var(--color-text-secondary)] [overflow-wrap:anywhere]">
                        {ghConfigured ? (
                          <>
                            <MonoChip>{saved.github_repo!}</MonoChip>
                            <span className="text-[var(--color-text-muted)]" aria-hidden="true">
                              ·
                            </span>
                            <span>{t("tracker.githubSummaryUsingGh")}</span>
                          </>
                        ) : (
                          <span>{t("tracker.githubSummaryEmpty")}</span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 pl-12 @min-[600px]/settings:pl-0">
                    <button
                      type="button"
                      disabled={busy}
                      className={
                        expanded === "github" || ghConfigured
                          ? `${secondaryButtonClass("sm")} w-full @min-[600px]/settings:w-auto`
                          : `${primaryButtonClass()} h-9 px-3 text-[13px] w-full @min-[600px]/settings:w-auto`
                      }
                      aria-expanded={expanded === "github"}
                      onClick={() => openEditor("github")}
                    >
                      {expanded === "github"
                        ? t("tracker.collapse")
                        : ghConfigured
                          ? t("tracker.edit")
                          : t("tracker.configure")}
                    </button>
                  </div>
                </div>

                {expanded === "github" && (
                  <form
                    className="border-t border-dashed border-[var(--glass-border-subtle)] bg-[var(--color-bg-secondary)] px-4 py-4 @min-[600px]/settings:px-5 @min-[600px]/settings:pl-[68px]"
                    onSubmit={(e) => {
                      e.preventDefault();
                      submitGithub();
                    }}
                  >
                    <fieldset disabled={busy} className="space-y-4">
                      <div>
                        <label htmlFor="tracker-github-repo" className={labelClass()}>
                          {t("tracker.repo")}
                        </label>
                        <input
                          id="tracker-github-repo"
                          className={inputClass()}
                          value={githubDraft}
                          placeholder="owner/repository"
                          onChange={(e) => {
                            setGithubDraft(e.target.value);
                            setSuccess(false);
                            setError("");
                          }}
                        />
                        <p className="mt-1.5 text-xs leading-5 text-[var(--color-text-muted)]">
                          {t("tracker.githubHelp")}
                        </p>
                      </div>

                      <div className="flex flex-col-reverse gap-2 border-t border-[var(--glass-border-subtle)] pt-3.5 @min-[600px]/settings:flex-row @min-[600px]/settings:items-center @min-[600px]/settings:justify-between">
                        <div className="flex flex-col gap-2 @min-[600px]/settings:flex-row @min-[600px]/settings:items-center">
                          <button type="submit" disabled={busy} className={primaryButtonClass()}>
                            {busy ? t("tracker.saving") : t("tracker.saveGithub")}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            className={secondaryButtonClass()}
                            onClick={() => openEditor("github")}
                          >
                            {t("tracker.cancel")}
                          </button>
                        </div>
                        {ghConfigured && (
                          <button
                            type="button"
                            disabled={busy}
                            className={dangerButtonClass("sm")}
                            onClick={clearGithub}
                          >
                            {t("tracker.clear")}
                          </button>
                        )}
                      </div>
                    </fieldset>
                  </form>
                )}
              </div>

              {/* Jira 概览与按需编辑 */}
              <div data-tracker-provider="jira">
                <div
                  className={
                    expanded === "jira"
                      ? "flex flex-col gap-3 bg-[var(--color-bg-secondary)] px-4 py-4 @min-[600px]/settings:flex-row @min-[600px]/settings:items-start @min-[600px]/settings:justify-between @min-[600px]/settings:px-5"
                      : "flex flex-col gap-3 px-4 py-4 @min-[600px]/settings:flex-row @min-[600px]/settings:items-start @min-[600px]/settings:justify-between @min-[600px]/settings:px-5"
                  }
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-[var(--glass-border-subtle)] bg-[var(--color-bg-secondary)] text-[var(--color-text-primary)]">
                      <JiraMark />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-[var(--color-text-primary)]">
                          Jira
                        </span>
                        <StatusBadge
                          configured={jiraConfigured}
                          label={
                            jiraConfigured ? t("tracker.configured") : t("tracker.unconfigured")
                          }
                        />
                        {jiraConfigured && saved.jira && (
                          <MonoChip>
                            {saved.jira.mode === "cloud" ? "Jira Cloud" : "Jira Server / DC"}
                          </MonoChip>
                        )}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] leading-5 text-[var(--color-text-secondary)] [overflow-wrap:anywhere]">
                        {jiraConfigured && saved.jira ? (
                          <>
                            <span>{saved.jira.site}</span>
                            <span className="text-[var(--color-text-muted)]" aria-hidden="true">
                              ·
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <span>{t("tracker.project")}</span>
                              <MonoChip>{saved.jira.project}</MonoChip>
                            </span>
                            <span className="text-[var(--color-text-muted)]" aria-hidden="true">
                              ·
                            </span>
                            <span>{t("tracker.tokenStoredBadge")}</span>
                          </>
                        ) : (
                          <span>{t("tracker.jiraSummaryEmpty")}</span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 pl-12 @min-[600px]/settings:pl-0">
                    <button
                      type="button"
                      disabled={busy}
                      className={
                        expanded === "jira" || jiraConfigured
                          ? `${secondaryButtonClass("sm")} w-full @min-[600px]/settings:w-auto`
                          : `${primaryButtonClass()} h-9 px-3 text-[13px] w-full @min-[600px]/settings:w-auto`
                      }
                      aria-expanded={expanded === "jira"}
                      onClick={() => openEditor("jira")}
                    >
                      {expanded === "jira"
                        ? t("tracker.collapse")
                        : jiraConfigured
                          ? t("tracker.edit")
                          : t("tracker.configure")}
                    </button>
                  </div>
                </div>

                {expanded === "jira" && jiraDraft && (
                  <form
                    className="border-t border-dashed border-[var(--glass-border-subtle)] bg-[var(--color-bg-secondary)] px-4 py-4 @min-[600px]/settings:px-5 @min-[600px]/settings:pl-[68px]"
                    onSubmit={(e) => {
                      e.preventDefault();
                      submitJira();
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
                            value={jiraDraft.mode}
                            disabled={busy}
                            onChange={(mode) => {
                              setJiraDraft({ ...jiraDraft, mode, token: "" });
                              setSuccess(false);
                              setError("");
                            }}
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
                            value={jiraDraft.site}
                            placeholder={
                              jiraDraft.mode === "cloud"
                                ? "https://example.atlassian.net"
                                : "https://jira.company.com"
                            }
                            onChange={(e) => {
                              setJiraDraft({ ...jiraDraft, site: e.target.value });
                              setSuccess(false);
                              setError("");
                            }}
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
                            value={jiraDraft.project}
                            placeholder="ENG"
                            onChange={(e) => {
                              setJiraDraft({ ...jiraDraft, project: e.target.value });
                              setSuccess(false);
                              setError("");
                            }}
                          />
                        </div>

                        {jiraDraft.mode === "cloud" && (
                          <div>
                            <label htmlFor="tracker-jira-email" className={labelClass()}>
                              {t("tracker.email")}
                            </label>
                            <input
                              id="tracker-jira-email"
                              required
                              type="email"
                              className={inputClass()}
                              value={jiraDraft.email}
                              placeholder="you@company.com"
                              onChange={(e) => {
                                setJiraDraft({ ...jiraDraft, email: e.target.value });
                                setSuccess(false);
                                setError("");
                              }}
                            />
                          </div>
                        )}

                        <div
                          className={
                            jiraDraft.mode === "cloud" ? "" : "@min-[600px]/settings:col-span-2"
                          }
                        >
                          <label htmlFor="tracker-jira-token" className={labelClass()}>
                            {jiraDraft.mode === "cloud" ? t("tracker.apiToken") : t("tracker.pat")}
                          </label>
                          <div className="relative flex items-center">
                            <input
                              id="tracker-jira-token"
                              type={showToken ? "text" : "password"}
                              required={!sameIdentity}
                              autoComplete="new-password"
                              className={`${inputClass()} pr-14`}
                              placeholder={sameIdentity ? t("tracker.tokenKeepPlaceholder") : ""}
                              value={jiraDraft.token}
                              onChange={(e) => {
                                setJiraDraft({ ...jiraDraft, token: e.target.value });
                                setSuccess(false);
                                setError("");
                              }}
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

                        {jiraConfigured && (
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
                            onClick={() => openEditor("jira")}
                          >
                            {t("tracker.cancel")}
                          </button>
                        </div>
                        {jiraConfigured && (
                          <button
                            type="button"
                            disabled={busy}
                            className={dangerButtonClass("sm")}
                            onClick={clearJira}
                          >
                            {t("tracker.clear")}
                          </button>
                        )}
                      </div>
                    </fieldset>
                  </form>
                )}
              </div>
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
