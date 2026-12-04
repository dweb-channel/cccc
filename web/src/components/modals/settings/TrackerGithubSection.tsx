import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { MonoChip, TrackerSourceHeader } from "./trackerParts";
import {
  dangerButtonClass,
  inputClass,
  labelClass,
  primaryButtonClass,
  secondaryButtonClass,
} from "./types";

function GitHubMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
    </svg>
  );
}

/** GitHub 议题来源的概览展示与按需编辑区，仅提交 github_repo 字段。 */
export function TrackerGithubSection({
  savedRepo,
  expanded,
  busy,
  onToggle,
  onClearStatus,
  onSaveRepo,
}: {
  savedRepo: string | null;
  expanded: boolean;
  busy: boolean;
  onToggle: () => void;
  onClearStatus: () => void;
  onSaveRepo: (repo: string | null) => void;
}) {
  const { t } = useTranslation("settings");
  const [draft, setDraft] = useState(savedRepo ?? "");
  const configured = !!savedRepo;

  // 每次展开或远端已保存值刷新时同步草稿
  useEffect(() => {
    setDraft(savedRepo ?? "");
  }, [savedRepo, expanded]);

  return (
    <div data-tracker-provider="github">
      <TrackerSourceHeader
        icon={<GitHubMark />}
        title="GitHub"
        configured={configured}
        statusLabel={configured ? t("tracker.configured") : t("tracker.unconfigured")}
        summary={
          configured ? (
            <>
              <MonoChip>{savedRepo!}</MonoChip>
              <span className="text-[var(--color-text-muted)]" aria-hidden="true">
                ·
              </span>
              <span>{t("tracker.githubSummaryUsingGh")}</span>
            </>
          ) : (
            <span>{t("tracker.githubSummaryEmpty")}</span>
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
            const trimmed = draft.trim();
            onSaveRepo(trimmed ? trimmed : null);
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
                value={draft}
                placeholder="owner/repository"
                onChange={(e) => {
                  setDraft(e.target.value);
                  onClearStatus();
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
                  onClick={() => onSaveRepo(null)}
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
