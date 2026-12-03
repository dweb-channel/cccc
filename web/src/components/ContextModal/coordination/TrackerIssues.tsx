import { useEffect, useRef, useState } from "react";
import type { Task, TrackerProvider } from "../../../types";
import { classNames } from "../../../utils/classNames";
import { SegmentedChoice } from "../../ui/segmented-choice";
import {
  importIssue,
  listIssues,
  refreshIssue,
  type IssuePage,
} from "../../../services/api/trackers";
import { priorityLabel, taskStatusLabel, type ContextTranslator } from "../model";
import type { ContextModalUi } from "../ui";

const PROVIDER_OPTIONS: Array<{ value: TrackerProvider; label: string }> = [
  { value: "github", label: "GitHub" },
  { value: "jira", label: "Jira" },
];

type Controls = {
  groupId: string;
  tr: ContextTranslator;
  ui: ContextModalUi;
  onChanged: () => void;
};
type Failure = { code: string; message: string };
function errorText(error: Failure, tr: ContextTranslator) {
  switch (error.code) {
    case "tracker_not_configured":
      return tr(
        "context.trackerUnconfigured",
        "Choose a source in Group settings → Issue sources.",
      );
    case "tracker_source_changed":
      return tr(
        "context.trackerSourceChanged",
        "The source connection changed. Check Group settings and search again.",
      );
    case "task_conflict":
      return tr(
        "context.trackerTaskConflict",
        "This task changed. Reload the task before refreshing.",
      );
    case "tracker_read_failed":
      return tr(
        "context.trackerReadFailed",
        "Could not read issues. Check the source connection and access.",
      );
    default:
      if (error.code === "not_found" || /api route not found/i.test(error.message)) {
        return tr(
          "context.trackerRouteUnavailable",
          "Issue import is unavailable on the current server. Restart or update CCCC to enable it.",
        );
      }
      return error.message;
  }
}

export function TrackerImportPanel({
  groupId,
  tr,
  ui,
  onChanged,
  onClose,
}: Controls & { onClose: () => void }) {
  const [search, setSearch] = useState({
    provider: "github" as TrackerProvider,
    query: "",
    cursor: null as string | null,
  });
  const [input, setInput] = useState("");
  const [page, setPage] = useState<IssuePage | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  const [pending, setPending] = useState("");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setPage(null);
    setError(null);
    void listIssues(groupId, search.provider, search.query, search.cursor, controller.signal).then(
      (resp) => {
        if (controller.signal.aborted) return;
        if (resp.ok) setPage(resp.result);
        else setError(resp.error);
      },
    );
    return () => controller.abort();
  }, [groupId, search]);
  async function submit(key: string) {
    if (!page || pending) return;
    setPending(key);
    setError(null);
    const result = await importIssue(groupId, search.provider, page.instance, key);
    if (!mounted.current) return;
    setPending("");
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setPage(
      (current) =>
        current && {
          ...current,
          issues: current.issues.map((row) =>
            row.key === key ? { ...row, task_id: result.result.task_id } : row,
          ),
        },
    );
    onChanged();
  }
  const isUnconfigured = error?.code === "tracker_not_configured";
  return (
    <section
      aria-label={tr("context.trackerImportIssues", "Import issues")}
      className={classNames(ui.surfaceClass, "space-y-3 p-3.5 sm:p-4")}
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">
            {tr("context.trackerImportHeading", "Import from GitHub or Jira")}
          </h3>
          <SegmentedChoice
            value={search.provider}
            options={PROVIDER_OPTIONS}
            ariaLabel={tr("context.trackerProvider", "Source")}
            fill={false}
            disabled={!!pending}
            onChange={(provider) => {
              setSearch({ provider, query: "", cursor: null });
              setInput("");
            }}
          />
        </div>
        <button type="button" className={ui.buttonSecondaryClass} onClick={onClose}>
          {tr("context.trackerClose", "Close")}
        </button>
      </div>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setSearch({ ...search, query: input.trim(), cursor: null });
        }}
      >
        <input
          className={classNames(ui.inputClass, "min-w-0 flex-1 sm:max-w-md")}
          value={input}
          maxLength={160}
          aria-label={tr("context.trackerFilter", "Filter by title")}
          placeholder={tr("context.trackerFilter", "Filter by title")}
          onChange={(e) => setInput(e.target.value)}
        />
        <button type="submit" disabled={!!pending} className={ui.buttonSecondaryClass}>
          {tr("context.trackerSearch", "Search")}
        </button>
      </form>
      {error && (
        <p
          role="alert"
          className={classNames(
            "rounded-lg border px-3 py-2 text-sm",
            isUnconfigured
              ? "border-[var(--glass-border-subtle)] bg-[var(--glass-tab-bg)] text-[var(--color-text-secondary)]"
              : "border-rose-500/25 bg-rose-500/5 text-[var(--color-text-primary)]",
          )}
        >
          {errorText(error, tr)}
        </p>
      )}
      {!page && !error && (
        <p role="status" className={classNames("text-sm", ui.mutedTextClass)}>
          {tr("context.trackerLoading", "Loading issues…")}
        </p>
      )}
      {page && (
        <>
          <div className={classNames("text-xs font-mono break-all", ui.mutedTextClass)}>
            {page.instance}
          </div>
          {page.issues.length === 0 ? (
            <p role="status" className={classNames("text-sm", ui.mutedTextClass)}>
              {tr("context.trackerNoMatches", "No matching issues.")}
            </p>
          ) : (
            <ul className="max-h-72 overflow-y-auto divide-y divide-[var(--glass-border-subtle)]">
              {page.issues.map((row) => (
                <li
                  key={row.key}
                  className="flex items-center justify-between gap-3 rounded-lg px-2 py-2.5 -mx-2 transition-colors hover:bg-[var(--glass-tab-bg)]"
                >
                  <div className="min-w-0">
                    <div className="break-words text-sm font-medium">{row.title}</div>
                    <div className={`text-xs ${ui.mutedTextClass}`}>
                      {search.provider === "github" ? "#" : ""}
                      {row.key} · {taskStatusLabel(row.status, tr)}
                      {row.priority && ` · ${priorityLabel(row.priority, tr)}`}
                    </div>
                  </div>
                  {row.task_id ? (
                    <span role="status" className={`shrink-0 text-sm ${ui.mutedTextClass}`}>
                      {row.task_id}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className={ui.buttonSecondaryClass}
                      disabled={!!pending}
                      onClick={() => void submit(row.key)}
                    >
                      {pending === row.key
                        ? tr("context.trackerImporting", "Importing…")
                        : tr("context.trackerImport", "Import")}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {page.next_cursor && (
            <button
              type="button"
              className={ui.buttonSecondaryClass}
              disabled={!!pending}
              onClick={() => setSearch({ ...search, cursor: page.next_cursor })}
            >
              {tr("context.trackerNext", "Next page")}
            </button>
          )}
        </>
      )}
    </section>
  );
}
export function TrackerRefreshButton({
  groupId,
  tr,
  ui,
  onChanged,
  task,
  disabled,
}: Controls & { task: Task; disabled: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const source = task.source;
  if (source?.kind !== "tracker") return null;
  async function refresh() {
    if (task.rev == null || busy) return;
    setBusy(true);
    setError(null);
    const result = await refreshIssue(groupId, task.id, task.rev);
    if (!mounted.current) return;
    setBusy(false);
    if (result.ok) onChanged();
    else setError(result.error);
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <a href={source.url} target="_blank" rel="noreferrer" className="underline">
        {source.provider === "github" ? "GitHub #" : "Jira "}
        {source.key}
      </a>
      <button
        type="button"
        className={ui.buttonSecondaryClass}
        disabled={disabled || busy || task.rev == null}
        onClick={() => void refresh()}
        title={tr(
          "context.trackerRefreshHint",
          "Update title, notes, priority and status from this issue.",
        )}
      >
        {busy
          ? tr("context.trackerRefreshing", "Refreshing…")
          : tr("context.trackerRefresh", "Refresh from source")}
      </button>
      {error && <span role="alert">{errorText(error, tr)}</span>}
    </div>
  );
}
