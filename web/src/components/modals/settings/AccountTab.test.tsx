import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { MembershipState } from "../../../types";
import { AccountTab } from "./AccountTab";

const state = vi.hoisted(() => ({
  membership: { logged_in: false } as MembershipState | null,
  busy: false,
  error: "",
}));
const action = vi.hoisted(() => vi.fn(async () => true));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en", resolvedLanguage: "en-US" },
  }),
}));
vi.mock("./useMembershipController", () => ({
  useMembershipController: () => ({
    membership: state.membership,
    membershipBusy: state.busy,
    membershipError: state.error,
    membershipPollReady: true,
    reachBusy: false,
    reachAction: null,
    refresh: action,
    connect: action,
    poll: action,
    disconnect: action,
    startReach: action,
    stopReach: action,
  }),
}));

describe("AccountTab", () => {
  beforeEach(() => {
    state.membership = { logged_in: false };
    state.busy = false;
    state.error = "";
    action.mockClear();
  });

  it("does not present a link action before the initial account check completes", () => {
    state.membership = null;
    state.busy = true;

    const html = renderToStaticMarkup(
      <AccountTab isDark={false} onOpenWebAccess={() => undefined} />,
    );

    expect(html).toContain("account.status.loading");
    expect(html).not.toContain("account.linkInstallation");
  });

  it("keeps a failed initial check distinct from an unlinked installation", () => {
    state.membership = null;
    state.error = "account service unavailable";

    const html = renderToStaticMarkup(
      <AccountTab isDark={false} onOpenWebAccess={() => undefined} />,
    );

    expect(html).toContain("account.status.unavailable");
    expect(html).toContain("account service unavailable");
    expect(html).not.toContain("account.linkInstallation");
  });

  it("keeps transient account unavailability distinct from a cut device", () => {
    state.membership = {
      logged_in: true,
      device_id: "device-1",
      account_origin: "https://account.example.test/",
      account_reachable: false,
      cut: false,
    };

    const html = renderToStaticMarkup(
      <AccountTab isDark={false} onOpenWebAccess={() => undefined} />,
    );

    expect(html).toContain("account.accountUnavailable");
    expect(html).toContain("account.status.linked");
    expect(html).not.toContain("account.relinkInstallation");
  });

  it("explains unsupported Reach without hiding the linked account", () => {
    state.membership = {
      logged_in: true,
      device_id: "device-1",
      account_origin: "https://account.example.test/",
      reach_supported: false,
    };

    const html = renderToStaticMarkup(
      <AccountTab isDark={false} onOpenWebAccess={() => undefined} />,
    );

    expect(html).toContain("account.status.linked");
    expect(html).toContain("account.reachUnsupported");
  });

  it("preserves the return intent when Account was opened from Web Access", () => {
    const html = renderToStaticMarkup(
      <AccountTab isDark={false} returnToWebAccess onOpenWebAccess={() => undefined} />,
    );

    expect(html).toContain("account.continueWebAccess");
    expect(html).not.toContain(">account.openWebAccess<");
  });
  it.each(["off", "connecting", "online", "offline", "unknown"] as const)(
    "keeps account identity separate from Reach %s",
    (reach_status) => {
      state.membership = {
        logged_in: true,
        account_label: "owner@example.test",
        reach_status,
        online: reach_status === "online",
      };
      const html = renderToStaticMarkup(
        <AccountTab isDark={false} onOpenWebAccess={() => undefined} />,
      );
      expect(html).toContain("account.status.linked");
      expect(html).toContain(`webAccess.reach.connectionHelp.${reach_status}`);
      expect(html).not.toContain("account.stateHelp.offline");
    },
  );
});
