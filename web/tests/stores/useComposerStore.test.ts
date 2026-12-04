import { beforeEach, describe, expect, it } from "vite-plus/test";
import { useComposerStore } from "../../src/stores/useComposerStore";

describe("useComposerStore recipient memory", () => {
  beforeEach(() => {
    useComposerStore.setState({
      activeGroupId: "",
      composerText: "",
      composerFiles: [],
      toText: "",
      replyTarget: null,
      quotedPresentationRef: null,
      quotedVoiceDocumentRef: null,
      preferredMessageMode: "send",
      messageMode: "send",
      destGroupId: "",
      drafts: {},
      normalToTextByGroup: {},
    });
  });

  it("restores local selection when returning from a temporary destination", () => {
    useComposerStore.getState().switchGroup(null, "g-1");
    useComposerStore.getState().setToText("local-peer");
    useComposerStore.getState().setDestGroupId("g-remote");
    useComposerStore.getState().setToText("same-id-in-both-groups");
    useComposerStore.getState().setDestGroupId("g-1");
    expect(useComposerStore.getState().toText).toBe("local-peer");
    useComposerStore.getState().setDestGroupId("g-1");
    expect(useComposerStore.getState().toText).toBe("local-peer");
  });

  it("cancels a cross-group reply back to local recipients and destination", () => {
    useComposerStore.getState().switchGroup(null, "g-1");
    useComposerStore.getState().setToText("local-peer");
    // Same order as the real reply action.
    useComposerStore.getState().setDestGroupId("g-remote");
    useComposerStore.getState().setReplyToText("remote-peer");
    useComposerStore
      .getState()
      .setReplyTarget({
        eventId: "e-1",
        by: "remote-peer",
        text: "prior",
        remoteDstGroupId: "g-remote",
        remoteDstTo: ["remote-peer"],
      });
    useComposerStore.getState().setReplyTarget(null);
    expect(useComposerStore.getState().destGroupId).toBe("g-1");
    expect(useComposerStore.getState().toText).toBe("local-peer");
  });

  it("restores each group's own selection with its unsent draft", () => {
    const store = useComposerStore.getState();
    store.switchGroup(null, "g-1");
    useComposerStore.getState().setToText("peer-1");
    useComposerStore.getState().setComposerText("draft for one");

    useComposerStore.getState().switchGroup("g-1", "g-2");
    expect(useComposerStore.getState().toText).toBe("");
    useComposerStore.getState().setToText("peer-2");
    useComposerStore.getState().switchGroup("g-2", "g-1");

    expect(useComposerStore.getState().toText).toBe("peer-1");
    expect(useComposerStore.getState().composerText).toBe("draft for one");
    useComposerStore.getState().clearComposer();
    useComposerStore.getState().switchGroup("g-1", "g-2");
    expect(useComposerStore.getState().toText).toBe("peer-2");
  });
});
