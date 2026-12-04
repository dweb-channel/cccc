import type { TrackerProvider } from "../../types";
import { apiJson } from "./base";
export type IssueRow = {
  key: string;
  title: string;
  url: string;
  status: string;
  priority: string;
  task_id: string | null;
};
export type IssuePage = { instance: string; issues: IssueRow[]; next_cursor: string | null };
export type JiraConnection = {
  mode: "cloud" | "server";
  site: string;
  project: string;
  email: string;
  configured: true;
};
export type TrackerSettings = { github_repo: string | null; jira: JiraConnection | null };
export type TrackerSettingsInput = {
  github_repo?: string | null;
  jira?: (Omit<JiraConnection, "configured"> & { token: string }) | null;
};

const base = (group: string) => `/api/v1/groups/${encodeURIComponent(group)}/trackers`;
export function listIssues(
  group: string,
  provider: TrackerProvider,
  query: string,
  cursor: string | null,
  signal: AbortSignal,
) {
  const params = new URLSearchParams({ provider, query });
  if (cursor) params.set("cursor", cursor);
  return apiJson<IssuePage>(`${base(group)}/list?${params}`, { signal });
}
export function importIssue(
  group: string,
  provider: TrackerProvider,
  instance: string,
  key: string,
) {
  return apiJson<{ task_id: string; reused: boolean }>(`${base(group)}/import`, {
    method: "POST",
    body: JSON.stringify({ provider, instance, key }),
  });
}
export function refreshIssue(group: string, task_id: string, if_task_rev: number) {
  return apiJson<{ task_id: string }>(`${base(group)}/refresh`, {
    method: "POST",
    body: JSON.stringify({ task_id, if_task_rev }),
  });
}
export const getTrackerSettings = (group: string) =>
  apiJson<TrackerSettings>(`${base(group)}/settings`);
export const saveTrackerSettings = (group: string, patch: TrackerSettingsInput) =>
  apiJson<TrackerSettings>(`${base(group)}/settings`, {
    method: "PUT",
    body: JSON.stringify(patch),
  });
