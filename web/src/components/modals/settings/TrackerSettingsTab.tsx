import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  getTrackerSettings,
  saveTrackerSettings,
  type TrackerSettings,
  type TrackerSettingsInput,
} from "../../../services/api/trackers";
import { inputClass, labelClass, primaryButtonClass } from "./types";

const emptyJira = { site: "", mode: "cloud" as const, email: "", project: "", token: "" };
function form(settings: TrackerSettings): TrackerSettingsInput {
  const jira = settings.jira;
  return {
    github_repo: settings.github_repo ?? "",
    jira: jira
      ? { site: jira.site, mode: jira.mode, email: jira.email, project: jira.project, token: "" }
      : null,
  };
}
export function TrackerSettingsTab({ groupId }: { groupId: string }) {
  const { t } = useTranslation("settings");
  const [draft, setDraft] = useState<TrackerSettingsInput | null>(null);
  const [saved, setSaved] = useState<TrackerSettings | null>(null);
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
        setDraft(form(result.result));
      } else setError(result.error.message);
    });
    return () => {
      current = false;
      active.current = false;
    };
  }, [groupId]);
  function change(patch: Partial<TrackerSettingsInput>) {
    setDraft((d) => (d ? { ...d, ...patch } : null));
    setSuccess(false);
    setError("");
  }
  async function submit() {
    if (!draft || busy) return;
    setBusy(true);
    setError("");
    setSuccess(false);
    const result = await saveTrackerSettings(groupId, draft);
    if (!active.current) return;
    setBusy(false);
    if (!result.ok) {
      setError(result.error.code === "invalid_args" ? t("tracker.invalid") : result.error.message);
      return;
    }
    setSaved(result.result);
    setDraft(form(result.result));
    setSuccess(true);
  }
  const jira = draft?.jira;
  const sameIdentity =
    !!jira &&
    !!saved?.jira &&
    jira.site.trim().replace(/\/+$/, "") === saved.jira.site &&
    jira.mode === saved.jira.mode &&
    (jira.mode === "server" || jira.email.trim() === saved.jira.email);
  return (
    <section className="max-w-2xl space-y-4">
      <h3 className="text-lg font-semibold">{t("tabs.trackers")}</h3>
      <p className="text-sm text-[var(--color-text-secondary)]">{t("tracker.scope")}</p>
      {error && <p role="alert">{error}</p>}
      {!draft && !error && <p role="status">{t("tracker.loading")}</p>}
      {draft && (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <fieldset disabled={busy} className="space-y-4">
            <label className={labelClass()}>
              {t("tracker.repo")}
              <input
                className={inputClass()}
                value={draft.github_repo}
                placeholder="owner/repository"
                onChange={(e) => change({ github_repo: e.target.value })}
              />
            </label>
            <label className="flex min-h-11 items-center gap-2 font-medium">
              <input
                type="checkbox"
                checked={!!jira}
                onChange={(e) => change({ jira: e.target.checked ? { ...emptyJira } : null })}
              />
              {t("tracker.connectJira")}
            </label>
            {jira && (
              <div className="space-y-3">
                <label className={labelClass()}>
                  {t("tracker.deployment")}
                  <select
                    className={inputClass()}
                    value={jira.mode}
                    onChange={(e) =>
                      change({
                        jira: { ...jira, mode: e.target.value as "cloud" | "server", token: "" },
                      })
                    }
                  >
                    <option value="cloud">Jira Cloud</option>
                    <option value="server">Jira Server / Data Center</option>
                  </select>
                </label>
                <label className={labelClass()}>
                  {t("tracker.site")}
                  <input
                    type="url"
                    required
                    className={inputClass()}
                    value={jira.site}
                    placeholder="https://example.atlassian.net"
                    onChange={(e) => change({ jira: { ...jira, site: e.target.value } })}
                  />
                </label>
                <label className={labelClass()}>
                  {t("tracker.project")}
                  <input
                    required
                    className={inputClass()}
                    value={jira.project}
                    placeholder="ENG"
                    onChange={(e) => change({ jira: { ...jira, project: e.target.value } })}
                  />
                </label>
                {jira.mode === "cloud" && (
                  <label className={labelClass()}>
                    {t("tracker.email")}
                    <input
                      required
                      type="email"
                      className={inputClass()}
                      value={jira.email}
                      onChange={(e) => change({ jira: { ...jira, email: e.target.value } })}
                    />
                  </label>
                )}
                <label className={labelClass()}>
                  {jira.mode === "cloud" ? t("tracker.apiToken") : t("tracker.pat")}
                  <input
                    type="password"
                    required={!sameIdentity}
                    autoComplete="new-password"
                    className={inputClass()}
                    value={jira.token}
                    onChange={(e) => change({ jira: { ...jira, token: e.target.value } })}
                  />
                </label>
                {sameIdentity && (
                  <p className="text-sm text-[var(--color-text-secondary)]">
                    {t("tracker.tokenSaved")}
                  </p>
                )}
              </div>
            )}
          </fieldset>
          <div className="flex items-center gap-3">
            <button className={primaryButtonClass()} type="submit" disabled={busy}>
              {busy ? t("tracker.saving") : t("tracker.save")}
            </button>
            {success && <span role="status">{t("tracker.saved")}</span>}
          </div>
        </form>
      )}
    </section>
  );
}
