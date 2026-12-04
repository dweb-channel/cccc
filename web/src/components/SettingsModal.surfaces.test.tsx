// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { SettingsModal } from "./SettingsModal";
import type WebModelConnectorsTab from "./modals/settings/WebModelConnectorsTab";
import type { MessagingTab } from "./modals/settings/MessagingTab";
import type { DeliveryTab } from "./modals/settings/DeliveryTab";
import type { TranscriptTab } from "./modals/settings/TranscriptTab";
import type { VoiceSettingsTab } from "./modals/settings/VoiceSettingsTab";
import { CodexVoiceSettingsPanel } from "../features/codexVoice/CodexVoiceSettingsPanel";
import type { GroupSettings } from "../types";
import { useModalStore } from "../stores";
import { writeSettingsLastLocation } from "./modals/settings/settingsLastLocation";
import * as api from "../services/api";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  allowed: true,
  signedIn: false,
  developerMode: false,
  observabilityOk: false,
  webModelsProps: null as ComponentProps<typeof WebModelConnectorsTab> | null,
  voiceProps: null as ComponentProps<typeof VoiceSettingsTab> | null,
  tabs: {
    messaging: null as ComponentProps<typeof MessagingTab> | null,
    delivery: null as ComponentProps<typeof DeliveryTab> | null,
    transcript: null as ComponentProps<typeof TranscriptTab> | null,
  },
}));

vi.mock("./modals/settings/NotificationsTab", () => ({
  NotificationsTab: () => <div>notification fixture</div>,
}));
vi.mock("./modals/settings/WebModelConnectorsTab", () => ({
  default: (props: ComponentProps<typeof WebModelConnectorsTab>) => {
    mocks.webModelsProps = props;
    return null;
  },
}));
vi.mock("./modals/settings/MessagingTab", () => ({
  MessagingTab: (props: ComponentProps<typeof MessagingTab>) => {
    mocks.tabs.messaging = props;
    return <button onClick={() => void props.onSave()}>Save messaging</button>;
  },
}));
vi.mock("./modals/settings/DeliveryTab", () => ({
  DeliveryTab: (props: ComponentProps<typeof DeliveryTab>) => {
    mocks.tabs.delivery = props;
    return <button onClick={() => void props.onSave()}>Save delivery</button>;
  },
}));
vi.mock("./modals/settings/TranscriptTab", () => ({
  TranscriptTab: (props: ComponentProps<typeof TranscriptTab>) => {
    mocks.tabs.transcript = props;
    return <button onClick={() => void props.onSaveTranscriptSettings()}>Save transcript</button>;
  },
}));
vi.mock("./modals/settings/VoiceSettingsTab", () => ({
  VoiceSettingsTab: (props: ComponentProps<typeof VoiceSettingsTab>) => {
    mocks.voiceProps = props;
    return (
      <CodexVoiceSettingsPanel
        active={props.isActive && props.section === "realtime"}
        analystRequest={props.analystRequest}
        controller={{} as never}
        analystSettings={{} as never}
        onAnalystSettingsActive={() => {}}
      />
    );
  },
}));
vi.mock("../features/codexVoice/useVoicePreferences", () => ({ useVoicePreferences: () => ({}) }));
vi.mock("../features/codexVoice/CodexVoiceAudioSettings", () => ({
  CodexVoiceAudioSettings: () => null,
}));
vi.mock("../features/codexVoice/CodexVoicePreferenceFields", () => ({
  CodexVoicePreferenceFields: () => null,
}));
vi.mock("../features/codexVoice/CodexVoiceAnalystSettings", () => ({
  CodexVoiceAnalystSettingsFields: () => <div>Analyst fields</div>,
}));
vi.mock("./modals/settings/AccountTab", () => ({
  AccountTab: ({
    isActive,
    returnToWebAccess,
  }: {
    isActive: boolean;
    returnToWebAccess: boolean;
  }) => <div data-account-active={isActive} data-return-web-access={returnToWebAccess} />,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en", resolvedLanguage: "en" },
  }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));
vi.mock("../services/api/base", () => ({ apiJson: mocks.request }));
vi.mock("../services/api", async (original) => ({
  ...(await original<typeof import("../services/api")>()),
  fetchWebAccessSession: vi.fn(async () => ({
    ok: true,
    result: {
      web_access_session: {
        login_active: true,
        can_access_global_settings: mocks.allowed,
        current_browser_signed_in: mocks.signedIn,
      },
    },
  })),
  fetchObservability: vi.fn(async () =>
    mocks.observabilityOk
      ? { ok: true, result: { observability: { developer_mode: mocks.developerMode } } }
      : { ok: false, error: { code: "fixture", message: "Unavailable" } },
  ),
  fetchActors: vi.fn(async () => ({ ok: true, result: { actors: [] } })),
  fetchIMStatus: vi.fn(async () => ({ ok: true, result: {} })),
  fetchIMConfig: vi.fn(async () => ({ ok: true, result: { im: null } })),
  fetchGroupPrompts: vi.fn(async () => ({
    ok: true,
    result: {
      preamble: {
        kind: "preamble",
        content: "Preamble",
        filename: "preamble.md",
        source: "home",
        path: "/fixture/preamble.md",
      },
      help: {
        kind: "help",
        content: "Help",
        filename: "help.md",
        source: "home",
        path: "/fixture/help.md",
      },
    },
  })),
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  mocks.allowed = true;
  mocks.signedIn = false;
  mocks.developerMode = false;
  mocks.observabilityOk = false;
  mocks.webModelsProps = null;
  mocks.voiceProps = null;
  mocks.tabs.messaging = null;
  mocks.tabs.delivery = null;
  mocks.tabs.transcript = null;
  mocks.request
    .mockReset()
    .mockResolvedValue({
      ok: false,
      error: { code: "fixture", message: "Unavailable in fixture" },
    });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.localStorage.clear();
  useModalStore.setState({ settingsTarget: null });
  vi.unstubAllGlobals();
});

async function renderSettings(props: Partial<ComponentProps<typeof SettingsModal>> = {}) {
  await act(async () =>
    root.render(
      <SettingsModal
        codexVoice={{} as import("../features/codexVoice/useCodexVoiceShell").CodexVoiceShellState}
        isOpen
        onClose={() => {}}
        settings={null}
        onUpdateSettings={async () => {}}
        busy={false}
        isDark={false}
        {...props}
      />,
    ),
  );
}

describe("SettingsModal notifications", () => {
  beforeEach(() => {
    writeSettingsLastLocation({
      scope: "global",
      groupTab: "guidance",
      globalTab: "notifications",
    });
  });

  it("does not expose notifications until writable web mode is confirmed", async () => {
    await renderSettings({ notificationsAllowed: false });
    expect(host.textContent).not.toContain("tabs.notifications");
    expect(host.textContent).not.toContain("notification fixture");
    await renderSettings({ notificationsAllowed: true });
    expect(host.textContent).toContain("tabs.notifications");
  });

  it("makes notification settings available to signed-in users without admin rights", async () => {
    mocks.allowed = false;
    mocks.signedIn = true;
    await renderSettings({ notificationsAllowed: true });
    expect(host.textContent).toContain("tabs.notifications");
    expect(host.textContent).not.toContain("tabs.webAccess");
  });
});

describe("SettingsModal webModel routing", () => {
  beforeEach(() => {
    mocks.observabilityOk = true;
  });

  it.each(["login", "connector"] as const)(
    "carries the explicit %s destination into shared settings",
    async (section) => {
      useModalStore
        .getState()
        .openSettingsTarget({
          scope: "global",
          tab: "webModels",
          webModelProvider: "chatgpt_web",
          webModelSection: section,
        });
      await renderSettings({ groupId: "g1" });
      await vi.waitFor(() => expect(mocks.webModelsProps?.focusTarget?.section).toBe(section));
      expect(mocks.webModelsProps?.provider).toBe("chatgpt_web");
    },
  );
});

describe("SettingsModal drafts and save continuity", () => {
  const settings: GroupSettings = {
    default_send_to: "foreman",
    mail_notice_after_seconds: 1800,
    mail_notice_idle_after_seconds: 60,
    reply_notice_after_seconds: 900,
    terminal_transcript_visibility: "foreman",
  };
  const save = vi.fn<(patch: Partial<GroupSettings>) => Promise<boolean>>();

  beforeEach(() => {
    save.mockReset().mockResolvedValue(true);
    writeSettingsLastLocation({ scope: "group", groupTab: "messaging", globalTab: "account" });
  });

  const renderDrafts = async (value = settings, groupId = "g1") => {
    await renderSettings({ settings: value, onUpdateSettings: save, groupId });
    await vi.waitFor(() => expect(host.textContent).toContain("Save messaging"));
  };

  it("keeps dirty fields through refresh while accepting changes to clean fields", async () => {
    await renderDrafts();
    await act(async () => mocks.tabs.messaging!.setDefaultSendTo("broadcast"));
    await renderDrafts({
      ...settings,
      mail_notice_after_seconds: 300,
      mail_notice_idle_after_seconds: 45,
    });
    expect(mocks.tabs.messaging!.defaultSendTo).toBe("broadcast");
    await act(async () =>
      useModalStore.getState().openSettingsTarget({ scope: "group", tab: "delivery" }),
    );
    await vi.waitFor(() => expect(host.textContent).toContain("Save delivery"));
    expect(mocks.tabs.delivery!.mailNoticeAfterSeconds).toBe(300);
    expect(mocks.tabs.delivery!.mailNoticeIdleAfterSeconds).toBe(45);
    await act(async () => mocks.tabs.delivery!.onSave());
    expect(save).toHaveBeenCalledWith({
      mail_notice_after_seconds: 300,
      mail_notice_idle_after_seconds: 45,
      reply_notice_after_seconds: 900,
    });
    await act(async () =>
      useModalStore.getState().openSettingsTarget({ scope: "group", tab: "messaging" }),
    );
    await vi.waitFor(() => expect(host.textContent).toContain("Save messaging"));
    expect(mocks.tabs.messaging!.defaultSendTo).toBe("broadcast");
    await renderDrafts(settings, "g2");
    expect(mocks.tabs.messaging!.defaultSendTo).toBe("foreman");
  });

  it("reports confirmed save and failure locally without moving focus or losing the draft", async () => {
    await renderDrafts();
    await act(async () => mocks.tabs.messaging!.setDefaultSendTo("broadcast"));
    const button = host.querySelector<HTMLButtonElement>("button:last-child")!;
    button.focus();
    await act(async () => mocks.tabs.messaging!.onSave());
    expect(host.querySelector('[role="status"]')?.textContent).toBe("saveFeedback.saved");
    expect(document.activeElement).toBe(button);
    save.mockResolvedValueOnce(false);
    await act(async () => mocks.tabs.messaging!.onSave());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("saveFeedback.failed");
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(mocks.tabs.messaging!.defaultSendTo).toBe("broadcast");
  });

  it("saves only transcript visibility while keeping another tab's draft", async () => {
    await renderDrafts();
    await act(async () => mocks.tabs.messaging!.setDefaultSendTo("broadcast"));
    await act(async () =>
      useModalStore.getState().openSettingsTarget({ scope: "group", tab: "transcript" }),
    );
    await vi.waitFor(() => expect(host.textContent).toContain("Save transcript"));
    await act(async () => mocks.tabs.transcript!.setTerminalVisibility("all"));
    await act(async () => mocks.tabs.transcript!.onSaveTranscriptSettings());
    expect(save).toHaveBeenCalledWith({ terminal_transcript_visibility: "all" });
    await act(async () =>
      useModalStore.getState().openSettingsTarget({ scope: "group", tab: "messaging" }),
    );
    await vi.waitFor(() => expect(host.textContent).toContain("Save messaging"));
    expect(mocks.tabs.messaging!.defaultSendTo).toBe("broadcast");
    await act(async () =>
      useModalStore.getState().openSettingsTarget({ scope: "group", tab: "transcript" }),
    );
    await vi.waitFor(() => expect(host.textContent).toContain("Save transcript"));
    expect(mocks.tabs.transcript!.terminalVisibility).toBe("all");
  });

  it("retains server errors for retry and ignores a previous Group's late result", async () => {
    await renderDrafts();
    save.mockRejectedValueOnce(new Error("Permission changed. Sign in again."));
    await act(async () => mocks.tabs.messaging!.onSave());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "Permission changed. Sign in again.",
    );
    let complete!: (value: boolean) => void;
    save.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          complete = resolve;
        }),
    );
    let pending!: void | Promise<void>;
    await act(async () => {
      pending = mocks.tabs.messaging!.onSave();
    });
    await renderDrafts(settings, "g2");
    await act(async () => {
      complete(true);
      await pending;
    });
    expect(host.querySelector('[role="status"], [role="alert"]')).toBeNull();
  });
});

describe("SettingsModal voice routing", () => {
  beforeEach(() => {
    mocks.observabilityOk = true;
    writeSettingsLastLocation({ scope: "global", globalTab: "voice", groupTab: "guidance" });
  });

  it("opens Chet's Runtime tab from its gear, and the call preferences for a call problem", async () => {
    const visiblePanel = () => host.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')!;
    await act(async () => useModalStore.getState().openCodexVoiceSettings());
    await renderSettings({ groupId: "g1" });
    expect(mocks.voiceProps?.section).toBe("realtime");
    expect(mocks.voiceProps?.analystRequest).toBeGreaterThan(0);
    await vi.waitFor(() => expect(visiblePanel().id).toContain("analyst"));
    await renderSettings({ groupId: "g1", isOpen: false });
    await act(async () =>
      useModalStore
        .getState()
        .openSettingsTarget({
          scope: "global",
          tab: "voice",
          voiceSection: "realtime",
          voiceAnalyst: false,
        }),
    );
    await renderSettings({ groupId: "g1" });
    expect(mocks.voiceProps?.analystRequest).toBe(0);
    expect(visiblePanel().id).toContain("audio");
  });
});

describe("SettingsModal connections", () => {
  beforeEach(() => {
    writeSettingsLastLocation({ scope: "group", groupTab: "connections", globalTab: "account" });
    mocks.request.mockImplementation(async (url: string) =>
      url.startsWith("/api/v1/connect/groups")
        ? { ok: true, result: { status: "not_linked", links: [] } }
        : { ok: false, error: { code: "fixture", message: "Unavailable in fixture" } },
    );
  });

  it("uses the current Group without a picker and removes the panel on permission loss", async () => {
    await renderSettings({ groupId: "a" });
    expect(
      mocks.request.mock.calls.some(([url]) => url === "/api/v1/connect/groups?group_id=a"),
    ).toBe(true);
    expect(host.querySelector("[data-connect-group-select]")).toBeNull();
    await renderSettings({ groupId: "b" });
    expect(
      mocks.request.mock.calls.some(([url]) => url === "/api/v1/connect/groups?group_id=b"),
    ).toBe(true);
    expect(host.querySelector("h3")?.textContent).toContain("b");
    const last = [...mocks.request.mock.calls]
      .reverse()
      .find(([url]) => url === "/api/v1/connect/groups?group_id=b")!;
    mocks.allowed = false;
    await renderSettings({ groupId: "restricted" });
    expect(last[1].signal.aborted).toBe(true);
    expect(host.textContent).not.toContain("groupConnections.linkAccount");
  });

  it("leaves Group scope when an unlinked instance needs account setup", async () => {
    await renderSettings({ groupId: "a" });
    const link = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "groupConnections.linkAccount",
    )!;
    await act(async () => link.click());
    expect(host.querySelector('[data-account-active="true"]')).not.toBeNull();
    expect(host.querySelector('[data-return-web-access="true"]')).toBeNull();
    expect(host.querySelector("[data-connect-group-select]")).toBeNull();
  });

  it("opens the Group's issue settings and saves a replacement token without redisplaying it", async () => {
    const url = "/api/v1/groups/a/trackers/settings";
    const trackerSettings = {
      github_repo: "org/repo",
      jira: {
        configured: true,
        mode: "cloud",
        site: "https://example.atlassian.net",
        email: "a@example.org",
        project: "ENG",
      },
    };
    mocks.request.mockImplementation(async (path: string) =>
      path === url
        ? { ok: true, result: trackerSettings }
        : { ok: false, error: { message: "fixture" } },
    );
    await renderSettings({ groupId: "a" });
    const tab = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "tabs.trackers",
    );
    expect(tab).toBeDefined();
    await act(async () => {
      tab!.click();
      await import("./modals/settings/TrackerSettingsTab");
    });
    expect(host.textContent).toContain("org/repo");
    expect(host.textContent).toContain("https://example.atlassian.net");
    const jira = host.querySelector('[data-tracker-provider="jira"]');
    const edit = () => jira?.querySelector<HTMLButtonElement>("button");
    expect(edit()).toBeTruthy();
    await act(async () => edit()!.click());
    const token = host.querySelector<HTMLInputElement>('input[type="password"]');
    expect(token?.value).toBe("");
    expect(host.textContent).toContain("tracker.tokenSaved");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        token,
        "fixture-replacement",
      );
      token!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const form = token!.closest("form")!;
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    const write = mocks.request.mock.calls.find(
      ([path, init]) => path === url && init?.method === "PUT",
    );
    expect(JSON.parse(write?.[1].body ?? "{}").jira.token).toBe("fixture-replacement");
    expect(host.querySelector('input[type="password"]')).toBeNull();
    await act(async () => edit()!.click());
    expect(host.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe("");
    expect(host.textContent).not.toContain("fixture-replacement");
    expect(vi.mocked(api.fetchActors)).toHaveBeenCalled();
  });
});

describe("SettingsModal guidance", () => {
  beforeEach(() => {
    mocks.observabilityOk = true;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    writeSettingsLastLocation({ scope: "group", groupTab: "guidance", globalTab: "account" });
  });

  it.each([0, 1])(
    "keeps expanded Guidance %i keyboard focus and Escape in the child dialog",
    async (index) => {
      const closeSettings = vi.fn();
      await renderSettings({ groupId: "g", onClose: closeSettings });
      const readinessDeadline = Date.now() + 4000;
      while (host.querySelectorAll("textarea").length < 2 && Date.now() < readinessDeadline) {
        await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
      }
      expect(host.querySelectorAll("textarea")).toHaveLength(2);
      const trigger = [...host.querySelectorAll<HTMLButtonElement>("button")].filter(
        (button) => button.textContent === "guidance.expand",
      )[index];
      trigger.focus();
      await act(async () => trigger.click());
      const child = await vi.waitFor(() => {
        const dialog = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(
          (candidate) => !host.contains(candidate),
        );
        expect(dialog).toBeDefined();
        return dialog!;
      });
      expect(child.contains(document.activeElement)).toBe(true);
      const first = child.querySelector<HTMLButtonElement>("button")!;
      const last = child.querySelector<HTMLTextAreaElement>("textarea")!;
      last.focus();
      await act(async () =>
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", cancelable: true })),
      );
      expect(document.activeElement).toBe(first);
      await act(async () =>
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, cancelable: true }),
        ),
      );
      expect(document.activeElement).toBe(last);
      await act(async () =>
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })),
      );
      expect(document.contains(child)).toBe(false);
      expect(closeSettings).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(trigger);
      await act(async () =>
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })),
      );
      expect(closeSettings).toHaveBeenCalledOnce();
    },
  );
});
