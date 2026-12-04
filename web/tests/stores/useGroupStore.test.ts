import { beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Actor, TerminalProgramStatus } from "../../src/types";

vi.mock("../../src/services/api", () => ({
  fetchActors: vi.fn(),
  fetchGroup: vi.fn(),
  fetchLedgerTail: vi.fn(),
  fetchLedgerStatuses: vi.fn(),
  fetchOlderMessages: vi.fn(),
  fetchMessageWindow: vi.fn(),
  fetchContext: vi.fn(),
  fetchSettings: vi.fn(),
  fetchPresentation: vi.fn(),
  fetchGroups: vi.fn(),
}));

function makeStorage() {
  const data = new Map<string, string>();
  return {
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      data.set(key, String(value));
    }),
    removeItem: vi.fn((key: string) => {
      data.delete(key);
    }),
    clear: vi.fn(() => {
      data.clear();
    }),
  };
}

const localStorageMock = makeStorage();
vi.stubGlobal("localStorage", localStorageMock);
vi.stubGlobal("window", { setTimeout, clearTimeout });

let useGroupStore: typeof import("../../src/stores/useGroupStore").useGroupStore;
let useComposerStore: typeof import("../../src/stores/useComposerStore").useComposerStore;
let api: typeof import("../../src/services/api");
let groupStoreCore: typeof import("../../src/stores/groupStoreCore");
const SELECTED_GROUP_ID_KEY = "cccc-selected-group-id";
const ARCHIVED_GROUP_IDS_KEY = "cccc-archived-group-ids";

async function importFreshStore() {
  vi.resetModules();
  api = await import("../../src/services/api");
  groupStoreCore = await import("../../src/stores/groupStoreCore");
  ({ useComposerStore } = await import("../../src/stores/useComposerStore"));
  const mod = await import("../../src/stores/useGroupStore");
  useGroupStore = mod.useGroupStore;
  return mod;
}

beforeAll(async () => {
  api = await import("../../src/services/api");
  groupStoreCore = await import("../../src/stores/groupStoreCore");
  ({ useComposerStore } = await import("../../src/stores/useComposerStore"));
  ({ useGroupStore } = await import("../../src/stores/useGroupStore"));
});

describe("useGroupStore selection and archive persistence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
    groupStoreCore.groupViewCache.clear();
    useComposerStore?.setState({
      activeGroupId: "",
      composerText: "",
      composerFiles: [],
      toText: "",
      replyTarget: null,
      quotedPresentationRef: null,
      quotedVoiceDocumentRef: null,
      preferredMessageMode: "send",
      messageMode: "send",
      destGroupId: "",
      drafts: {},
      normalToTextByGroup: {},
    });
  });

  it("keeps raw replay identity scoped to the Group and Actor, including events without IDs", () => {
    useGroupStore.setState({ chatByGroup: {} });
    const append = useGroupStore.getState().appendHeadlessEvent;
    const event = {
      ts: "2026-09-08T00:00:00Z",
      actor_id: "peer-1",
      type: "stream.delta",
      data: { text: "hello" },
    };
    append(event, "g-one");
    append(event, "g-two");
    append({ ...event, actor_id: "peer-2" }, "g-one");
    append(event, "g-one");
    append({ ...event, ts: "2026-09-08T00:00:01Z" }, "g-one");
    const buckets = useGroupStore.getState().chatByGroup;
    expect(buckets["g-one"].rawHeadlessEventsByActorId["peer-1"]).toHaveLength(2);
    expect(buckets["g-one"].rawHeadlessEventsByActorId["peer-2"]).toHaveLength(1);
    expect(buckets["g-two"].rawHeadlessEventsByActorId["peer-1"]).toHaveLength(1);
  });

  it("initializes composer ownership from persisted selected group before refresh succeeds", async () => {
    localStorageMock.setItem(SELECTED_GROUP_ID_KEY, "g-2");
    const mod = await importFreshStore();

    expect(mod.useGroupStore.getState().selectedGroupId).toBe("g-2");
    expect(useComposerStore.getState().activeGroupId).toBe("g-2");
    expect(useComposerStore.getState().destGroupId).toBe("g-2");
  });

  it("refreshGroups synchronizes composer state when it auto-selects a persisted group", async () => {
    localStorageMock.setItem(SELECTED_GROUP_ID_KEY, "g-2");
    vi.mocked(api.fetchGroups).mockResolvedValue({
      ok: true,
      result: {
        groups: [
          { group_id: "g-1", title: "One", state: "idle", topic: "" },
          { group_id: "g-2", title: "Two", state: "active", topic: "" },
        ],
      },
    } as Awaited<ReturnType<typeof api.fetchGroups>>);

    const mod = await importFreshStore();
    mod.useGroupStore.setState({ selectedGroupId: "" });
    await mod.useGroupStore.getState().refreshGroups();

    expect(mod.useGroupStore.getState().selectedGroupId).toBe("g-2");
    expect(useComposerStore.getState().activeGroupId).toBe("g-2");
    expect(useComposerStore.getState().destGroupId).toBe("g-2");
  });

  it("does not let a stale refresh response switch back after an explicit group change", async () => {
    let resolveFetchGroups: (value: Awaited<ReturnType<typeof api.fetchGroups>>) => void = () => {};
    vi.mocked(api.fetchGroups).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFetchGroups = resolve;
      }),
    );

    const mod = await importFreshStore();
    mod.useGroupStore.setState({
      selectedGroupId: "g-old",
      groups: [
        { group_id: "g-old", title: "Old", state: "active", topic: "" },
        { group_id: "g-new", title: "New", state: "active", topic: "" },
      ],
    });

    const refreshPromise = mod.useGroupStore.getState().refreshGroups();
    mod.useGroupStore.getState().setSelectedGroupId("g-new");
    resolveFetchGroups({
      ok: true,
      result: { groups: [{ group_id: "g-old", title: "Old", state: "active", topic: "" }] },
    } as Awaited<ReturnType<typeof api.fetchGroups>>);
    await refreshPromise;

    expect(mod.useGroupStore.getState().selectedGroupId).toBe("g-new");
    expect(useComposerStore.getState().activeGroupId).toBe("g-new");
    expect(useComposerStore.getState().destGroupId).toBe("g-new");
    expect(localStorageMock.getItem(SELECTED_GROUP_ID_KEY)).toBe("g-new");
  });

  it("refreshGroups clears composer ownership when no groups remain", async () => {
    localStorageMock.setItem(SELECTED_GROUP_ID_KEY, "g-1");
    vi.mocked(api.fetchGroups).mockResolvedValue({ ok: true, result: { groups: [] } } as Awaited<
      ReturnType<typeof api.fetchGroups>
    >);

    const mod = await importFreshStore();
    mod.useGroupStore.setState({ selectedGroupId: "g-1" });
    useComposerStore.getState().switchGroup(null, "g-1");
    useComposerStore.getState().setToText("@all");
    useComposerStore.getState().setComposerText("draft");

    await mod.useGroupStore.getState().refreshGroups();

    expect(mod.useGroupStore.getState().selectedGroupId).toBe("");
    expect(useComposerStore.getState().activeGroupId).toBe("");
    expect(useComposerStore.getState().destGroupId).toBe("");
  });

  it("cleans stale archived ids when the group list refreshes", async () => {
    localStorageMock.setItem(ARCHIVED_GROUP_IDS_KEY, JSON.stringify(["g-2", "g-missing"]));
    vi.mocked(api.fetchGroups).mockResolvedValue({
      ok: true,
      result: {
        groups: [
          { group_id: "g-1", title: "One", state: "idle", topic: "" },
          { group_id: "g-2", title: "Two", state: "active", topic: "" },
        ],
      },
    } as Awaited<ReturnType<typeof api.fetchGroups>>);

    const mod = await importFreshStore();
    await mod.useGroupStore.getState().refreshGroups();
    expect(mod.useGroupStore.getState().archivedGroupIds).toEqual(["g-2"]);
    expect(localStorageMock.getItem(ARCHIVED_GROUP_IDS_KEY)).toBe(JSON.stringify(["g-2"]));
  });

  it("persists archive and restore actions", async () => {
    const mod = await importFreshStore();
    mod.useGroupStore.setState({
      groups: [
        { group_id: "g-1", title: "One", state: "idle", topic: "" },
        { group_id: "g-2", title: "Two", state: "active", topic: "" },
      ],
      groupOrder: ["g-1", "g-2"],
    });

    mod.useGroupStore.getState().archiveGroup("g-2");
    expect(mod.useGroupStore.getState().archivedGroupIds).toEqual(["g-2"]);
    expect(localStorageMock.getItem(ARCHIVED_GROUP_IDS_KEY)).toBe(JSON.stringify(["g-2"]));

    mod.useGroupStore.getState().restoreGroup("g-2");
    expect(mod.useGroupStore.getState().archivedGroupIds).toEqual([]);
    expect(localStorageMock.getItem(ARCHIVED_GROUP_IDS_KEY)).toBeNull();
  });

  it("reorders only within the requested sidebar section", async () => {
    const mod = await importFreshStore();
    mod.useGroupStore.setState({
      groups: [
        { group_id: "g-1", title: "One", state: "idle", topic: "" },
        { group_id: "g-2", title: "Two", state: "active", topic: "" },
        { group_id: "g-3", title: "Three", state: "paused", topic: "" },
        { group_id: "g-4", title: "Four", state: "idle", topic: "" },
      ],
      groupOrder: ["g-1", "g-2", "g-3", "g-4"],
      archivedGroupIds: ["g-2", "g-4"],
    });

    mod.useGroupStore.getState().reorderGroupsInSection("working", 1, 0);
    expect(mod.useGroupStore.getState().groupOrder).toEqual(["g-3", "g-2", "g-1", "g-4"]);

    mod.useGroupStore.getState().reorderGroupsInSection("archived", 1, 0);
    expect(mod.useGroupStore.getState().groupOrder).toEqual(["g-3", "g-4", "g-1", "g-2"]);
  });

  it("primes selected groupDoc with refreshed meta runtime over stale cached runtime", async () => {
    const mod = await importFreshStore();
    mod.useGroupStore.setState({
      groups: [
        { group_id: "g-1", title: "One", state: "active", running: true, topic: "" },
        {
          group_id: "g-2",
          title: "Two",
          state: "idle",
          running: false,
          topic: "",
          runtime_status: {
            lifecycle_state: "idle",
            runtime_running: false,
            running_actor_count: 0,
            has_running_foreman: false,
          },
        },
      ],
      groupOrder: ["g-1", "g-2"],
      selectedGroupId: "g-1",
      groupDoc: { group_id: "g-1", state: "active", running: true },
      actors: [],
    });
    groupStoreCore.saveGroupView("g-2", {
      groupDoc: {
        group_id: "g-2",
        title: "Cached Two",
        state: "active",
        running: true,
        runtime_status: {
          lifecycle_state: "active",
          runtime_running: true,
          running_actor_count: 1,
          has_running_foreman: true,
        },
      },
      actors: [],
    });

    mod.useGroupStore.getState().setSelectedGroupId("g-2");

    expect(mod.useGroupStore.getState().groupDoc).toMatchObject({
      group_id: "g-2",
      title: "Two",
      running: false,
      state: "idle",
      runtime_status: { lifecycle_state: "idle", runtime_running: false },
    });
  });
});

describe("useGroupStore actors fetch policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorageMock.clear();
    groupStoreCore.groupViewCache.clear();
    groupStoreCore.loadGroupInFlight.clear();
    groupStoreCore.warmGroupInFlight.clear();
    groupStoreCore.refreshActorsInFlight.clear();
    groupStoreCore.refreshActorsQueued.clear();
    groupStoreCore.settingsRequestEpochByGroup.clear();
    groupStoreCore.presentationRequestEpochByGroup.clear();
    groupStoreCore.chatWindowRequestEpochByGroup.clear();
    groupStoreCore.internalActorsRequestEpochByGroup.clear();
    groupStoreCore.contextRequestEpochByGroup.clear();
    useGroupStore.setState({
      groups: [{ group_id: "g-demo", title: "Demo", topic: "", state: "active" }],
      groupOrder: ["g-demo"],
      archivedGroupIds: [],
      selectedGroupId: "g-demo",
      chatByGroup: {},
      groupDoc: null,
      events: [],
      chatWindow: null,
      actors: [],
      groupContext: null,
      groupSettings: null,
      groupPresentation: null,
      runtimes: [],
      hasMoreHistory: true,
      isLoadingHistory: false,
      isChatWindowLoading: false,
    });

    vi.mocked(api.fetchActors).mockResolvedValue({ ok: true, result: { actors: [] } });
    vi.mocked(api.fetchGroup).mockImplementation(
      async (groupId: string) =>
        ({
          ok: true,
          result: {
            group: { group_id: groupId, title: String(groupId || ""), topic: "", state: "active" },
          },
        }) as Awaited<ReturnType<typeof api.fetchGroup>>,
    );
    vi.mocked(api.fetchLedgerTail).mockResolvedValue({
      ok: true,
      result: { events: [], has_more: false },
    } as Awaited<ReturnType<typeof api.fetchLedgerTail>>);
    vi.mocked(api.fetchLedgerStatuses).mockResolvedValue({
      ok: true,
      result: { statuses: {} },
    } as Awaited<ReturnType<typeof api.fetchLedgerStatuses>>);
    vi.mocked(api.fetchOlderMessages).mockResolvedValue({
      ok: true,
      result: { events: [], has_more: false, count: 0 },
    } as Awaited<ReturnType<typeof api.fetchOlderMessages>>);
    vi.mocked(api.fetchMessageWindow).mockResolvedValue({
      ok: true,
      result: {
        center_id: "msg-1",
        center_index: 0,
        events: [],
        has_more_before: false,
        has_more_after: false,
      },
    } as Awaited<ReturnType<typeof api.fetchMessageWindow>>);
    vi.mocked(api.fetchContext).mockResolvedValue({ ok: true, result: null } as Awaited<
      ReturnType<typeof api.fetchContext>
    >);
    vi.mocked(api.fetchSettings).mockResolvedValue({
      ok: true,
      result: { settings: null },
    } as Awaited<ReturnType<typeof api.fetchSettings>>);
    vi.mocked(api.fetchPresentation).mockResolvedValue({
      ok: true,
      result: {
        group_id: "g-demo",
        presentation: { v: 1, updated_at: "", highlight_slot_id: "", slots: [] },
      },
    } as Awaited<ReturnType<typeof api.fetchPresentation>>);
    vi.mocked(api.fetchGroups).mockResolvedValue({ ok: true, result: { groups: [] } } as Awaited<
      ReturnType<typeof api.fetchGroups>
    >);
  });

  it("refreshActors splits internal runtime actors from the primary actor list", async () => {
    vi.mocked(api.fetchActors).mockResolvedValue({
      ok: true,
      result: {
        actors: [
          { id: "peer-1", running: true },
          { id: "voice-secretary", internal_kind: "voice_secretary", running: true },
          { id: "legacy-internal", internal_kind: "legacy", running: false },
        ],
      },
    } as Awaited<ReturnType<typeof api.fetchActors>>);

    await useGroupStore.getState().refreshActors("g-demo", { includeUnread: false });

    expect(useGroupStore.getState().actors).toEqual([{ id: "peer-1", running: true }]);
    expect(useGroupStore.getState().internalRuntimeActorsByGroup["g-demo"]).toEqual([
      { id: "voice-secretary", internal_kind: "voice_secretary", running: true },
    ]);
  });

  it("keeps the latest terminal report across a delayed list response and activity", async () => {
    const groupId = "g-terminal-report";
    const actor: Actor = {
      id: "peer-1",
      created_at: "2026-09-08T10:00:00Z",
      running: true,
      effective_working_state: "waiting",
      effective_working_reason: "pty_running_state_unknown",
    };
    const waiting: TerminalProgramStatus = {
      session_started_at: "2026-09-08T10:00:01.000002Z",
      revision: 2,
      state: "blocked",
      waiting_for: "auth",
    };
    const earlier: TerminalProgramStatus = {
      ...waiting,
      revision: 1,
      state: "working",
      waiting_for: null,
    };
    useGroupStore.setState({
      selectedGroupId: groupId,
      actors: [{ ...actor, terminal_program_status: earlier }],
      groupDoc: null,
    });
    const current = () => useGroupStore.getState().actors[0];
    const beginList = () => {
      let complete!: (value: Awaited<ReturnType<typeof api.fetchActors>>) => void;
      vi.mocked(api.fetchActors).mockReturnValueOnce(
        new Promise((resolve) => {
          complete = resolve;
        }),
      );
      const read = useGroupStore.getState().refreshActors(groupId);
      return async (result: Actor) => {
        complete({ ok: true, result: { actors: [result] } });
        await read;
      };
    };

    const firstList = beginList();
    useGroupStore
      .getState()
      .updateActorActivity([{ ...actor, terminal_program_status: waiting }], groupId);
    await firstList({ ...actor, title: "Updated title", terminal_program_status: earlier });
    expect(current()).toMatchObject({
      title: "Updated title",
      running: true,
      effective_working_state: "waiting",
      terminal_program_status: waiting,
    });

    const cleared: TerminalProgramStatus = {
      ...waiting,
      revision: 3,
      state: null,
      waiting_for: null,
    };
    const update = useGroupStore.getState().updateActorActivity;
    update(
      [{ ...actor, terminal_program_status: cleared, effective_working_state: "working" }],
      groupId,
      true,
    );
    const clearRow = current();
    expect(clearRow.effective_working_state).toBe("waiting");
    update([{ ...actor, terminal_program_status: { ...cleared } }], groupId, true);
    update([{ ...actor, terminal_program_status: waiting }], groupId, true);
    expect(current()).toBe(clearRow);

    const replacement = {
      ...actor,
      terminal_program_status: { ...earlier, session_started_at: "2026-09-08T10:01:01.000001Z" },
    };
    await beginList()(replacement);
    update([{ ...actor, terminal_program_status: waiting }], groupId);
    update([actor], groupId);
    expect(current().terminal_program_status).toEqual(replacement.terminal_program_status);

    const pending = beginList();
    useGroupStore
      .getState()
      .updateActorActivity(
        [{ id: actor.id, running: false, effective_working_state: "stopped" }],
        groupId,
      );
    await pending(replacement);
    update([replacement], groupId);
    expect(current().terminal_program_status).toBeUndefined();

    const slowInitial = beginList();
    // The other actor-list path confirms a new PTY before this initial reply arrives.
    useGroupStore.setState({ actors: [replacement] });
    await slowInitial({ ...actor, terminal_program_status: waiting });
    expect(current().terminal_program_status).toEqual(replacement.terminal_program_status);
  });

  it("updateActorActivity merges internal runtime actor state", () => {
    useGroupStore.setState({
      selectedGroupId: "g-demo",
      actors: [{ id: "peer-1", running: true }],
      internalRuntimeActorsByGroup: {
        "g-demo": [
          {
            id: "voice-secretary",
            internal_kind: "voice_secretary",
            running: false,
            idle_seconds: 20,
          },
          { id: "pet-peer", internal_kind: "pet", running: false },
        ],
      },
    });

    useGroupStore
      .getState()
      .updateActorActivity(
        [
          {
            id: "voice-secretary",
            running: true,
            idle_seconds: 1,
            effective_working_state: "waiting",
            effective_working_reason: "runtime_running",
          },
        ],
        "g-demo",
      );

    expect(useGroupStore.getState().actors).toEqual([{ id: "peer-1", running: true }]);
    expect(useGroupStore.getState().internalRuntimeActorsByGroup["g-demo"]).toEqual([
      {
        id: "voice-secretary",
        internal_kind: "voice_secretary",
        running: true,
        idle_seconds: 1,
        effective_working_state: "waiting",
        effective_working_reason: "runtime_running",
        effective_working_updated_at: null,
        effective_active_task_id: null,
      },
      { id: "pet-peer", internal_kind: "pet", running: false },
    ]);
  });

  it("incrementActorUnread persists speculative unread counts across group switches", () => {
    useGroupStore.setState({
      groups: [
        { group_id: "g-demo", title: "Demo", topic: "", state: "active" },
        { group_id: "g-other", title: "Other", topic: "", state: "idle" },
      ],
      groupOrder: ["g-demo", "g-other"],
      selectedGroupId: "g-demo",
      actors: [{ id: "peer-1", running: true, unread_count: 2 }],
    });

    useGroupStore.getState().incrementActorUnread(["peer-1"]);
    useGroupStore.getState().setSelectedGroupId("g-other");
    useGroupStore.getState().setSelectedGroupId("g-demo");

    expect(useGroupStore.getState().actors).toEqual([
      { id: "peer-1", running: true, unread_count: 3 },
    ]);
  });

  it("setGroupContext persists the selected-group context snapshot across group switches", () => {
    useGroupStore.setState({
      groups: [
        { group_id: "g-demo", title: "Demo", topic: "", state: "active" },
        { group_id: "g-other", title: "Other", topic: "", state: "idle" },
      ],
      groupOrder: ["g-demo", "g-other"],
      selectedGroupId: "g-demo",
      groupContext: null,
    });

    useGroupStore
      .getState()
      .setGroupContext({ version: "ctxv:2", agent_states: [{ id: "peer-1" }] } as never);
    useGroupStore.getState().setSelectedGroupId("g-other");
    useGroupStore.getState().setSelectedGroupId("g-demo");

    expect(useGroupStore.getState().groupContext?.version).toBe("ctxv:2");
    expect(useGroupStore.getState().groupContext?.agent_states?.[0]?.id).toBe("peer-1");
  });

  it("loadGroup restarts an aborted group load when switching back quickly", () => {
    useGroupStore.setState({
      groups: [
        { group_id: "g-a", title: "A", topic: "", state: "active" },
        { group_id: "g-b", title: "B", topic: "", state: "active" },
      ],
      groupOrder: ["g-a", "g-b"],
      selectedGroupId: "g-a",
    });
    vi.mocked(api.fetchGroup).mockImplementation(
      () => new Promise(() => undefined) as ReturnType<typeof api.fetchGroup>,
    );

    void useGroupStore.getState().loadGroup("g-a");
    void useGroupStore.getState().loadGroup("g-b");
    void useGroupStore.getState().loadGroup("g-a");

    expect(api.fetchGroup).toHaveBeenNthCalledWith(1, "g-a", { signal: expect.any(AbortSignal) });
    expect(api.fetchGroup).toHaveBeenNthCalledWith(2, "g-b", { signal: expect.any(AbortSignal) });
    expect(api.fetchGroup).toHaveBeenNthCalledWith(3, "g-a", { signal: expect.any(AbortSignal) });
  });

  it("keeps cached actor running state provisional until the full refresh finishes", async () => {
    let resolveFullRefresh: ((value: Awaited<ReturnType<typeof api.fetchActors>>) => void) | null =
      null;
    useGroupStore.setState({
      groups: [
        { group_id: "g-other", title: "Other", topic: "", state: "active" },
        { group_id: "g-demo", title: "Demo", topic: "", state: "active" },
      ],
      groupOrder: ["g-other", "g-demo"],
      selectedGroupId: "g-other",
      actors: [],
    });
    groupStoreCore.saveGroupView("g-demo", {
      actors: [{ id: "peer-1", enabled: true, running: false }],
    });
    vi.mocked(api.fetchActors).mockImplementation((_groupId: string, includeUnread = false) => {
      if (!includeUnread) {
        return Promise.resolve({
          ok: false,
          error: { code: "temporary_failure", message: "retry" },
        }) as ReturnType<typeof api.fetchActors>;
      }
      return new Promise((resolve) => {
        resolveFullRefresh = resolve as (
          value: Awaited<ReturnType<typeof api.fetchActors>>,
        ) => void;
      }) as ReturnType<typeof api.fetchActors>;
    });

    useGroupStore.getState().setSelectedGroupId("g-demo");
    void useGroupStore.getState().loadGroup("g-demo");

    await vi.waitFor(() => {
      expect(api.fetchActors).toHaveBeenCalledTimes(2);
    });
    expect(useGroupStore.getState().actors).toEqual([
      { id: "peer-1", enabled: true, running: false },
    ]);
    expect(useGroupStore.getState().selectedGroupActorsHydrating).toBe(false);
    expect(useGroupStore.getState().selectedGroupActorStatusProvisional).toBe(true);

    resolveFullRefresh?.({
      ok: true,
      result: { actors: [{ id: "peer-1", enabled: true, running: true }] },
    } as Awaited<ReturnType<typeof api.fetchActors>>);

    await vi.waitFor(() => {
      expect(useGroupStore.getState().selectedGroupActorsHydrating).toBe(false);
      expect(useGroupStore.getState().selectedGroupActorStatusProvisional).toBe(false);
      expect(useGroupStore.getState().actors).toEqual([
        { id: "peer-1", enabled: true, running: true },
      ]);
    });
  });

  it("keeps cached actor status provisional when a failed refresh has a queued follow-up", async () => {
    let rejectFirstRefresh: ((reason?: unknown) => void) | null = null;
    let resolveQueuedRefresh:
      | ((value: Awaited<ReturnType<typeof api.fetchActors>>) => void)
      | null = null;
    useGroupStore.setState({
      selectedGroupId: "g-demo",
      actors: [{ id: "peer-1", enabled: true, running: false }],
      selectedGroupActorsHydrating: true,
      selectedGroupActorStatusProvisional: true,
    });
    vi.mocked(api.fetchActors)
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectFirstRefresh = reject;
          }) as ReturnType<typeof api.fetchActors>,
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveQueuedRefresh = resolve as (
              value: Awaited<ReturnType<typeof api.fetchActors>>,
            ) => void;
          }) as ReturnType<typeof api.fetchActors>,
      );

    const firstRefresh = useGroupStore.getState().refreshActors("g-demo", { includeUnread: false });
    void useGroupStore.getState().refreshActors("g-demo", { includeUnread: true });

    rejectFirstRefresh?.(new Error("temporary failure"));
    await firstRefresh;
    await vi.waitFor(() => {
      expect(api.fetchActors).toHaveBeenCalledTimes(2);
    });
    expect(useGroupStore.getState().selectedGroupActorsHydrating).toBe(false);
    expect(useGroupStore.getState().selectedGroupActorStatusProvisional).toBe(true);

    resolveQueuedRefresh?.({
      ok: true,
      result: { actors: [{ id: "peer-1", enabled: true, running: false }] },
    } as Awaited<ReturnType<typeof api.fetchActors>>);

    await vi.waitFor(() => {
      expect(useGroupStore.getState().selectedGroupActorStatusProvisional).toBe(false);
    });
  });

  it("warmGroup preserves unread counts in the prefetched actor snapshot", async () => {
    const warmGroupId = "g-warm";
    useGroupStore.setState({
      selectedGroupId: "g-current",
      groups: [
        { group_id: "g-current", title: "Current", topic: "", state: "active" },
        { group_id: warmGroupId, title: "Warm", topic: "", state: "active" },
      ],
      groupOrder: ["g-current", warmGroupId],
    });

    await useGroupStore.getState().warmGroup(warmGroupId);
    expect(api.fetchActors).toHaveBeenCalledWith(warmGroupId, false, undefined, {
      includeInternal: true,
    });
  });

  it("refreshPresentation updates the selected group snapshot", async () => {
    vi.mocked(api.fetchPresentation).mockResolvedValue({
      ok: true,
      result: {
        group_id: "g-demo",
        presentation: {
          v: 1,
          updated_at: "2026-03-21T00:00:00Z",
          highlight_slot_id: "slot-2",
          slots: [
            { slot_id: "slot-1", index: 1, card: null },
            {
              slot_id: "slot-2",
              index: 2,
              card: {
                slot_id: "slot-2",
                title: "Deck",
                card_type: "markdown",
                published_by: "peer-1",
                published_at: "2026-03-21T00:00:00Z",
                content: { mode: "inline", markdown: "# deck" },
              },
            },
          ],
        },
      },
    } as Awaited<ReturnType<typeof api.fetchPresentation>>);

    await useGroupStore.getState().refreshPresentation("g-demo");

    expect(api.fetchPresentation).toHaveBeenCalledWith("g-demo");
    expect(useGroupStore.getState().groupPresentation?.highlight_slot_id).toBe("slot-2");
    expect(useGroupStore.getState().groupPresentation?.slots[1]?.card?.title).toBe("Deck");
  });

  it("refreshPresentation ignores stale responses that resolve after a newer local update", async () => {
    let resolveRefresh:
      | ((value: Awaited<ReturnType<typeof api.fetchPresentation>>) => void)
      | null = null;
    vi.mocked(api.fetchPresentation).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve as (
            value: Awaited<ReturnType<typeof api.fetchPresentation>>,
          ) => void;
        }) as ReturnType<typeof api.fetchPresentation>,
    );

    const refreshPromise = useGroupStore.getState().refreshPresentation("g-demo");
    useGroupStore
      .getState()
      .setGroupPresentation({
        v: 1,
        updated_at: "2026-03-25T14:00:00Z",
        highlight_slot_id: "slot-3",
        slots: [],
      });

    resolveRefresh?.({
      ok: true,
      result: {
        group_id: "g-demo",
        presentation: {
          v: 1,
          updated_at: "2026-03-25T13:59:00Z",
          highlight_slot_id: "slot-1",
          slots: [],
        },
      },
    } as Awaited<ReturnType<typeof api.fetchPresentation>>);

    await refreshPromise;

    expect(useGroupStore.getState().groupPresentation?.highlight_slot_id).toBe("slot-3");
  });

  it("refreshSettings ignores stale responses that resolve after a newer local update", async () => {
    let resolveRefresh: ((value: Awaited<ReturnType<typeof api.fetchSettings>>) => void) | null =
      null;
    vi.mocked(api.fetchSettings).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve as (
            value: Awaited<ReturnType<typeof api.fetchSettings>>,
          ) => void;
        }) as ReturnType<typeof api.fetchSettings>,
    );

    const refreshPromise = useGroupStore.getState().refreshSettings("g-demo");
    useGroupStore.getState().setGroupSettings({ auto_accept: true } as never);

    resolveRefresh?.({ ok: true, result: { settings: { auto_accept: false } } } as Awaited<
      ReturnType<typeof api.fetchSettings>
    >);

    await refreshPromise;

    expect(
      (useGroupStore.getState().groupSettings as { auto_accept?: boolean } | null)?.auto_accept,
    ).toBe(true);
  });

  it("openChatWindow ignores stale window responses from an older request", async () => {
    let resolveFirstWindow:
      | ((value: Awaited<ReturnType<typeof api.fetchMessageWindow>>) => void)
      | null = null;
    let resolveSecondWindow:
      | ((value: Awaited<ReturnType<typeof api.fetchMessageWindow>>) => void)
      | null = null;

    vi.mocked(api.fetchMessageWindow)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirstWindow = resolve as (
              value: Awaited<ReturnType<typeof api.fetchMessageWindow>>,
            ) => void;
          }) as ReturnType<typeof api.fetchMessageWindow>,
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecondWindow = resolve as (
              value: Awaited<ReturnType<typeof api.fetchMessageWindow>>,
            ) => void;
          }) as ReturnType<typeof api.fetchMessageWindow>,
      );

    const firstPromise = useGroupStore.getState().openChatWindow("g-demo", "msg-old");
    const secondPromise = useGroupStore.getState().openChatWindow("g-demo", "msg-new");

    resolveSecondWindow?.({
      ok: true,
      result: {
        center_id: "msg-new",
        center_index: 0,
        events: [
          {
            id: "msg-new",
            kind: "chat.message",
            ts: "2026-03-25T09:02:00Z",
            by: "peer-1",
            data: { text: "new" },
          },
        ],
        has_more_before: true,
        has_more_after: false,
      },
    } as Awaited<ReturnType<typeof api.fetchMessageWindow>>);

    resolveFirstWindow?.({
      ok: true,
      result: {
        center_id: "msg-old",
        center_index: 0,
        events: [
          {
            id: "msg-old",
            kind: "chat.message",
            ts: "2026-03-25T09:00:00Z",
            by: "peer-1",
            data: { text: "old" },
          },
        ],
        has_more_before: false,
        has_more_after: true,
      },
    } as Awaited<ReturnType<typeof api.fetchMessageWindow>>);

    await Promise.all([firstPromise, secondPromise]);

    const bucket = useGroupStore.getState().chatByGroup["g-demo"];
    expect(bucket?.chatWindow?.centerEventId).toBe("msg-new");
    expect(bucket?.chatWindow?.events.map((event) => event.id)).toEqual(["msg-new"]);
    expect(bucket?.isChatWindowLoading).toBe(false);
  });

  it("loadMoreHistory projects cross-group receipts before prepending older messages", async () => {
    useGroupStore.setState({
      selectedGroupId: "g-demo",
      chatByGroup: {
        "g-demo": {
          events: [
            {
              id: "msg-new",
              kind: "chat.message",
              ts: "2026-03-25T09:01:00Z",
              by: "peer-1",
              data: { text: "latest" },
            },
          ],
          chatWindow: null,
          hasMoreHistory: true,
          hasLoadedTail: true,
          isLoadingHistory: false,
          isChatWindowLoading: false,
        },
      },
    });
    vi.mocked(api.fetchOlderMessages).mockResolvedValueOnce({
      ok: true,
      result: {
        events: [
          {
            id: "evt-src",
            kind: "chat.message",
            ts: "2026-03-25T09:00:00Z",
            by: "user",
            data: { text: "relay ping", dst_group_id: "g-remote" },
          },
          {
            id: "evt-receipt",
            kind: "chat.cross_group_receipt",
            ts: "2026-03-25T09:00:01Z",
            by: "system",
            data: {
              source_event_id: "evt-src",
              dst_group_id: "g-remote",
              dst_event_id: "evt-dst",
              remote_event_id: "evt-remote",
            },
          },
        ],
        has_more: false,
        count: 2,
      },
    } as Awaited<ReturnType<typeof api.fetchOlderMessages>>);

    await useGroupStore.getState().loadMoreHistory("g-demo");

    const bucket = useGroupStore.getState().chatByGroup["g-demo"];
    expect(bucket?.events.map((event) => event.id)).toEqual(["evt-src", "msg-new"]);
    expect(bucket?.events[0]?.data).toMatchObject({
      text: "relay ping",
      dst_group_id: "g-remote",
      dst_event_id: "evt-dst",
      remote_event_id: "evt-remote",
    });
    expect(bucket?.events.some((event) => event.kind === "chat.cross_group_receipt")).toBe(false);
  });

  it("loadMoreHistory closes history pagination when the older page is empty", async () => {
    useGroupStore.setState({
      selectedGroupId: "g-demo",
      chatByGroup: {
        "g-demo": {
          events: [
            {
              id: "msg-2",
              kind: "chat.message",
              ts: "2026-03-25T09:00:00Z",
              by: "peer-1",
              data: { text: "latest" },
            },
          ],
          chatWindow: null,
          hasMoreHistory: true,
          hasLoadedTail: true,
          isLoadingHistory: false,
          isChatWindowLoading: false,
        },
      },
    });
    vi.mocked(api.fetchOlderMessages).mockResolvedValueOnce({
      ok: true,
      result: { events: [], has_more: true, count: 0 },
    } as Awaited<ReturnType<typeof api.fetchOlderMessages>>);

    await useGroupStore.getState().loadMoreHistory("g-demo");

    const bucket = useGroupStore.getState().chatByGroup["g-demo"];
    expect(api.fetchOlderMessages).toHaveBeenCalledWith("g-demo", "msg-2", 50);
    expect(bucket?.isLoadingHistory).toBe(false);
    expect(bucket?.hasMoreHistory).toBe(false);
    expect(await useGroupStore.getState().loadMoreHistory("g-demo")).toBe(false);
    expect(api.fetchOlderMessages).toHaveBeenCalledTimes(1);
  });

  it("loadMoreHistory closes history pagination when the older page only contains duplicates", async () => {
    useGroupStore.setState({
      selectedGroupId: "g-demo",
      chatByGroup: {
        "g-demo": {
          events: [
            {
              id: "msg-1",
              kind: "chat.message",
              ts: "2026-03-25T08:59:00Z",
              by: "peer-1",
              data: { text: "old" },
            },
            {
              id: "msg-2",
              kind: "chat.message",
              ts: "2026-03-25T09:00:00Z",
              by: "peer-1",
              data: { text: "latest" },
            },
          ],
          chatWindow: null,
          hasMoreHistory: true,
          hasLoadedTail: true,
          isLoadingHistory: false,
          isChatWindowLoading: false,
        },
      },
    });
    vi.mocked(api.fetchOlderMessages).mockResolvedValueOnce({
      ok: true,
      result: {
        events: [
          {
            id: "msg-1",
            kind: "chat.message",
            ts: "2026-03-25T08:59:00Z",
            by: "peer-1",
            data: { text: "old" },
          },
        ],
        has_more: true,
        count: 1,
      },
    } as Awaited<ReturnType<typeof api.fetchOlderMessages>>);

    await useGroupStore.getState().loadMoreHistory("g-demo");

    const bucket = useGroupStore.getState().chatByGroup["g-demo"];
    expect(bucket?.events.map((event) => event.id)).toEqual(["msg-1", "msg-2"]);
    expect(bucket?.isLoadingHistory).toBe(false);
    expect(bucket?.hasMoreHistory).toBe(false);
  });
});

describe("useGroupStore streaming placeholder cleanup", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    localStorageMock.clear();
    const mod = await importFreshStore();
    mod.useGroupStore.setState({
      groups: [{ group_id: "g-demo", title: "Demo", topic: "", state: "active" }],
      groupOrder: ["g-demo"],
      archivedGroupIds: [],
      selectedGroupId: "g-demo",
      chatByGroup: {
        "g-demo": {
          events: [],
          streamingEvents: [],
          streamingTextByStreamId: {},
          streamingActivitiesByStreamId: {},
          chatWindow: null,
          hasMoreHistory: false,
          hasLoadedTail: true,
          isLoadingHistory: false,
          isChatWindowLoading: false,
        },
      },
      groupDoc: null,
      events: [],
      chatWindow: null,
      actors: [],
      groupContext: null,
      groupSettings: null,
      groupPresentation: null,
      runtimes: [],
      hasMoreHistory: false,
      isLoadingHistory: false,
      isChatWindowLoading: false,
    });
  });

  it("clearEmptyStreamingEventsForActor preserves pending-bound queued placeholders before canonical reply arrives", async () => {
    const mod = await importFreshStore();
    mod.useGroupStore
      .getState()
      .upsertStreamingEvent(
        {
          id: "pending:e1:peer-1",
          ts: "2026-04-03T15:53:00Z",
          kind: "chat.message",
          group_id: "g-demo",
          by: "peer-1",
          _streaming: true,
          data: {
            text: "",
            to: ["user"],
            stream_id: "pending:e1:peer-1",
            pending_event_id: "e1",
            pending_placeholder: true,
            activities: [
              {
                id: "a1",
                kind: "queued",
                status: "started",
                summary: "queued",
                ts: "2026-04-03T15:53:00Z",
              },
            ],
          },
        },
        "g-demo",
      );
    mod.useGroupStore
      .getState()
      .upsertStreamingActivities(
        "pending:e1:peer-1",
        [
          {
            id: "a1",
            kind: "queued",
            status: "started",
            summary: "queued",
            ts: "2026-04-03T15:53:00Z",
          },
        ],
        "g-demo",
      );

    mod.useGroupStore.getState().clearEmptyStreamingEventsForActor("peer-1", "g-demo");

    const bucket = mod.useGroupStore.getState().chatByGroup["g-demo"];
    expect(bucket.streamingEvents).toHaveLength(1);
    expect(bucket.streamingEvents[0]?.data?.pending_event_id).toBe("e1");
    expect(bucket.streamingActivitiesByStreamId["pending:e1:peer-1"]).toEqual([
      {
        id: "a1",
        kind: "queued",
        status: "started",
        summary: "queued",
        ts: "2026-04-03T15:53:00Z",
      },
    ]);
  });

  it("clearEmptyStreamingEventsForActor preserves non-queued process bubbles", async () => {
    const mod = await importFreshStore();
    mod.useGroupStore
      .getState()
      .upsertStreamingEvent(
        {
          id: "pending:e-process:peer-1",
          ts: "2026-04-03T16:20:00Z",
          kind: "chat.message",
          group_id: "g-demo",
          by: "peer-1",
          _streaming: true,
          data: {
            text: "",
            to: ["user"],
            stream_id: "pending:e-process:peer-1",
            pending_event_id: "e-process",
            pending_placeholder: true,
            activities: [
              {
                id: "a-process",
                kind: "command",
                status: "completed",
                summary: "RUN sed -n '1,260p' src/foo.ts",
                ts: "2026-04-03T16:20:00Z",
              },
            ],
          },
        },
        "g-demo",
      );

    mod.useGroupStore.getState().clearEmptyStreamingEventsForActor("peer-1", "g-demo");

    const bucket = mod.useGroupStore.getState().chatByGroup["g-demo"];
    expect(bucket.streamingEvents).toHaveLength(1);
    expect(bucket.streamingEvents[0]?.data?.activities).toEqual([
      {
        id: "a-process",
        kind: "command",
        status: "completed",
        summary: "RUN sed -n '1,260p' src/foo.ts",
        ts: "2026-04-03T16:20:00Z",
      },
    ]);
  });

  it("clearEmptyStreamingEventsForActor preserves non-queued process bubbles after canonical reply arrives", async () => {
    const mod = await importFreshStore();
    mod.useGroupStore
      .getState()
      .appendEvent(
        {
          id: "evt-process-final",
          ts: "2026-04-03T16:20:01Z",
          kind: "chat.message",
          group_id: "g-demo",
          by: "peer-1",
          data: {
            text: "最终答复",
            reply_to: "e-process",
            stream_id: "stream-process-final",
            to: ["user"],
          },
        },
        "g-demo",
      );
    mod.useGroupStore
      .getState()
      .upsertStreamingEvent(
        {
          id: "pending:e-process:peer-1",
          ts: "2026-04-03T16:20:00Z",
          kind: "chat.message",
          group_id: "g-demo",
          by: "peer-1",
          _streaming: false,
          data: {
            text: "",
            to: ["user"],
            stream_id: "pending:e-process:peer-1",
            pending_event_id: "e-process",
            pending_placeholder: false,
            activities: [
              {
                id: "a-process",
                kind: "command",
                status: "completed",
                summary: "RUN sed -n '1,260p' src/foo.ts",
                ts: "2026-04-03T16:20:00Z",
              },
            ],
          },
        },
        "g-demo",
      );

    mod.useGroupStore.getState().clearEmptyStreamingEventsForActor("peer-1", "g-demo");

    const bucket = mod.useGroupStore.getState().chatByGroup["g-demo"];
    expect(bucket.streamingEvents).toHaveLength(1);
    expect(bucket.streamingEvents[0]?.data?.stream_id).toBe("pending:e-process:peer-1");
    expect(bucket.streamingEvents[0]?.data?.activities).toEqual([
      {
        id: "a-process",
        kind: "command",
        status: "completed",
        summary: "RUN sed -n '1,260p' src/foo.ts",
        ts: "2026-04-03T16:20:00Z",
      },
    ]);
  });

  it("completeStreamingEventsForActor keeps fresh local queued placeholders streaming", async () => {
    const mod = await importFreshStore();
    mod.useGroupStore
      .getState()
      .upsertStreamingEvent(
        {
          id: "local:msg-1:peer-1",
          ts: "2026-04-03T16:22:00Z",
          kind: "chat.message",
          group_id: "g-demo",
          by: "peer-1",
          _streaming: true,
          data: {
            text: "",
            to: ["user"],
            stream_id: "local:msg-1:peer-1",
            pending_event_id: "local_123",
            pending_placeholder: true,
            activities: [
              {
                id: "queued:local-1",
                kind: "queued",
                status: "started",
                summary: "queued",
                ts: "2026-04-03T16:22:00Z",
              },
            ],
          },
        },
        "g-demo",
      );

    mod.useGroupStore.getState().completeStreamingEventsForActor("peer-1", "g-demo");

    const bucket = mod.useGroupStore.getState().chatByGroup["g-demo"];
    expect(bucket.streamingEvents).toHaveLength(1);
    expect(bucket.streamingEvents[0]?._streaming).toBe(true);
    expect(bucket.streamingEvents[0]?.data?.pending_placeholder).toBe(true);
  });

  it("promoteStreamingEventToStream upgrades pending placeholder in place", async () => {
    const mod = await importFreshStore();
    mod.useGroupStore
      .getState()
      .upsertStreamingEvent(
        {
          id: "pending:e2:peer-1",
          ts: "2026-04-03T16:10:00Z",
          kind: "chat.message",
          group_id: "g-demo",
          by: "peer-1",
          _streaming: true,
          data: {
            text: "",
            to: ["user"],
            stream_id: "pending:e2:peer-1",
            pending_event_id: "e2",
            pending_placeholder: true,
            activities: [
              {
                id: "a2",
                kind: "tool",
                status: "started",
                summary: "reading files",
                ts: "2026-04-03T16:10:00Z",
              },
            ],
          },
        },
        "g-demo",
      );
    mod.useGroupStore
      .getState()
      .upsertStreamingActivities(
        "pending:e2:peer-1",
        [
          {
            id: "a2",
            kind: "tool",
            status: "started",
            summary: "reading files",
            ts: "2026-04-03T16:10:00Z",
          },
        ],
        "g-demo",
      );

    mod.useGroupStore
      .getState()
      .promoteStreamingEventToStream("peer-1", "e2", "stream-2", "g-demo");

    const bucket = mod.useGroupStore.getState().chatByGroup["g-demo"];
    expect(bucket.streamingEvents).toHaveLength(1);
    expect(bucket.streamingEvents[0]?.data?.stream_id).toBe("stream-2");
    expect(bucket.streamingEvents[0]?.data?.pending_placeholder).toBe(false);
    expect(bucket.streamingActivitiesByStreamId["stream-2"]).toEqual([
      {
        id: "a2",
        kind: "tool",
        status: "started",
        summary: "reading files",
        ts: "2026-04-03T16:10:00Z",
      },
    ]);
    expect(bucket.streamingActivitiesByStreamId["pending:e2:peer-1"]).toBeUndefined();
  });

  it("reconcileStreamingMessage upgrades a pending placeholder to the final stream in one record", async () => {
    const mod = await importFreshStore();
    mod.useGroupStore
      .getState()
      .upsertStreamingEvent(
        {
          id: "pending:e4:peer-1",
          ts: "2026-04-03T16:25:00Z",
          kind: "chat.message",
          group_id: "g-demo",
          by: "peer-1",
          _streaming: true,
          data: {
            text: "",
            to: ["user"],
            stream_id: "pending:e4:peer-1",
            pending_event_id: "e4",
            pending_placeholder: true,
            activities: [
              {
                id: "a4",
                kind: "thinking",
                status: "started",
                summary: "thinking",
                ts: "2026-04-03T16:25:00Z",
              },
            ],
          },
        },
        "g-demo",
      );

    mod.useGroupStore
      .getState()
      .reconcileStreamingMessage({
        actorId: "peer-1",
        pendingEventId: "e4",
        streamId: "stream-4",
        ts: "2026-04-03T16:25:02Z",
        fullText: "final answer",
        eventText: "final answer",
        activities: [
          {
            id: "a4",
            kind: "thinking",
            status: "completed",
            summary: "thinking",
            ts: "2026-04-03T16:25:01Z",
          },
        ],
        completed: false,
        transientStream: false,
        phase: "final_answer",
        groupId: "g-demo",
      });

    const bucket = mod.useGroupStore.getState().chatByGroup["g-demo"];
    expect(bucket.streamingEvents).toHaveLength(1);
    expect(bucket.streamingEvents[0]?.data?.stream_id).toBe("stream-4");
    expect(bucket.streamingEvents[0]?.data?.pending_placeholder).toBe(false);
    expect(bucket.streamingTextByStreamId["stream-4"]).toBe("final answer");
    expect(bucket.streamingTextByStreamId["pending:e4:peer-1"]).toBeUndefined();
    expect(bucket.streamingActivitiesByStreamId["stream-4"]).toEqual([
      {
        id: "a4",
        kind: "thinking",
        status: "completed",
        summary: "thinking",
        ts: "2026-04-03T16:25:01Z",
      },
    ]);
    expect(bucket.pendingEventIdByStreamId["stream-4"]).toBe("e4");
    expect(bucket.replySessionsByPendingEventId["e4"]).toMatchObject({
      pendingEventId: "e4",
      actorId: "peer-1",
      currentStreamId: "stream-4",
      phase: "streaming",
    });
  });

  it("preserves commentary transcript blocks after final answer starts and transient commentary is cleared", async () => {
    const mod = await importFreshStore();
    mod.useGroupStore
      .getState()
      .upsertStreamingEvent(
        {
          id: "stream:commentary-7",
          ts: "2026-04-09T10:00:00Z",
          kind: "chat.message",
          group_id: "g-demo",
          by: "peer-1",
          _streaming: true,
          data: {
            text: "",
            to: ["user"],
            stream_id: "stream-commentary-7",
            pending_event_id: "evt-7",
            pending_placeholder: false,
            stream_phase: "commentary",
            transient_stream: true,
            activities: [],
          },
        },
        "g-demo",
      );
    mod.useGroupStore
      .getState()
      .upsertStreamingText("stream-commentary-7", "Investigating the race condition", "g-demo");

    mod.useGroupStore
      .getState()
      .reconcileStreamingMessage({
        actorId: "peer-1",
        pendingEventId: "evt-7",
        streamId: "stream-final-7",
        ts: "2026-04-09T10:00:02Z",
        fullText: "Final answer body",
        eventText: "Final answer body",
        activities: [],
        completed: false,
        transientStream: false,
        phase: "final_answer",
        groupId: "g-demo",
      });

    mod.useGroupStore.getState().completeStreamingEventsForActor("peer-1", "g-demo");
    mod.useGroupStore.getState().clearTransientStreamingEventsForActor("peer-1", "g-demo");

    const bucket = mod.useGroupStore.getState().chatByGroup["g-demo"];
    expect(bucket.latestActorPreviewByActorId["peer-1"]).toMatchObject({
      actorId: "peer-1",
      pendingEventId: "evt-7",
      currentStreamId: "stream-final-7",
      latestText: "Final answer body",
    });
    expect(
      bucket.latestActorPreviewByActorId["peer-1"]?.transcriptBlocks.map(
        (block) => block.streamPhase,
      ),
    ).toEqual(["commentary", "final_answer"]);
    expect(
      bucket.latestActorPreviewByActorId["peer-1"]?.transcriptBlocks.map((block) => block.text),
    ).toEqual(["Investigating the race condition", "Final answer body"]);

    // Two final replies can share a ledger timestamp. Their request IDs break the tie.
    const sameTime = "2026-04-09T10:01:00Z";
    for (const id of ["evt-9", "evt-8"]) {
      mod.useGroupStore
        .getState()
        .reconcileStreamingMessage({
          actorId: "peer-1",
          pendingEventId: id,
          streamId: `stream-${id}`,
          ts: sameTime,
          fullText: id,
          eventText: id,
          activities: [],
          completed: true,
          transientStream: false,
          phase: "final_answer",
          groupId: "g-demo",
        });
    }
    const history =
      mod.useGroupStore.getState().chatByGroup["g-demo"].previewSessionsByActorId["peer-1"];
    expect(
      history
        .filter((session) => session.updatedAt === sameTime)
        .map((session) => session.pendingEventId),
    ).toEqual(["evt-8", "evt-9"]);
  });

  it("upsertStreamingActivity keeps streamless process activity off commentary text streams", async () => {
    const mod = await importFreshStore();
    mod.useGroupStore
      .getState()
      .upsertStreamingEvent(
        {
          id: "stream:commentary-1",
          ts: "2026-04-04T14:39:00Z",
          kind: "chat.message",
          group_id: "g-demo",
          by: "peer-1",
          _streaming: true,
          data: {
            text: "我已经在真实 UI 里抓到现象了。",
            to: ["user"],
            stream_id: "commentary-1",
            pending_event_id: "evt-1",
            pending_placeholder: false,
            stream_phase: "commentary",
            transient_stream: true,
            activities: [],
          },
        },
        "g-demo",
      );
    mod.useGroupStore
      .getState()
      .upsertStreamingText("commentary-1", "我已经在真实 UI 里抓到现象了。", "g-demo");

    mod.useGroupStore
      .getState()
      .upsertStreamingActivity(
        "peer-1",
        { pendingEventId: "evt-1" },
        {
          id: "tool-1",
          kind: "tool",
          status: "started",
          summary: "chrome-devtools:wait_for",
          ts: "2026-04-04T14:39:01Z",
        },
        "g-demo",
      );

    const bucket = mod.useGroupStore.getState().chatByGroup["g-demo"];
    expect(bucket.streamingEvents).toHaveLength(2);
    expect(
      bucket.streamingEvents.find((event) => event.data?.stream_id === "commentary-1")?.data?.text,
    ).toBe("我已经在真实 UI 里抓到现象了。");
    expect(
      bucket.streamingEvents.find((event) => event.data?.stream_id === "commentary-1")?.data
        ?.activities,
    ).toEqual([]);
    expect(
      bucket.streamingEvents.find((event) => event.data?.stream_id === "pending:evt-1:peer-1")?.data
        ?.activities,
    ).toEqual([
      {
        id: "tool-1",
        kind: "tool",
        status: "started",
        summary: "chrome-devtools:wait_for",
        ts: "2026-04-04T14:39:01Z",
      },
    ]);
    expect(bucket.replySessionsByPendingEventId["evt-1"]).toMatchObject({
      pendingEventId: "evt-1",
      actorId: "peer-1",
      currentStreamId: "pending:evt-1:peer-1",
      phase: "pending",
    });
  });
});
