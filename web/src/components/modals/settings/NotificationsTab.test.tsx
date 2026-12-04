// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { NotificationsTab } from "./NotificationsTab";
import * as push from "../../../features/pushNotifications/subscription";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../../features/pushNotifications/subscription", async (importOriginal) => ({
  // The status table itself is pure; the tab is tested through it.
  PUSH_STATUS_EVENT: (await importOriginal<typeof push>()).PUSH_STATUS_EVENT,
  pushSetupStatus: (await importOriginal<typeof push>()).pushSetupStatus,
  pushSupported: vi.fn(),
  findBrowserSubscription: vi.fn(),
  readPushConfig: vi.fn(),
  isBoundSubscription: vi.fn(),
  boundSubscriptionLevel: vi.fn(),
  existingPushSetup: vi.fn(),
  preparePush: vi.fn(),
  subscribeFromGesture: vi.fn(),
  bindSubscription: vi.fn(),
  updateSubscriptionLevel: vi.fn(),
  removeSubscription: vi.fn(),
  subscriptionKeyMatches: vi.fn(),
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const requestPermission = vi.fn();
const subscription = { endpoint: "https://push.example/sub" } as PushSubscription;
const entry = { subscription } as push.BrowserSubscription;
const prepared = { manager: {} } as push.PreparedPush;
let bound: push.BrowserSubscription | null;

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  vi.stubGlobal("Notification", { permission: "default", requestPermission });
  requestPermission.mockResolvedValue("granted");
  bound = null;
  vi.mocked(push.pushSupported).mockReturnValue(true);
  vi.mocked(push.findBrowserSubscription).mockImplementation(async () => bound);
  vi.mocked(push.readPushConfig).mockResolvedValue({
    vapid_public_key: "fixture",
    subscriptions: [],
    sender: "here",
  });
  vi.mocked(push.isBoundSubscription).mockImplementation(async () => Boolean(bound));
  vi.mocked(push.boundSubscriptionLevel).mockResolvedValue("all");
  vi.mocked(push.updateSubscriptionLevel).mockImplementation(async (_endpoint, level) => level);
  vi.mocked(push.subscriptionKeyMatches).mockReturnValue(true);
  vi.mocked(push.existingPushSetup).mockResolvedValue(null);
  vi.mocked(push.preparePush).mockResolvedValue(prepared);
  vi.mocked(push.subscribeFromGesture).mockResolvedValue(subscription);
  vi.mocked(push.bindSubscription).mockImplementation(async () => {
    bound = entry;
    vi.stubGlobal("Notification", { permission: "granted", requestPermission });
  });
  vi.mocked(push.removeSubscription).mockImplementation(async () => {
    bound = null;
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<NotificationsTab />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const status = () => host.querySelector('[role="status"]')?.textContent;
const alert = () => host.querySelector('[role="alert"]')?.textContent;
function button(label: string): HTMLButtonElement {
  const result = [...host.querySelectorAll("button")].find((item) => item.textContent === label);
  if (!result) throw new Error(`Missing button ${label}`);
  return result;
}

it("keeps focus on the one button that carries the next step", async () => {
  const next = button("notifications.enable");
  next.focus();
  await act(async () => next.click());
  expect(status()).toBe("notifications.ready");
  expect(button("notifications.finish")).toBe(next);
  expect(document.activeElement).toBe(next);
  await act(async () => next.click());
  expect(status()).toBe("notifications.status.enabled");
  expect(button("notifications.disable")).toBe(next);
  expect(document.activeElement).toBe(next);
});

it("keeps warning about a subscription the browser already had when binding it fails", async () => {
  // subscribe() returns the subscription the browser already has.
  vi.mocked(push.findBrowserSubscription).mockResolvedValue(entry);
  vi.mocked(push.isBoundSubscription).mockResolvedValue(false);
  vi.mocked(push.existingPushSetup).mockResolvedValue(prepared);
  vi.mocked(push.bindSubscription).mockRejectedValue(new Error("push_unavailable"));
  vi.stubGlobal("Notification", { permission: "granted", requestPermission });
  await act(async () => {
    root.unmount();
    root = createRoot(host);
    root.render(<NotificationsTab />);
  });
  expect(status()).toBe("notifications.status.unbound");
  await act(async () => button("notifications.enable").click());
  expect(push.subscribeFromGesture).toHaveBeenCalledOnce();
  expect(status()).toBe("notifications.status.unbound");
  expect(alert()).toBe("notifications.error.serverUnavailable");
  expect(button("notifications.removeSaved")).toBeDefined();
});

it("reports a sign-in that ended while notifications were being prepared", async () => {
  vi.mocked(push.preparePush).mockRejectedValue(new Error("permission_denied"));
  await act(async () => button("notifications.enable").click());
  expect(alert()).toBe("notifications.error.signedOut");
  expect(push.subscribeFromGesture).not.toHaveBeenCalled();
});

it("does not prepare a key or subscribe when permission is denied", async () => {
  requestPermission.mockResolvedValue("denied");
  const announced = vi.fn();
  window.addEventListener("cccc:push-status", announced);
  await act(async () => button("notifications.enable").click());
  window.removeEventListener("cccc:push-status", announced);
  expect(push.preparePush).not.toHaveBeenCalled();
  expect(push.subscribeFromGesture).not.toHaveBeenCalled();
  expect(status()).toBe("notifications.status.blocked");
  expect(alert()).toBe("notifications.error.permission");
  // The offer on the messages page rereads the status and stops offering.
  expect(announced).toHaveBeenCalled();
});

it("treats an unreadable server status as unknown and allows a retry", async () => {
  vi.mocked(push.readPushConfig).mockRejectedValueOnce(new Error("offline"));
  await act(async () => {
    root.unmount();
    root = createRoot(host);
    root.render(<NotificationsTab />);
  });
  expect(status()).toBe("notifications.status.unknown");
  expect(host.querySelector("button")?.textContent).toBe("notifications.retry");
  await act(async () => button("notifications.retry").click());
  expect(status()).toBe("notifications.status.disabled");
});

it("checks the server after a lost binding response before reporting failure", async () => {
  vi.mocked(push.bindSubscription).mockImplementation(async () => {
    bound = entry;
    vi.stubGlobal("Notification", { permission: "granted", requestPermission });
    throw new Error("response lost");
  });
  await act(async () => button("notifications.enable").click());
  await act(async () => button("notifications.finish").click());
  expect(status()).toBe("notifications.status.enabled");
  expect(alert()).toBeUndefined();
});

it("does not claim to have disabled a subscription when removal fails", async () => {
  bound = entry;
  vi.stubGlobal("Notification", { permission: "granted", requestPermission });
  await act(async () => {
    root.unmount();
    root = createRoot(host);
    root.render(<NotificationsTab />);
  });
  vi.mocked(push.removeSubscription).mockRejectedValue(new Error("offline"));
  await act(async () => button("notifications.disable").click());
  expect(status()).toBe("notifications.status.enabled");
  expect(alert()).toBe("notifications.error.disable");
});

it("rechecks the device permission when a background page becomes visible", async () => {
  bound = entry;
  vi.stubGlobal("Notification", { permission: "granted", requestPermission });
  await act(async () => {
    root.unmount();
    root = createRoot(host);
    root.render(<NotificationsTab />);
  });
  expect(status()).toBe("notifications.status.enabled");
  vi.stubGlobal("Notification", { permission: "denied", requestPermission });
  const original = Object.getOwnPropertyDescriptor(document, "visibilityState");
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  try {
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(status()).toBe("notifications.status.blocked");
  } finally {
    if (original) Object.defineProperty(document, "visibilityState", original);
    else Reflect.deleteProperty(document, "visibilityState");
  }
});

it("rechecks once more if the window refocuses while a status check is in flight", async () => {
  bound = entry;
  vi.stubGlobal("Notification", { permission: "granted", requestPermission });
  await act(async () => {
    root.unmount();
    root = createRoot(host);
    root.render(<NotificationsTab />);
  });
  let finishFirst!: (value: Awaited<ReturnType<typeof push.readPushConfig>>) => void;
  vi.mocked(push.readPushConfig)
    .mockReturnValueOnce(new Promise((resolve) => (finishFirst = resolve)))
    .mockResolvedValueOnce({
      vapid_public_key: "fixture",
      subscriptions: ["current"],
      sender: "here",
    });
  vi.mocked(push.isBoundSubscription).mockImplementation(async (_, config) =>
    config.subscriptions.includes("current"),
  );
  await act(async () => window.dispatchEvent(new Event("focus")));
  await act(async () => window.dispatchEvent(new Event("focus")));
  await act(async () =>
    finishFirst({ vapid_public_key: "fixture", subscriptions: [], sender: "here" }),
  );
  expect(status()).toBe("notifications.status.enabled");
});

it("does not start a focus check while subscription removal is in flight", async () => {
  bound = entry;
  vi.stubGlobal("Notification", { permission: "granted", requestPermission });
  await act(async () => {
    root.unmount();
    root = createRoot(host);
    root.render(<NotificationsTab />);
  });
  let finishRemoval!: () => void;
  vi.mocked(push.removeSubscription).mockReturnValueOnce(
    new Promise((resolve) => (finishRemoval = resolve)),
  );
  const previousChecks = vi.mocked(push.readPushConfig).mock.calls.length;
  await act(async () => button("notifications.disable").click());
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(vi.mocked(push.readPushConfig)).toHaveBeenCalledTimes(previousChecks);
  expect(button("notifications.disable").getAttribute("aria-disabled")).toBe("true");
  bound = null;
  await act(async () => finishRemoval());
  expect(status()).toBe("notifications.status.disabled");
});

it("makes an unbound browser subscription visible and removable after a failed binding", async () => {
  vi.mocked(push.findBrowserSubscription).mockResolvedValue(entry);
  vi.mocked(push.isBoundSubscription).mockResolvedValue(false);
  await act(async () => {
    root.unmount();
    root = createRoot(host);
    root.render(<NotificationsTab />);
  });
  expect(status()).toBe("notifications.status.unbound");
  expect(host.textContent).toContain("notifications.removeSavedHelp");
  expect(button("notifications.enable")).toBeDefined();
  vi.mocked(push.findBrowserSubscription).mockResolvedValue(null);
  await act(async () => button("notifications.removeSaved").click());
  expect(push.removeSubscription).toHaveBeenCalledExactlyOnceWith(entry);
  expect(status()).toBe("notifications.status.disabled");
});

it("offers to reconnect when the browser key differs from the server key", async () => {
  bound = entry;
  vi.mocked(push.subscriptionKeyMatches).mockReturnValue(false);
  await act(async () => {
    root.unmount();
    root = createRoot(host);
    root.render(<NotificationsTab />);
  });
  expect(status()).toBe("notifications.status.keyMismatch");
  expect(button("notifications.removeSaved")).toBeDefined();
  expect(
    [...host.querySelectorAll("button")].some(
      (item) => item.textContent === "notifications.enable",
    ),
  ).toBe(false);
});

it("checks again on focus without dropping the button or announcing a check", async () => {
  bound = entry;
  vi.stubGlobal("Notification", { permission: "granted", requestPermission });
  await act(async () => {
    root.unmount();
    root = createRoot(host);
    root.render(<NotificationsTab />);
  });
  const disable = button("notifications.disable");
  disable.focus();
  let finishCheck!: (value: Awaited<ReturnType<typeof push.readPushConfig>>) => void;
  vi.mocked(push.readPushConfig).mockReturnValueOnce(
    new Promise((resolve) => (finishCheck = resolve)),
  );

  await act(async () => window.dispatchEvent(new Event("focus")));
  // While it checks, the last status and its button stay. The button waits
  // without being disabled, which in browsers would move focus to the page.
  expect(status()).toBe("notifications.status.enabled");
  expect(button("notifications.disable")).toBe(disable);
  expect(disable.disabled).toBe(false);
  expect(disable.getAttribute("aria-disabled")).toBe("true");
  await act(async () => disable.click());
  expect(push.removeSubscription).not.toHaveBeenCalled();

  await act(async () =>
    finishCheck({ vapid_public_key: "fixture", subscriptions: [], sender: "here" }),
  );
  expect(button("notifications.disable")).toBe(disable);
  expect(disable.hasAttribute("aria-disabled")).toBe(false);
  expect(document.activeElement).toBe(disable);
});

it("drops an earlier error once a check gives a definite status", async () => {
  requestPermission.mockResolvedValue("default");
  await act(async () => button("notifications.enable").click());
  expect(alert()).toBe("notifications.error.permission");

  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(alert()).toBeUndefined();
  expect(status()).toBe("notifications.status.disabled");
});

function levelRadio(value: push.PushNotificationLevel): HTMLInputElement | null {
  return host.querySelector<HTMLInputElement>(
    `input[type="radio"][name="push-notification-level"][value="${value}"]`,
  );
}

it("keeps focus and ignores extra clicks while a level update is in flight", async () => {
  bound = entry;
  vi.stubGlobal("Notification", { permission: "granted", requestPermission });
  await act(async () => {
    root.unmount();
    root = createRoot(host);
    root.render(<NotificationsTab />);
  });
  let finishPatch!: (level: push.PushNotificationLevel) => void;
  vi.mocked(push.updateSubscriptionLevel).mockReturnValueOnce(
    new Promise((resolve) => (finishPatch = resolve)),
  );
  const requestsRadio = levelRadio("requests_only")!;
  requestsRadio.focus();
  await act(async () => requestsRadio.click());
  expect(requestsRadio.disabled).toBe(false);
  expect(requestsRadio.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(requestsRadio);

  await act(async () => levelRadio("all")!.click());
  expect(push.updateSubscriptionLevel).toHaveBeenCalledOnce();

  await act(async () => finishPatch("requests_only"));
  expect(levelRadio("requests_only")?.checked).toBe(true);
  expect(requestsRadio.hasAttribute("aria-disabled")).toBe(false);
});

it("stays quiet when a lost PATCH response actually saved the requested level", async () => {
  bound = entry;
  vi.stubGlobal("Notification", { permission: "granted", requestPermission });
  await act(async () => {
    root.unmount();
    root = createRoot(host);
    root.render(<NotificationsTab />);
  });
  vi.mocked(push.updateSubscriptionLevel).mockRejectedValueOnce(new Error("NETWORK_ERROR"));
  vi.mocked(push.boundSubscriptionLevel).mockResolvedValueOnce("requests_only");
  await act(async () => levelRadio("requests_only")!.click());
  expect(status()).toBe("notifications.status.enabled");
  expect(levelRadio("requests_only")?.checked).toBe(true);
  expect(alert()).toBeUndefined();
});

it("reports a generic level update failure when the server did not change the level", async () => {
  bound = entry;
  vi.stubGlobal("Notification", { permission: "granted", requestPermission });
  await act(async () => {
    root.unmount();
    root = createRoot(host);
    root.render(<NotificationsTab />);
  });
  vi.mocked(push.updateSubscriptionLevel).mockRejectedValueOnce(new Error("NETWORK_ERROR"));
  vi.mocked(push.boundSubscriptionLevel).mockResolvedValueOnce("all");
  await act(async () => levelRadio("requests_only")!.click());
  expect(status()).toBe("notifications.status.enabled");
  expect(levelRadio("all")?.checked).toBe(true);
  expect(alert()).toBe("notifications.error.updateLevel");
});
