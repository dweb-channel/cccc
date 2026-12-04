import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { ReachMembershipSection } from "./ReachMembershipSection";
import type { MembershipState } from "./reachMembershipModel";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en", resolvedLanguage: "en" },
  }),
}));

const noop = () => undefined;

function render(
  membership: MembershipState | null,
  options: { membershipError?: string; membershipBusy?: boolean; hasAdminToken?: boolean } = {},
) {
  return renderToStaticMarkup(
    <ReachMembershipSection
      membership={membership}
      membershipBusy={options.membershipBusy ?? false}
      membershipError={options.membershipError ?? ""}
      membershipPollReady={true}
      hasAdminToken={options.hasAdminToken ?? false}
      reachBusy={false}
      reachAction={null}
      reachChecking={false}
      reachCheckExpired={false}
      onCheckReach={noop}
      onConnectAccount={noop}
      onPollAccount={noop}
      onOpenAccount={noop}
      onCreateAdminToken={noop}
      onCreateWebLogin={async () =>
        "https://reach.example.test/api/v1/web_access/exchange?code=wlg_test"
      }
      onReachOn={noop}
      onReachOff={noop}
      onCopied={noop}
      onCopyFailed={noop}
    />,
  );
}

describe("ReachMembershipSection", () => {
  it("keeps pending approval and status checking in the same surface", () => {
    const html = render({
      logged_in: false,
      account_origin: "https://account.example/",
      pending: {
        user_code: "ABCD-EFGH",
        verification_uri_complete: "https://account.example/device?user_code=ABCD-EFGH",
        interval: 5,
      },
    });

    expect(html).toContain("ABCD-EFGH");
    expect(html).toContain("account.example/device?user_code=ABCD-EFGH");
    expect(html).toContain("webAccess.reach.openApproval");
    expect(html).toContain("webAccess.reach.checkAgain");
  });

  it("shows one tokenless public address and never renders the admin token URL", () => {
    const html = render(
      {
        logged_in: true,
        hostname: "https://d-one.example",
        web_url: "https://d-one.example/ui/",
        online: true,
      },
      { hasAdminToken: true },
    );

    expect(html).toContain("https://d-one.example");
    expect(html).toContain("webAccess.reach.publicAddressLabel");
    expect(html).toContain("webAccess.reach.adminAccessSummary");
    expect(html).toContain("webAccess.reach.copyAdminLink");
    expect(html).not.toContain("token=admin-secret");
    expect(html).not.toContain("webAccess.reach.webLabel");
  });

  it("offers the first missing prerequisite before Reach can start", () => {
    const missingToken = render({ logged_in: true, online: false });
    const ready = render({ logged_in: true, online: false }, { hasAdminToken: true });

    expect(missingToken).toContain("webAccess.reach.createAdminToken");
    expect(missingToken).not.toContain(">webAccess.reach.start</button>");
    expect(ready).toContain(">webAccess.reach.start</button>");
  });

  it("offers an explicit startup retry when the tracked helper has stopped", () => {
    const html = render(
      {
        logged_in: true,
        reach_enabled: true,
        reach_status: "offline",
        cloudflared: { running: false },
        online: false,
      },
      { hasAdminToken: true },
    );
    expect(html).toContain("webAccess.reach.retryStart");
    expect(html).toContain("webAccess.reach.stop");
  });

  it("exposes connection failures as an inline alert", () => {
    const html = render(null, { membershipError: "account service unavailable" });

    expect(html).toContain('role="alert"');
    expect(html).toContain("account service unavailable");
  });

  it("does not offer managed Reach on unsupported platforms", () => {
    const html = render(
      { logged_in: true, online: false, reach_supported: false },
      { hasAdminToken: true },
    );

    expect(html).toContain("webAccess.reach.statusUnsupported");
    expect(html).toContain("webAccess.reach.unsupported");
    expect(html).not.toContain(">webAccess.reach.start</button>");
  });
});
