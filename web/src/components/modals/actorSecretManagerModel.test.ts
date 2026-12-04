import { describe, expect, it } from "vite-plus/test";

import {
  buildActorSecretSaveChanges,
  emptyActorSecretChanges,
  normalizeLoadedActorSecretKeys,
  setActorSecretClearAll,
  stageActorSecretSet,
  stageActorSecretSetMany,
  stageActorSecretUnset,
} from "./actorSecretManagerModel";

describe("actorSecretManagerModel", () => {
  it("clears a previous load error when secret keys load successfully", () => {
    expect(
      normalizeLoadedActorSecretKeys({
        keys: ["OPENAI_API_KEY"],
        masked_values: { OPENAI_API_KEY: "sk-******1234" },
      }),
    ).toEqual({
      keys: ["OPENAI_API_KEY"],
      masks: { OPENAI_API_KEY: "sk-******1234" },
      error: "",
      loadFailed: false,
    });
  });

  it("stages multiple set values and cancels matching pending removals", () => {
    const removed = stageActorSecretUnset(
      stageActorSecretUnset(emptyActorSecretChanges(), "FIRST_KEY"),
      "KEEP_REMOVED",
    );

    expect(stageActorSecretSetMany(removed, { FIRST_KEY: "first", SECOND_KEY: "second" })).toEqual({
      setVars: { FIRST_KEY: "first", SECOND_KEY: "second" },
      unsetKeys: ["KEEP_REMOVED"],
      clearAll: false,
    });
  });

  it("stages each removal once and discards a conflicting value", () => {
    const withValue = stageActorSecretSet(emptyActorSecretChanges(), "OLD_KEY", "replacement");
    const removed = stageActorSecretUnset(withValue, "OLD_KEY");
    const removedAgain = stageActorSecretUnset(removed, "OLD_KEY");

    expect(removedAgain).toEqual({ setVars: {}, unsetKeys: ["OLD_KEY"], clearAll: false });
  });

  it("builds a normal save payload from staged changes", () => {
    const changes = stageActorSecretUnset(
      stageActorSecretSet(emptyActorSecretChanges(), "NEW_KEY", "value"),
      "OLD_KEY",
    );

    expect(buildActorSecretSaveChanges(changes)).toEqual({
      setVars: { NEW_KEY: "value" },
      unsetKeys: ["OLD_KEY"],
      clear: false,
    });
  });

  it("emits only clear when clear all is staged", () => {
    const changes = setActorSecretClearAll(
      stageActorSecretUnset(
        stageActorSecretSet(emptyActorSecretChanges(), "NEW_KEY", "value"),
        "OLD_KEY",
      ),
      true,
    );

    expect(buildActorSecretSaveChanges(changes)).toEqual({
      setVars: {},
      unsetKeys: [],
      clear: true,
    });
  });
});
