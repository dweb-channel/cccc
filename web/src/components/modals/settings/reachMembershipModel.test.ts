import { describe, expect, it } from "vite-plus/test";

import {
  membershipAdminWebUrl,
  membershipApprovalUrl,
  membershipManagementUrl,
  membershipPanelKind,
  membershipPublicAddress,
  type MembershipState,
} from "./reachMembershipModel";

function membership(partial: Partial<MembershipState>): MembershipState {
  return { logged_in: false, ...partial };
}

describe("reach membership addresses", () => {
  it("does not advertise an offline or credential-bearing hostname", () => {
    expect(
      membershipPublicAddress(
        membership({ logged_in: true, online: false, hostname: "https://d-1.cccc.foo" }),
      ),
    ).toBe("");
    expect(
      membershipPublicAddress(
        membership({
          logged_in: true,
          online: true,
          hostname: "https://d-1.cccc.foo/ui/?token=acc_secret",
        }),
      ),
    ).toBe("");
  });

  it("rejects non-HTTP administrator URLs", () => {
    expect(
      membershipAdminWebUrl(membership({ logged_in: true, web_url: "javascript:alert(1)" })),
    ).toBe("");
  });
});

describe("reach membership panel kind", () => {
  it("splits logged out, pending, cut, offline, and online", () => {
    expect(membershipPanelKind(null)).toBe("logged_out");
    expect(
      membershipPanelKind(membership({ logged_in: false, pending: { user_code: "ABCD" } })),
    ).toBe("pending");
    expect(membershipPanelKind(membership({ logged_in: true, cut: true }))).toBe("cut");
    expect(membershipPanelKind(membership({ logged_in: true, online: false }))).toBe("offline");
    expect(membershipPanelKind(membership({ logged_in: true, online: true }))).toBe("online");
  });
});

describe("membership account URLs", () => {
  it("accepts only an approval URL on the bound issuer", () => {
    const state = membership({
      account_origin: "https://account.example.test/base",
      pending: {
        user_code: "ABCD",
        verification_uri: "https://account.example.test/device",
        verification_uri_complete: "https://account.example.test/device?user_code=ABCD",
      },
    });
    expect(membershipApprovalUrl(state)).toBe("https://account.example.test/device?user_code=ABCD");
    expect(membershipManagementUrl(state)).toBe("https://account.example.test/base");
    expect(
      membershipApprovalUrl({
        ...state,
        pending: {
          ...state.pending,
          verification_uri_complete: "https://attacker.example.test/device?user_code=ABCD",
        },
      }),
    ).toBe("");
  });
});
