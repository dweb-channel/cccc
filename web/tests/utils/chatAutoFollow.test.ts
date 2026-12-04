import { describe, expect, it } from "vite-plus/test";

import {
  getChatTailMutationSnapshot,
  getChatTailSnapshot,
  shouldAutoFollowOnTailAppend,
  shouldAutoFollowOnTailMutation,
} from "../../src/utils/chatAutoFollow";

describe("chatAutoFollow", () => {
  it("distinguishes tail append, updates to the tail, and older history", () => {
    const previous = getChatTailSnapshot("m-1", 1);
    const appended = getChatTailSnapshot("m-2", 2);
    const history = getChatTailSnapshot("m-9", 9);
    expect(shouldAutoFollowOnTailAppend(previous, appended)).toBe(true);
    expect(shouldAutoFollowOnTailAppend(history, getChatTailSnapshot("m-9", 12))).toBe(false);
    expect(shouldAutoFollowOnTailAppend(getChatTailSnapshot(null, 0), previous)).toBe(false);
    expect(shouldAutoFollowOnTailAppend(appended, getChatTailSnapshot("m-3", 2))).toBe(false);

    const initialTail = getChatTailMutationSnapshot("m-2", "m-2|10|0");
    const updatedTail = getChatTailMutationSnapshot("m-2", "m-2|24|0");
    const newTail = getChatTailMutationSnapshot("m-3", "m-3|4|0");
    expect(shouldAutoFollowOnTailMutation(initialTail, updatedTail)).toBe(true);
    expect(shouldAutoFollowOnTailMutation(initialTail, newTail)).toBe(false);

    const unchanged = "m-9|assistant|t9||24|1";
    expect(
      shouldAutoFollowOnTailMutation(
        getChatTailMutationSnapshot("m-9", unchanged),
        getChatTailMutationSnapshot("m-9", unchanged),
      ),
    ).toBe(false);
  });
});
