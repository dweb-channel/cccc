// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as api from "../services/api";
import * as nativeApi from "../services/api/localSessions";
import { useGroupStore, useInboxStore, useModalStore, useUIStore } from "../stores";
import { useActorActions } from "./useActorActions";
import i18n, { i18nReady } from "../i18n";
import type { Actor, LedgerEvent } from "../types";

describe("useActorActions confirmation", () => {
  const actor: Actor = { id: "claude", title: "Claude", runtime: "claude", running: false };
  let root: Root;
  let host: HTMLDivElement;
  let actions: ReturnType<typeof useActorActions>;
  let originalGroup: ReturnType<typeof useGroupStore.getState>;
  let originalUI: ReturnType<typeof useUIStore.getState>;

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    await i18nReady;
    originalGroup = useGroupStore.getState();
    originalUI = useUIStore.getState();
    useGroupStore.setState({ selectedGroupId: "g", actors: [actor], groups: [{ group_id: "g" }] });
    useUIStore.setState({ activeTab: "chat", actorBusy: {}, chatSessions: {}, notice: null });
    vi.spyOn(api, "fetchActors").mockResolvedValue({ ok: true, result: { actors: [actor] } });
    vi.spyOn(api, "fetchGroups").mockResolvedValue({
      ok: true,
      result: { groups: [{ group_id: "g" }, { group_id: "other" }] },
    });
    vi.spyOn(api, "startActor").mockResolvedValue({ ok: true, result: {} });
    vi.spyOn(api, "restartActor").mockResolvedValue({ ok: true, result: {} });
    host = document.createElement("div");
    root = createRoot(host);
    function Probe() {
      actions = useActorActions("g");
      return null;
    }
    await act(async () => root.render(<Probe />));
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    useUIStore.getState().dismissNotice();
    useUIStore.getState().dismissError();
    useGroupStore.setState(originalGroup, true);
    useUIStore.setState(originalUI, true);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("offers the terminal when the user moved to another tab, and withdraws it once answered", async () => {
    vi.mocked(api.fetchActors).mockResolvedValue({
      ok: true,
      result: { actors: [{ ...actor, running: true, runtime_confirmation_required: true }] },
    });
    vi.mocked(api.startActor).mockImplementation(async () => {
      useUIStore.getState().setActiveTab("settings");
      return { ok: true, result: { runtime_confirmation_required: true } };
    });
    await act(async () => actions.toggleActorEnabled(actor));
    expect(useUIStore.getState().activeTab).toBe("settings");
    const notice = useUIStore.getState().notice!;
    expect(notice.message).toBe("Claude is waiting for your confirmation in its terminal.");
    expect(notice.actionLabel).toBe("Open confirmation terminal");
    // As the pop-up does: run the action, then close.
    await act(async () => notice.onAction!());
    useUIStore.getState().dismissNotice();
    expect(useUIStore.getState().activeTab).toBe(actor.id);

    // Answered in the terminal, the Actor no longer waits and the offer goes with it.
    useUIStore.getState().setActiveTab("chat");
    await act(async () => actions.toggleActorEnabled(actor));
    const again = useUIStore.getState().notice!;
    expect(again).not.toBe(notice);
    expect(again.onAction).toBeTypeOf("function");
    vi.mocked(api.fetchActors).mockResolvedValue({
      ok: true,
      result: { actors: [{ ...actor, running: true, runtime_confirmation_required: false }] },
    });
    await act(async () => useGroupStore.getState().refreshActors("g"));
    expect(useUIStore.getState().notice).toBeNull();
  });

  it("only names the Group and Actor when the user has moved to another Group", async () => {
    vi.mocked(api.startActor).mockImplementation(async () => {
      useGroupStore.getState().setSelectedGroupId("other");
      return { ok: true, result: { runtime_confirmation_required: true } };
    });
    await act(async () => actions.toggleActorEnabled(actor));
    expect(useGroupStore.getState().selectedGroupId).toBe("other");
    expect(useUIStore.getState().activeTab).toBe("chat");
    const notice = useUIStore.getState().notice!;
    expect(notice.message).toBe("g / claude is waiting for your confirmation in its terminal.");
    expect(notice.onAction).toBeUndefined();
  });

  it.each(["start", "restart"] as const)(
    "preserves a %s failure while revealing restored confirmation",
    async (action) => {
      vi.mocked(action === "start" ? api.startActor : api.restartActor).mockResolvedValue({
        ok: false,
        error: { code: "rollback_failed", message: "Fixture persistence failure" },
      });
      vi.mocked(api.fetchActors).mockResolvedValue({
        ok: true,
        result: { actors: [{ ...actor, running: true, runtime_confirmation_required: true }] },
      });
      await act(async () =>
        action === "start" ? actions.toggleActorEnabled(actor) : actions.relaunchActor(actor),
      );
      expect(useUIStore.getState().errorMsg).toBe("rollback_failed: Fixture persistence failure");
      expect(useUIStore.getState().activeTab).toBe(actor.id);
      expect(useGroupStore.getState().actors[0].runtime_confirmation_required).toBe(true);
      expect(useUIStore.getState().actorBusy).toEqual({});
    },
  );

  it("maps shutdown_in_progress on actor actions to localized guidance with original code", async () => {
    vi.mocked(api.startActor).mockResolvedValue({
      ok: false,
      error: {
        code: "shutdown_in_progress",
        message: "a daemon shutdown has already been selected",
      },
    });
    await act(async () => actions.toggleActorEnabled(actor));
    expect(useUIStore.getState().errorMsg).toBe(
      "CCCC is restarting or stopping. Try again in a moment (shutdown_in_progress).",
    );
  });
});

describe("useActorActions concurrent", () => {
  it("resumes native access with its captured source instead of starting the Group", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const originalGroup = useGroupStore.getState();
    const originalUI = useUIStore.getState();
    const refreshActors = vi.fn().mockResolvedValue(undefined);
    const refreshGroups = vi.fn().mockResolvedValue(undefined);
    useGroupStore.setState({ refreshActors, refreshGroups, clearStreamingEventsForActor: vi.fn() });
    useUIStore.setState({ actorBusy: {} });
    const start = vi.spyOn(api, "startActor");
    const resume = vi
      .spyOn(nativeApi, "resumeLocalSessionAccess")
      .mockResolvedValue({ ok: true, result: { actor: { id: "native" } } } as Awaited<
        ReturnType<typeof nativeApi.resumeLocalSessionAccess>
      >);
    let actions!: ReturnType<typeof useActorActions>;
    function Probe() {
      actions = useActorActions("g_native");
      return null;
    }
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      await act(async () => root.render(<Probe />));
      await act(async () =>
        actions.toggleActorEnabled(
          {
            id: "native",
            external_session_id: "claude:captured-source",
            enabled: false,
            running: false,
          },
          false,
        ),
      );
      expect(resume).toHaveBeenCalledExactlyOnceWith(
        "g_native",
        "native",
        "claude:captured-source",
      );
      expect(start).not.toHaveBeenCalled();
      expect(refreshActors).toHaveBeenCalledExactlyOnceWith("g_native");
      expect(refreshGroups).toHaveBeenCalledOnce();
      expect(useUIStore.getState().actorBusy).toEqual({});
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.restoreAllMocks();
      useGroupStore.setState(originalGroup);
      useUIStore.setState(originalUI);
    }
  });

  it("keeps overlapping Actor operations scoped while preserving unrelated global busy state", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const original = useGroupStore.getState();
    useGroupStore.setState({
      refreshActors: vi.fn().mockResolvedValue(undefined),
      refreshGroups: vi.fn().mockResolvedValue(undefined),
      clearStreamingEventsForActor: vi.fn(),
    });
    useUIStore.setState({ actorBusy: {}, busy: "group-operation" });
    const replies: Array<() => void> = [];
    const start = vi
      .spyOn(api, "startActor")
      .mockImplementation(
        () =>
          new Promise((resolve) =>
            replies.push(() =>
              resolve({ ok: true, result: {} } as Awaited<ReturnType<typeof api.startActor>>),
            ),
          ),
      );
    let actions: ReturnType<typeof useActorActions>;
    function Probe({ groupId }: { groupId: string }) {
      actions = useActorActions(groupId);
      return null;
    }
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const a = { id: "a", running: false } as Actor;
    const b = { id: "b", running: false } as Actor;
    const pending: Promise<void>[] = [];
    try {
      await act(async () => root.render(<Probe groupId="g1" />));
      await act(async () => {
        pending.push(actions.toggleActorEnabled(a));
        pending.push(actions.toggleActorEnabled(b));
        void actions.toggleActorEnabled(a);
      });
      expect(start).toHaveBeenCalledTimes(2);
      expect(useUIStore.getState().actorBusy).toEqual({ '["g1","a"]': 1, '["g1","b"]': 1 });
      await act(async () => root.render(<Probe groupId="g2" />));
      await act(async () => {
        pending.push(actions.toggleActorEnabled(a));
      });
      expect(start).toHaveBeenCalledTimes(3);
      await act(async () => {
        replies[0]();
        await pending[0];
      });
      expect(useUIStore.getState().actorBusy).toEqual({ '["g1","b"]': 1, '["g2","a"]': 1 });
      expect(useUIStore.getState().busy).toBe("group-operation");
      await act(async () => {
        replies[1]();
        replies[2]();
        await Promise.all(pending);
      });
      expect(useUIStore.getState().actorBusy).toEqual({});
      expect(useUIStore.getState().busy).toBe("group-operation");
      await act(async () => root.render(<Probe groupId="g1" />));
      await act(async () => {
        const rerun = actions.toggleActorEnabled(a);
        expect(start).toHaveBeenCalledTimes(4);
        expect(start).toHaveBeenLastCalledWith("g1", "a");
        replies[3]();
        await rerun;
      });
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.restoreAllMocks();
      useGroupStore.setState(original);
      useUIStore.setState({ actorBusy: {}, busy: "" });
    }
  });

  it("does not invalidate another Group's terminal when a pending restart finishes", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const original = useGroupStore.getState();
    useGroupStore.setState({
      refreshActors: vi.fn().mockResolvedValue(undefined),
      refreshGroups: vi.fn().mockResolvedValue(undefined),
    });
    let finish: () => void;
    vi.spyOn(api, "restartActor").mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ ok: true, result: {} } as Awaited<ReturnType<typeof api.restartActor>>);
        }),
    );
    let actions: ReturnType<typeof useActorActions>;
    function Probe({ groupId }: { groupId: string }) {
      actions = useActorActions(groupId);
      return null;
    }
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    let pending: Promise<void>;
    try {
      await act(async () => root.render(<Probe groupId="g1" />));
      await act(async () => {
        pending = actions.relaunchActor({ id: "a", running: true } as Actor);
      });
      await act(async () => root.render(<Probe groupId="g2" />));
      await act(async () => {
        finish();
        await pending;
      });
      expect(actions!.getTermEpoch("a")).toBe(0);
      await act(async () => root.render(<Probe groupId="g1" />));
      expect(actions!.getTermEpoch("a")).toBe(1);
      expect(useUIStore.getState().actorBusy).toEqual({});
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.restoreAllMocks();
      useGroupStore.setState(original);
    }
  });

  for (const nextView of ["same-actor-other-group", "other-actor-same-group", "unchanged"]) {
    it(`finishes Actor removal without replacing a newer selection: ${nextView}`, async () => {
      Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
      const original = useGroupStore.getState();
      const originalUI = useUIStore.getState();
      const loadGroup = vi.fn().mockResolvedValue(undefined);
      const refreshActors = vi.fn().mockResolvedValue(undefined);
      useGroupStore.setState({
        selectedGroupId: "g1",
        loadGroup,
        refreshActors,
        refreshGroups: vi.fn().mockResolvedValue(undefined),
        clearStreamingEventsForActor: vi.fn(),
      });
      useUIStore.setState({ activeTab: "a", actorBusy: {} });
      vi.stubGlobal(
        "confirm",
        vi.fn(() => true),
      );
      let finish!: () => void;
      vi.spyOn(api, "removeActor").mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = () =>
              resolve({ ok: true, result: {} } as Awaited<ReturnType<typeof api.removeActor>>);
          }),
      );
      let actions!: ReturnType<typeof useActorActions>;
      function Probe() {
        actions = useActorActions("g1");
        return null;
      }
      const host = document.createElement("div");
      const root = createRoot(host);
      let pending!: Promise<void>;
      try {
        await act(async () => root.render(<Probe />));
        await act(async () => {
          pending = actions.removeActor({ id: "a" } as Actor, "a");
        });
        if (nextView === "same-actor-other-group")
          useGroupStore.setState({ selectedGroupId: "g2" });
        if (nextView === "other-actor-same-group") useUIStore.setState({ activeTab: "b" });
        await act(async () => {
          finish();
          await pending;
        });
        expect(useUIStore.getState().activeTab).toBe(
          nextView === "unchanged" ? "chat" : nextView === "other-actor-same-group" ? "b" : "a",
        );
        if (nextView === "same-actor-other-group") expect(loadGroup).not.toHaveBeenCalled();
        else expect(loadGroup).toHaveBeenCalledWith("g1");
        expect(refreshActors).toHaveBeenCalledWith("g1");
        expect(useUIStore.getState().actorBusy).toEqual({});
      } finally {
        await act(async () => root.unmount());
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        useGroupStore.setState(original);
        useUIStore.setState(originalUI);
      }
    });
  }

  it("does not let a late inbox response replace a newly opened inbox", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const originalInbox = useInboxStore.getState();
    const originalModal = useModalStore.getState();
    const replies: Array<(text: string) => void> = [];
    vi.spyOn(api, "fetchInbox").mockImplementation(
      () =>
        new Promise((resolve) => {
          replies.push((text) =>
            resolve({ ok: true, result: { messages: [{ id: text } as LedgerEvent] } } as Awaited<
              ReturnType<typeof api.fetchInbox>
            >),
          );
        }),
    );
    let actions!: ReturnType<typeof useActorActions>;
    function Probe() {
      actions = useActorActions("g1");
      return null;
    }
    const host = document.createElement("div");
    const root = createRoot(host);
    const pending: Promise<void>[] = [];
    try {
      await act(async () => root.render(<Probe />));
      await act(async () => {
        pending.push(actions.openActorInbox({ id: "a" } as Actor));
      });
      useModalStore.getState().closeModal("inbox");
      await act(async () => {
        pending.push(actions.openActorInbox({ id: "b" } as Actor));
      });
      await act(async () => {
        replies[1]("new");
        await pending[1];
      });
      await act(async () => {
        replies[0]("old");
        await pending[0];
      });
      expect(useInboxStore.getState().inboxMessages.map((m) => m.id)).toEqual(["new"]);
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
      useInboxStore.setState(originalInbox);
      useModalStore.setState(originalModal);
    }
  });

  it.each([
    [
      "en",
      'Remove "Native fixture" from this Group? Its unfinished tasks will be unassigned, its unanswered requests in this Group closed, and its collaboration state will not be transferred. Resolve outstanding work first. The native application and session will not be stopped.',
    ],
    [
      "zh",
      "从本工作组移除“Native fixture”？其未完成任务会解除指派，在本组没得到回答的请求会被关闭，协作状态不会转移，请先处理未结事项。原生应用或会话不会停止。",
    ],
    [
      "ja",
      "「Native fixture」をこのグループから削除しますか？未完了タスクの担当は解除され、このグループでの未回答のリクエストは閉じられ、作業状態は引き継がれません。先に未処理の作業を済ませてください。元のアプリやセッションは停止しません。",
    ],
  ])(
    "confirms non-terminating native membership removal and respects cancellation in %s",
    async (language, message) => {
      Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
      await i18nReady;
      const originalLanguage = i18n.language;
      await i18n.changeLanguage(language);
      const originalGroup = useGroupStore.getState();
      const originalUI = useUIStore.getState();
      const refreshActors = vi.fn().mockResolvedValue(undefined);
      const clearStreamingEventsForActor = vi.fn();
      useGroupStore.setState({
        selectedGroupId: "g_native",
        refreshActors,
        refreshGroups: vi.fn().mockResolvedValue(undefined),
        loadGroup: vi.fn().mockResolvedValue(undefined),
        clearStreamingEventsForActor,
      });
      useUIStore.setState({ activeTab: "native", actorBusy: {} });
      const confirm = vi.fn().mockReturnValue(false);
      vi.stubGlobal("confirm", confirm);
      const remove = vi
        .spyOn(api, "removeActor")
        .mockResolvedValue({ ok: true, result: {} } as Awaited<ReturnType<typeof api.removeActor>>);
      const start = vi
        .spyOn(api, "startActor")
        .mockResolvedValue({ ok: true, result: {} } as Awaited<ReturnType<typeof api.startActor>>);
      const stop = vi
        .spyOn(api, "stopActor")
        .mockResolvedValue({ ok: true, result: {} } as Awaited<ReturnType<typeof api.stopActor>>);
      const restart = vi
        .spyOn(api, "restartActor")
        .mockResolvedValue({ ok: true, result: {} } as Awaited<
          ReturnType<typeof api.restartActor>
        >);
      let actions!: ReturnType<typeof useActorActions>;
      function Probe() {
        actions = useActorActions("g_native");
        return null;
      }
      const host = document.createElement("div");
      const root = createRoot(host);
      const actor: Actor = {
        id: "native",
        title: "Native fixture",
        external_session_id: "codex:fixture",
        enabled: true,
        running: true,
      };
      try {
        await act(async () => root.render(<Probe />));
        await act(async () => actions.removeActor(actor, actor.id));
        expect(confirm).toHaveBeenLastCalledWith(message);
        expect(remove).not.toHaveBeenCalled();
        expect(refreshActors).not.toHaveBeenCalled();
        expect(useUIStore.getState().activeTab).toBe("native");
        confirm.mockReturnValue(true);
        await act(async () => actions.removeActor(actor, actor.id));
        expect(remove).toHaveBeenCalledExactlyOnceWith("g_native", "native");
        expect(clearStreamingEventsForActor).toHaveBeenCalledExactlyOnceWith("native", "g_native");
        expect(refreshActors).toHaveBeenCalledExactlyOnceWith("g_native");
        expect(start).not.toHaveBeenCalled();
        expect(stop).not.toHaveBeenCalled();
        expect(restart).not.toHaveBeenCalled();
        expect(useUIStore.getState().actorBusy).toEqual({});
      } finally {
        await act(async () => root.unmount());
        host.remove();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        useGroupStore.setState(originalGroup);
        useUIStore.setState(originalUI);
        await i18n.changeLanguage(originalLanguage);
      }
    },
  );
});
