// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";
import * as api from "../../services/api";
import * as switchState from "../../features/runtimeSwitch/runtimeSwitchState";
import { useGroupStore, useModalStore, useUIStore } from "../../stores";
import i18n, { i18nReady } from "../../i18n";
import type { Actor } from "../../types";
import { useAppModalActorActions } from "./useAppModalActorActions";

describe("useAppModalActorActions confirmation", () => {
  it("preserves the result and confirmation state of each save path", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("confirm", () => true);
    await i18nReady;
    const originalGroup = useGroupStore.getState();
    const originalUI = useUIStore.getState();
    const originalModal = useModalStore.getState();
    const root = createRoot(document.createElement("div"));
    const translate = i18n.getFixedT("en", ["actors", "chat", "modals"]);
    try {
      vi.spyOn(api, "fetchGroupPrompts").mockResolvedValue({
        ok: true,
        result: {
          help: { kind: "help", source: "builtin", filename: "help.md", content: "" },
          preamble: { kind: "preamble", source: "builtin", filename: "preamble.md", content: "" },
        },
      });
      for (const waitingAt of [
        "update",
        "restart",
        "save_only",
        "rollback_failure",
        "ordinary_success",
        "ordinary_failure",
      ] as const) {
        vi.clearAllMocks();
        const waiting = !waitingAt.startsWith("ordinary");
        const failed = waitingAt.startsWith("rollback") || waitingAt === "ordinary_failure";
        const actor: Actor = {
          id: "claude",
          title: "Claude",
          runtime: "claude",
          command: ["claude"],
          running: true,
          runtime_confirmation_required: waitingAt === "update" || waitingAt === "save_only",
        };
        useGroupStore.setState({
          selectedGroupId: "g",
          actors: [actor],
          groups: [{ group_id: "g" }],
        });
        useUIStore.setState({ activeTab: "chat", busy: "", notice: null });
        useModalStore.getState().setEditingActor(actor);
        vi.spyOn(api, "fetchActors").mockResolvedValue({
          ok: true,
          result: {
            actors: [{ ...actor, title: "Updated Claude", runtime_confirmation_required: waiting }],
          },
        });
        const update = vi
          .spyOn(api, "updateActor")
          .mockResolvedValue(
            failed
              ? {
                  ok: false,
                  error: { code: "rollback_failed", message: "Fixture persistence failure" },
                }
              : {
                  ok: true,
                  result: {
                    runtime_confirmation_required:
                      waitingAt === "update" || waitingAt === "save_only",
                  },
                },
          );
        const restart = vi
          .spyOn(api, "restartActor")
          .mockResolvedValue({ ok: true, result: { runtime_confirmation_required: waiting } });
        const setEditingActor = vi.fn(useModalStore.getState().setEditingActor);
        const args: Parameters<typeof useAppModalActorActions>[0] = {
          selectedGroupId: "g",
          actors: [actor],
          runtimes: [],
          runtimeDetectionStatus: "ready",
          busy: "",
          setBusy: useUIStore.getState().setBusy,
          showError: vi.fn(),
          showNotice: vi.fn(),
          addActorModalOpen: false,
          editingActor: actor,
          setEditingActor,
          closeModal: vi.fn(),
          refreshActors: useGroupStore.getState().refreshActors,
          editActorRuntime: "claude",
          editActorCommand: "claude --new-setting",
          editActorTitle: "Updated Claude",
          editActorNotes: "",
          editActorCapabilityAutoloadText: "",
          setEditActorNotes: vi.fn(),
          newActorId: "",
          newActorRole: "peer",
          newActorRuntime: "claude",
          newActorCommand: "claude",
          newActorUseDefaultCommand: true,
          newActorSecretsSetText: "",
          newActorCapabilityAutoloadText: "",
          newActorNotes: "",
          newActorUseProfile: false,
          newActorProfileId: "",
          setAddActorError: vi.fn(),
          resetAddActorForm: vi.fn(),
          t: translate,
        };
        let actions: ReturnType<typeof useAppModalActorActions>;
        function Probe() {
          actions = useAppModalActorActions(args);
          return null;
        }
        await act(async () => root.render(<Probe />));
        let failure: unknown;
        await act(async () => {
          try {
            const save =
              waitingAt === "save_only"
                ? actions.handleSaveEditActorOnly
                : actions.handleSaveEditActorAndRestart;
            await save({
              mode: "custom",
              setVars: {},
              unsetKeys: [],
              clear: false,
              capabilityAutoload: [],
            });
          } catch (error) {
            failure = error;
          }
        });
        expect(update, waitingAt).toHaveBeenCalledOnce();
        if (failed || waitingAt === "save_only") expect(restart).not.toHaveBeenCalled();
        else expect(restart).toHaveBeenCalledExactlyOnceWith("g", "claude");
        if (failed) {
          expect(failure).toEqual(new Error("rollback_failed: Fixture persistence failure"));
          expect(setEditingActor).not.toHaveBeenCalled();
          expect(useUIStore.getState().activeTab).toBe("chat");
          expect(useUIStore.getState().notice).toBeNull();
        } else {
          expect(failure).toBeUndefined();
          expect(setEditingActor).toHaveBeenLastCalledWith(null);
          expect(useUIStore.getState().activeTab).toBe(waiting ? actor.id : "chat");
          if (waitingAt === "save_only")
            expect(useUIStore.getState().notice?.message).toContain("Saved for the next start");
          else expect(useUIStore.getState().notice).toBeNull();
        }
        expect(args.showError).not.toHaveBeenCalled();
        expect(useUIStore.getState().busy).toBe("");
        await act(async () => root.render(null));
        useUIStore.getState().dismissNotice();
      }
    } finally {
      await act(async () => root.unmount());
      useUIStore.getState().dismissNotice();
      useGroupStore.setState(originalGroup, true);
      useUIStore.setState(originalUI, true);
      useModalStore.setState(originalModal, true);
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });
});

describe("useAppModalActorActions runtimeSwitch", () => {
  it("switches a managed provider without first mutating or restarting the old configuration", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    await i18nReady;
    const originalGroup = useGroupStore.getState();
    const originalUI = useUIStore.getState();
    const originalModal = useModalStore.getState();
    const actor: Actor = {
      id: "worker",
      generation: "generation-1",
      updated_at: "2026-01-01T00:00:00Z",
      title: "Worker",
      runtime: "codex",
      command: ["codex"],
      enabled: true,
    };
    useGroupStore.setState({ selectedGroupId: "g", actors: [actor], groups: [{ group_id: "g" }] });
    useUIStore.setState({ activeTab: "chat", busy: "", notice: null });
    useModalStore.getState().setEditingActor(actor);
    vi.spyOn(api, "fetchGroupPrompts").mockResolvedValue({
      ok: true,
      result: {
        help: { kind: "help", source: "builtin", filename: "help.md", content: "" },
        preamble: { kind: "preamble", source: "builtin", filename: "preamble.md", content: "" },
      },
    });
    const update = vi.spyOn(api, "updateActor");
    const restart = vi.spyOn(api, "restartActor");
    vi.spyOn(switchState, "refreshRuntimeSwitchGroup").mockResolvedValue(undefined);
    const switchRuntime = vi
      .spyOn(api, "switchActorRuntime")
      .mockResolvedValue({
        ok: true,
        result: {
          group_id: "g",
          actor_id: "worker",
          op_id: "op-1",
          switched: true,
          from: { kind: "managed", runtime: "codex" },
          to: { kind: "managed", runtime: "claude" },
          completion: "done",
          start: "started",
        },
      });
    const args: Parameters<typeof useAppModalActorActions>[0] = {
      selectedGroupId: "g",
      actors: [actor],
      runtimes: [],
      runtimeDetectionStatus: "ready",
      busy: "",
      setBusy: useUIStore.getState().setBusy,
      showError: vi.fn(),
      showNotice: vi.fn(),
      addActorModalOpen: false,
      editingActor: actor,
      setEditingActor: vi.fn(),
      closeModal: vi.fn(),
      refreshActors: vi.fn().mockResolvedValue(undefined),
      editActorRuntime: "claude",
      editActorCommand: "claude",
      editActorTitle: "Worker",
      editActorNotes: "",
      editActorCapabilityAutoloadText: "",
      setEditActorNotes: vi.fn(),
      newActorId: "",
      newActorRole: "peer",
      newActorRuntime: "codex",
      newActorCommand: "codex",
      newActorUseDefaultCommand: true,
      newActorSecretsSetText: "",
      newActorCapabilityAutoloadText: "",
      newActorNotes: "",
      newActorUseProfile: false,
      newActorProfileId: "",
      setAddActorError: vi.fn(),
      resetAddActorForm: vi.fn(),
      t: i18n.getFixedT("en", ["actors", "chat", "modals"]),
    };
    let actions: ReturnType<typeof useAppModalActorActions>;
    function Probe() {
      actions = useAppModalActorActions(args);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    const switchPayload = {
      mode: "custom" as const,
      setVars: {},
      unsetKeys: [],
      clear: false,
      capabilityAutoload: [],
      runtimeSwitch: { start: true },
    };
    try {
      await act(async () => root.render(<Probe />));
      await act(async () => actions.handleSaveEditActorAndRestart(switchPayload));
      expect(switchRuntime).toHaveBeenCalledOnce();
      expect(switchRuntime).toHaveBeenCalledWith(
        "g",
        "worker",
        expect.objectContaining({
          expected_actor_generation: "generation-1",
          expected_actor_updated_at: "2026-01-01T00:00:00Z",
          target: expect.objectContaining({
            kind: "managed",
            patch: expect.objectContaining({ runtime: "claude" }),
          }),
        }),
      );
      expect(update).not.toHaveBeenCalled();
      expect(restart).not.toHaveBeenCalled();

      args.editActorRuntime = "vibe";
      for (const [command, expected] of [
        ["vibe --auto-approve", ""],
        ["/opt/vibe --auto-approve", "/opt/vibe --auto-approve"],
      ]) {
        args.editActorCommand = command;
        await act(async () => root.render(<Probe />));
        await act(async () =>
          actions.handleSaveEditActorAndRestart({ ...switchPayload, runtimeMode: "default" }),
        );
        expect(switchRuntime.mock.lastCall?.[2].target).toMatchObject({
          kind: "managed",
          patch: { runtime: "vibe", runtime_mode: "default", command: expected },
        });
      }

      args.editActorRuntime = "grok_web_model";
      await act(async () => root.render(<Probe />));
      const grokResult = {
        group_id: "g",
        actor_id: "worker",
        op_id: "op-grok",
        switched: true as const,
        from: { kind: "managed" as const, runtime: "codex" },
        to: { kind: "managed" as const, runtime: "grok_web_model" },
        completion: "done" as const,
        start: "started" as const,
      };
      const bind = vi
        .spyOn(api, "bindGrokBot")
        .mockResolvedValue({ ok: true, result: {} } as never);
      const botUrl = "https://grok.com/bot/1373170d-9cf2-408c-b597-e243e5884f4a";
      const grokPayload = {
        mode: "custom" as const,
        setVars: {},
        unsetKeys: [],
        clear: false,
        capabilityAutoload: [],
        grokBotUrl: `${botUrl}?fixture=discard#fragment`,
        runtimeSwitch: { start: true },
      };
      switchRuntime.mockResolvedValueOnce({ ok: true, result: grokResult });
      await act(async () => actions.handleSaveEditActorAndRestart(grokPayload));
      expect(bind).toHaveBeenCalledExactlyOnceWith("g", "worker", botUrl);
      expect(switchRuntime.mock.invocationCallOrder.at(-1)).toBeLessThan(
        bind.mock.invocationCallOrder[0],
      );

      bind.mockResolvedValueOnce({ ok: false, error: { code: "network_error", message: "lost" } });
      switchRuntime.mockResolvedValueOnce({ ok: true, result: grokResult });
      await act(async () => actions.handleSaveEditActorAndRestart(grokPayload));
      expect(args.showNotice).toHaveBeenLastCalledWith(
        expect.objectContaining({
          message: expect.stringContaining(`The Bot address is not confirmed: ${botUrl}`),
          actionLabel: "Set up connection",
        }),
      );
      expect(vi.mocked(args.showNotice).mock.lastCall![0].message).not.toContain("fixture=discard");

      bind.mockClear();
      const pendingResult = {
        ...grokResult,
        completion: "pending" as const,
        start: "held" as const,
      };
      switchRuntime.mockResolvedValueOnce({ ok: true, result: pendingResult });
      await act(async () => actions.handleSaveEditActorAndRestart(grokPayload));
      expect(bind).not.toHaveBeenCalled();
      expect(args.showNotice).toHaveBeenLastCalledWith(
        expect.objectContaining({
          message: expect.stringContaining(botUrl),
          actionLabel: "Set up connection",
        }),
      );

      const stop = vi.spyOn(api, "stopActor");
      update.mockResolvedValueOnce({
        ok: true,
        result: { actor: { ...actor, runtime: "grok_web_model" } },
      } as never);
      bind.mockResolvedValueOnce({ ok: true, result: {} } as never);
      await act(async () =>
        actions.handleSaveEditActorOnly({ ...grokPayload, runtimeSwitch: undefined }),
      );
      expect(stop).not.toHaveBeenCalled();
      expect(update).toHaveBeenCalledOnce();
      expect(bind).toHaveBeenCalledExactlyOnceWith("g", "worker", grokPayload.grokBotUrl);

      update.mockResolvedValueOnce({
        ok: false,
        error: { code: "delivery_unresolved", message: "unfinished" },
      });
      await act(async () => {
        await expect(
          actions.handleSaveEditActorOnly({ ...grokPayload, runtimeSwitch: undefined }),
        ).rejects.toThrow("Wait for it to finish, or choose Save and restart");
      });
    } finally {
      await act(async () => root.unmount());
      useUIStore.getState().dismissNotice();
      useGroupStore.setState(originalGroup, true);
      useUIStore.setState(originalUI, true);
      useModalStore.setState(originalModal, true);
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });
});

describe("useAppModalActorActions deepseek", () => {
  it("creates a DeepSeek agent and its Profile with the connection only in private values", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "prompt",
      vi.fn(() => "DeepSeek fixture"),
    );
    await i18nReady;
    const originalGroup = useGroupStore.getState();
    const originalUI = useUIStore.getState();
    const originalModal = useModalStore.getState();
    useGroupStore.setState({ selectedGroupId: "g", actors: [], groups: [{ group_id: "g" }] });
    useUIStore.setState({ activeTab: "chat", busy: "", notice: null });
    const addActor = vi
      .spyOn(api, "addActor")
      .mockResolvedValue({
        ok: true,
        result: { actor: { id: "deepseek-1", runtime: "deepseek" } },
      } as never);
    const upsertProfile = vi
      .spyOn(api, "upsertActorProfile")
      .mockResolvedValue({
        ok: true,
        result: { profile: { id: "profile-1", name: "DeepSeek fixture", runtime: "deepseek" } },
      } as never);
    vi.spyOn(api, "listActorProfiles").mockResolvedValue({
      ok: true,
      result: { profiles: [] },
    } as never);
    const profileEnv = vi
      .spyOn(api, "updateActorProfilePrivateEnv")
      .mockResolvedValue({ ok: true, result: { keys: [] } } as never);
    const args: Parameters<typeof useAppModalActorActions>[0] = {
      selectedGroupId: "g",
      actors: [],
      runtimes: [],
      runtimeDetectionStatus: "ready",
      busy: "",
      setBusy: useUIStore.getState().setBusy,
      showError: vi.fn(),
      showNotice: vi.fn(),
      addActorModalOpen: true,
      editingActor: null,
      setEditingActor: vi.fn(),
      closeModal: vi.fn(),
      refreshActors: vi.fn().mockResolvedValue(undefined),
      editActorRuntime: "codex",
      editActorCommand: "",
      editActorTitle: "",
      editActorNotes: "",
      editActorCapabilityAutoloadText: "",
      setEditActorNotes: vi.fn(),
      newActorId: "deepseek-1",
      newActorRole: "peer",
      newActorRuntime: "deepseek",
      newActorCommand: "",
      newActorUseDefaultCommand: true,
      newActorSecretsSetText: "DEEPSEEK_MODEL=typed-model\nOTHER_FIXTURE=1",
      newActorCapabilityAutoloadText: "",
      newActorNotes: "",
      newActorUseProfile: false,
      newActorProfileId: "",
      setAddActorError: vi.fn(),
      resetAddActorForm: vi.fn(),
      t: i18n.getFixedT("en", ["actors", "chat", "modals"]),
    };
    const connection = {
      setVars: { DEEPSEEK_API_KEY: "sk-fixture", DEEPSEEK_BASE_URL: "https://gateway.example/v1" },
      unsetKeys: ["DEEPSEEK_MODEL"],
      clear: false,
    };
    const expected = {
      OTHER_FIXTURE: "1",
      DEEPSEEK_API_KEY: "sk-fixture",
      DEEPSEEK_BASE_URL: "https://gateway.example/v1",
    };
    let actions: ReturnType<typeof useAppModalActorActions>;
    function Probe() {
      actions = useAppModalActorActions(args);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    try {
      await act(async () => root.render(<Probe />));
      await act(async () => {
        await actions.handleAddActor(null, "default", "", connection);
      });
      expect(addActor).toHaveBeenCalledOnce();
      const [, , , runtime, command, envPrivate] = addActor.mock.calls[0];
      expect(runtime).toBe("deepseek");
      expect(command).toBe("");
      expect(envPrivate).toEqual(expected);

      await act(async () => {
        await actions.handleSaveNewActorAsProfile(connection, "default");
      });
      expect(upsertProfile).toHaveBeenCalledOnce();
      expect(JSON.stringify(upsertProfile.mock.calls[0])).not.toContain("sk-fixture");
      expect(profileEnv).toHaveBeenCalledWith("profile-1", expected, [], false);
    } finally {
      await act(async () => root.unmount());
      useGroupStore.setState(originalGroup, true);
      useUIStore.setState(originalUI, true);
      useModalStore.setState(originalModal, true);
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });
});
