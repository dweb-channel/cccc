// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vite-plus/test";
import { setAuthToken } from "./base";
import { fetchActors } from "./actors";
import { fetchGroups } from "./groups";
import {
  createLocalConversation,
  joinLocalSessions,
  resumeLocalSessionAccess,
} from "./localSessions";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  setAuthToken("");
});

it("creates conversations with the source IDs in selection order", async () => {
  const group = { group_id: "g_native", state: "active" };
  const reply = { ok: true, result: { group_id: group.group_id, group, reused: false } };
  const fetch = vi.fn().mockImplementation(async () => new Response(JSON.stringify(reply)));
  vi.stubGlobal("fetch", fetch);
  for (const sourceIds of [["codex:fixture"], ["claude:first", "codex:second"]]) {
    fetch.mockClear();
    const row = sourceIds.join(", ");
    const response = await createLocalConversation(sourceIds);
    expect(fetch, row).toHaveBeenCalledExactlyOnceWith(
      "/api/v1/local_sessions/conversations",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ source_ids: sourceIds, direct: false }),
      }),
    );
    expect(response.ok, row).toBe(true);
    if (!response.ok) throw new Error(response.error.message);
    expect(response.result.group_id, row).toBe(group.group_id);
    expect(response.result.group, row).toEqual(group);
    expect(response.result.reused, row).toBe(false);
  }
});

it("returns an interrupted join as an error without retrying the mutation", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn().mockRejectedValue(new Error("Synthetic interrupted join"));
  vi.stubGlobal("fetch", fetch);
  expect(await joinLocalSessions("g_existing", ["codex:fixture"])).toEqual({
    ok: false,
    error: { code: "NETWORK_ERROR", message: "Synthetic interrupted join" },
  });
  await vi.advanceTimersByTimeAsync(9000);
  expect(fetch).toHaveBeenCalledOnce();
});

it("resumes only the selected source through the existing Actor update route and invalidates read caches", async () => {
  vi.useFakeTimers();
  const groupId = "g/native";
  const actorId = "actor/日本";
  const fetch = vi.fn().mockImplementation(async (path: string, options: RequestInit) => {
    const actors = [
      { id: actorId, enabled: options.method === "POST" || fetch.mock.calls.length > 3 },
    ];
    return new Response(
      JSON.stringify({
        ok: true,
        result:
          path === "/api/v1/groups"
            ? { groups: [] }
            : options.method === "POST"
              ? { actor: actors[0] }
              : { actors },
      }),
    );
  });
  vi.stubGlobal("fetch", fetch);
  await fetchActors(groupId, false);
  await fetchGroups();
  expect((await resumeLocalSessionAccess(groupId, actorId, "codex:chosen")).ok).toBe(true);
  expect(fetch.mock.calls[2]).toEqual([
    "/api/v1/groups/g%2Fnative/actors/actor%2F%E6%97%A5%E6%9C%AC",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ by: "user", enabled: true, external_session_id: "codex:chosen" }),
    }),
  ]);
  await fetchActors(groupId, false);
  await fetchGroups();
  expect(fetch).toHaveBeenCalledTimes(5);
});
