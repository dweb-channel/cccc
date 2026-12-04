// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Actor, ActorAvatarBadge } from "../../types";
import { useModalStore, useUIStore } from "../../stores";

const mocks = vi.hoisted(() => ({
  env: vi.fn(),
  status: vi.fn(),
  native: vi.fn(),
  setBadge: vi.fn(),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../services/api", () => ({
  fetchGrokActorState: (...a: unknown[]) => mocks.native(...a),
  fetchWebModelBrowserSurfaceSession: (...a: unknown[]) => mocks.status(...a),
  fetchActorPrivateEnvKeys: (...a: unknown[]) => mocks.env(...a),
  fetchActorProfilePrivateEnvKeys: (...a: unknown[]) => mocks.env(...a),
  setActorAvatarBadge: (...a: unknown[]) => mocks.setBadge(...a),
}));
vi.mock("../CapabilityPicker", () => ({ CapabilityPicker: () => <div>capability-picker</div> }));
vi.mock("../RolePresetPicker", () => ({ RolePresetPicker: () => <div>actor-preset</div> }));
vi.mock("../webModel/WebModelActorSetup", () => ({
  WebModelActorSetup: ({ onOpenSharedSettings }: { onOpenSharedSettings?: () => void }) => (
    <div>
      conversation-setup<button onClick={onOpenSharedSettings}>shared-settings</button>
    </div>
  ),
}));
vi.mock("../webModel/DotsActorPanel", () => ({
  DotsActorPanel: ({ onOpenSharedSettings }: { onOpenSharedSettings?: () => void }) => (
    <div>
      dots-event-setup<button onClick={onOpenSharedSettings}>dots-shared-settings</button>
    </div>
  ),
}));
vi.mock("./ModalFrame", () => ({
  ModalFrame: ({
    children,
    footerActions,
    isOpen,
  }: {
    children: ReactNode;
    footerActions: ReactNode;
    isOpen?: boolean;
  }) => (
    <div data-visible={isOpen}>
      {children}
      {footerActions}
    </div>
  ),
}));
vi.mock("./ActorSecretManager", () => ({ ActorSecretManager: () => <div>env-editor</div> }));
vi.mock("../ActorAvatarField", () => ({
  ActorAvatarField: ({
    onDraftBadgeChange,
  }: {
    onDraftBadgeChange?: (badge: ActorAvatarBadge | null, invalid: boolean) => void;
  }) => (
    <div>
      <button
        type="button"
        onClick={() => onDraftBadgeChange?.({ text: "Cu", color: "teal" }, false)}
      >
        fixture pending badge
      </button>
      <button type="button" onClick={() => onDraftBadgeChange?.(null, true)}>
        fixture invalid badge
      </button>
      <button type="button" onClick={() => onDraftBadgeChange?.(null, false)}>
        fixture nothing pending
      </button>
    </div>
  ),
}));

import { ActorConfigModal, type EditActorConfigProps } from "./ActorConfigModal";

const baseProps = (overrides: Partial<EditActorConfigProps> = {}): EditActorConfigProps => ({
  mode: "edit",
  isOpen: true,
  isDark: false,
  busy: "",
  groupId: "g_fixture",
  actorId: "iron-1",
  isRunning: false,
  savedRuntime: "codex",
  runtimes: [],
  runtime: "codex",
  onChangeRuntime: vi.fn(),
  command: "codex",
  onChangeCommand: vi.fn(),
  title: "Fe",
  onChangeTitle: vi.fn(),
  actorNotes: "",
  onChangeActorNotes: vi.fn(),
  capabilityAutoloadText: "",
  onChangeCapabilityAutoloadText: vi.fn(),
  actorProfiles: [],
  actorProfilesBusy: false,
  onSaveAsProfile: vi.fn(),
  onSave: vi.fn().mockResolvedValue(undefined),
  onSaveAndRestart: vi.fn().mockResolvedValue(undefined),
  onAvatarChanged: vi.fn().mockResolvedValue(true),
  onCancel: vi.fn(),
  ...overrides,
});

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  useModalStore.getState().closeModal("settings");
  mocks.env.mockResolvedValue({ ok: true, result: { keys: [] } });
  mocks.setBadge.mockResolvedValue({
    ok: true,
    result: { actor: { id: "iron-1", avatar_badge: { text: "Cu", color: "teal" } } },
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const buttons = (label: string) =>
  [...host.querySelectorAll("button")].filter((b) => b.textContent === label);

describe("Make Foreman in the Agent editor", () => {
  const savedActor = { id: "iron-1", runtime: "codex", role: "peer" } as Actor;
  const props = (overrides: Partial<EditActorConfigProps> = {}) =>
    baseProps({
      groupRole: "peer",
      savedActor,
      onSetForeman: vi.fn().mockResolvedValue(undefined),
      ...overrides,
    });
  const key = () => host.querySelector<HTMLButtonElement>("[data-set-foreman]");

  it("shows the daemon's refusal", async () => {
    const p = props({
      onSetForeman: vi
        .fn()
        .mockRejectedValue(new Error("Stop the Group first (group_not_stopped).")),
    });
    await act(async () => root.render(<ActorConfigModal {...p} />));
    await act(async () => key()!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "Stop the Group first (group_not_stopped).",
    );
  });
});

describe("DeepSeek connection in the Agent editor", () => {
  it("saves a new key trimmed and a removed model through the dialog's own save", async () => {
    mocks.env.mockResolvedValue({
      ok: true,
      result: { keys: ["DEEPSEEK_API_KEY", "DEEPSEEK_MODEL"] },
    });
    const previous = useUIStore.getState();
    useUIStore.setState({ isWebAdmin: true, webReadOnly: false });
    const p = baseProps({
      actorId: "deepseek",
      savedRuntime: "deepseek",
      runtime: "deepseek",
      command: "dsh-acp-demo",
      title: "DeepSeek",
    });
    try {
      await act(async () => root.render(<ActorConfigModal {...p} />));
      const key = host.querySelector<HTMLInputElement>('input[aria-label="deepseek.apiKey"]')!;
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      await act(async () => {
        setValue.call(key, "  sk-new-fixture\n");
        key.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => buttons("deepseek.useDefault")[1].click());
      await act(async () => buttons("saveAndRestart").at(-1)!.click());
      expect(p.onSaveAndRestart).toHaveBeenCalledOnce();
      const [payload] = vi.mocked(p.onSaveAndRestart).mock.calls[0];
      expect(payload).toEqual(
        expect.objectContaining({
          setVars: { DEEPSEEK_API_KEY: "sk-new-fixture" },
          unsetKeys: ["DEEPSEEK_MODEL"],
          clear: false,
        }),
      );
      expect(JSON.stringify(payload).match(/sk-new-fixture/g)).toHaveLength(1);
      expect(p.onSave).not.toHaveBeenCalled();
    } finally {
      useUIStore.setState(previous, true);
    }
  });
});

describe("Unapplied initials in the Agent editor", () => {
  const button = (label: string) => buttons(label)[0];

  it("applies unapplied initials on Save, then closes", async () => {
    const p = baseProps();
    await act(async () => root.render(<ActorConfigModal {...p} />));
    await act(async () => button("fixture pending badge")!.click());
    expect(button("saveAndRestart")).toBeUndefined();
    await act(async () => button("common:save")!.click());
    expect(mocks.setBadge).toHaveBeenCalledWith("g_fixture", "iron-1", {
      initials: "Cu",
      color: "teal",
    });
    expect(p.onAvatarChanged).toHaveBeenCalledOnce();
    expect(p.onSave).not.toHaveBeenCalled();
    expect(p.onCancel).toHaveBeenCalledOnce();
  });

  it("asks for Apply before saving other changes, so nothing is written ahead of a confirmation", async () => {
    const p = baseProps();
    await act(async () => root.render(<ActorConfigModal {...p} />));
    await act(async () => root.render(<ActorConfigModal {...p} title="Fe 2" />));
    await act(async () => button("fixture pending badge")!.click());
    for (const label of ["saveAndRestart", "common:save"]) {
      await act(async () => button(label)!.click());
      expect(host.querySelector('[role="alert"]')?.textContent).toBe("avatarDraftIncomplete");
    }
    expect(mocks.setBadge).not.toHaveBeenCalled();
    expect(p.onSaveAndRestart).not.toHaveBeenCalled();
    expect(p.onSave).not.toHaveBeenCalled();
    expect(p.onCancel).not.toHaveBeenCalled();

    await act(async () => button("fixture invalid badge")!.click());
    await act(async () => button("common:save")!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("avatarInvalidInitials");
    expect(mocks.setBadge).not.toHaveBeenCalled();

    await act(async () => button("fixture nothing pending")!.click());
    await act(async () => button("saveAndRestart")!.click());
    expect(p.onSaveAndRestart).toHaveBeenCalledOnce();
    expect(mocks.setBadge).not.toHaveBeenCalled();
  });

  it("keeps the dialog open when applying the initials fails", async () => {
    mocks.setBadge.mockResolvedValue({ ok: false, error: { code: "x", message: "boom" } });
    const p = baseProps();
    await act(async () => root.render(<ActorConfigModal {...p} />));
    await act(async () => button("fixture pending badge")!.click());
    await act(async () => button("common:save")!.click());
    expect(mocks.setBadge).toHaveBeenCalledOnce();
    expect(p.onCancel).not.toHaveBeenCalled();
  });
});
