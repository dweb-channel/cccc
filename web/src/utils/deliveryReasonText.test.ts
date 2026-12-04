import { describe, expect, it } from "vite-plus/test";

import { deliveryReasonText } from "./deliveryReasonText";

const t = (key: string, options?: Record<string, unknown>) =>
  options ? `${key} ${JSON.stringify(options)}` : key;

describe("deliveryReasonText", () => {
  it("reuses daemon error copy and Chet's own notice", () => {
    expect(deliveryReasonText(t, "invalid_project_root", "failed")).toBe(
      'common:daemonErrors.invalid_project_root {"code":"invalid_project_root"}',
    );
    expect(deliveryReasonText(t, "chet_wait_expired", "failed")).toBe("chat:chetRequestNotSent");
  });
});
