import { describe, expect, it } from "vite-plus/test";

import {
  buildToLabel,
  buildVisibleReadStatusEntries,
  computeObligationSummary,
} from "../../src/components/messageBubble/model";

function typedFixture<T>(value: unknown): T {
  return value as unknown as T;
}

describe("messageBubble model", () => {
  it("uses destination recipients for remote records and each local recipient display name", () => {
    expect(
      buildToLabel({
        hasDestination: true,
        dstGroupId: "g-2",
        dstTo: ["@foreman", "alice"],
        groupLabelById: { "g-2": "第二组" },
        recipients: ["ignored"],
        displayNameMap: new Map([["alice", "Alice"]]),
      }),
    ).toBe("@foreman, Alice");

    expect(
      buildToLabel({
        hasDestination: false,
        dstGroupId: "",
        dstTo: [],
        groupLabelById: {},
        recipients: ["alice", "bob"],
        displayNameMap: new Map([
          ["alice", "Alice"],
          ["bob", "Bob"],
        ]),
      }),
    ).toBe("Alice, Bob");
  });

  it("keeps only actors present in read status", () => {
    expect(
      buildVisibleReadStatusEntries(
        typedFixture<Parameters<typeof buildVisibleReadStatusEntries>[0]>([
          { id: "a-1" },
          { id: "a-2" },
          { id: "a-3" },
        ]),
        typedFixture<Parameters<typeof buildVisibleReadStatusEntries>[1]>({
          "a-1": true,
          "a-3": false,
        }),
      ),
    ).toEqual([
      ["a-1", true],
      ["a-3", false],
    ]);
  });

  it("counts requested replies without inventing cancellation or unrequested obligations", () => {
    expect(
      computeObligationSummary(
        typedFixture<Parameters<typeof computeObligationSummary>[0]>({
          hideDirectUserObligationSummary: false,
          obligationStatus: {
            alice: { reply_requested: true, replied: true, cancelled: false },
            bob: { reply_requested: true, replied: false, cancelled: false },
          },
        }),
      ),
    ).toEqual({ replied: 1, cancelled: 0, total: 2 });

    expect(
      computeObligationSummary(
        typedFixture<Parameters<typeof computeObligationSummary>[0]>({
          hideDirectUserObligationSummary: false,
          obligationStatus: { alice: { reply_requested: false, replied: true, cancelled: false } },
        }),
      ),
    ).toBeNull();
  });
});
