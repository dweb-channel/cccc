import { describe, expect, it, vi } from "vite-plus/test";

import { revokeIMChatAuthorization } from "./imBridgeRevoke";

describe("revokeIMChatAuthorization", () => {
  it("reports a business failure without refreshing authorization state", async () => {
    const refresh = vi.fn(async () => undefined);

    const error = await revokeIMChatAuthorization({
      request: async () => ({ ok: true, result: { revoked: false } }),
      refresh,
      fallbackError: "Failed to revoke chat authorization.",
    });

    expect(error).toBe("Failed to revoke chat authorization.");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("reports request failures without refreshing authorization state", async () => {
    const refresh = vi.fn(async () => undefined);

    const error = await revokeIMChatAuthorization({
      request: async () => {
        throw new Error("network failure");
      },
      refresh,
      fallbackError: "Failed to revoke chat authorization.",
    });

    expect(error).toBe("Failed to revoke chat authorization.");
    expect(refresh).not.toHaveBeenCalled();
  });
});
