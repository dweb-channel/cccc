import { describe, expect, it } from "vite-plus/test";

import { actorSecretDraftReducer, emptyActorSecretDraftState } from "./actorSecretDraftModel";

describe("actorSecretDraftModel", () => {
  it("discards the plaintext edit draft when its key is removed", () => {
    let state = actorSecretDraftReducer(emptyActorSecretDraftState(), {
      type: "startEdit",
      key: "OPENAI_API_KEY",
    });
    state = actorSecretDraftReducer(state, { type: "setEditValue", value: "plaintext-secret" });
    state = actorSecretDraftReducer(state, { type: "toggleEditVisibility" });

    expect(actorSecretDraftReducer(state, { type: "discardKey", key: "OPENAI_API_KEY" })).toEqual(
      emptyActorSecretDraftState(),
    );
  });

  it("discards a matching add-form plaintext draft when an existing key is removed", () => {
    let state = actorSecretDraftReducer(emptyActorSecretDraftState(), { type: "openAdd" });
    state = actorSecretDraftReducer(state, { type: "setAddKey", value: " OPENAI_API_KEY " });
    state = actorSecretDraftReducer(state, { type: "setAddValue", value: "replacement-secret" });

    expect(actorSecretDraftReducer(state, { type: "discardKey", key: "OPENAI_API_KEY" })).toEqual(
      emptyActorSecretDraftState(),
    );
  });
});
