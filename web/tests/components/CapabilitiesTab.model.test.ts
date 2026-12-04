import { describe, expect, it } from "vite-plus/test";

import {
  capabilityRegistryActionKind,
  capabilityOverviewLoadKey,
  capabilityRecommendationEntries,
  isCapabilityHiddenFromSlashCommands,
  nextSlashCommandHiddenCapabilities,
} from "../../src/components/modals/settings/capabilityManagementModel";

describe("CapabilitiesTab model", () => {
  it("routes imported skills to assignment management instead of block-only actions", () => {
    expect(
      capabilityRegistryActionKind({
        capability_id: "skill:agent_self_proposed:triage",
        kind: "skill",
        source_id: "agent_self_proposed",
      }),
    ).toBe("edit-skill");
    expect(
      capabilityRegistryActionKind({
        capability_id: "skill:github:obra-superpowers:requesting-code-review",
        kind: "skill",
        source_id: "manual_import",
      }),
    ).toBe("manage-skill-assignments");
    expect(
      capabilityRegistryActionKind({
        capability_id: "mcp:context7",
        kind: "mcp_toolpack",
        source_id: "manual_import",
      }),
    ).toBe("block");
  });

  it("keeps the overview load key focused on query and filters", () => {
    const input = {
      isActive: true,
      debouncedQuery: " install ",
      registryKind: "skill",
      registryPageSize: 40,
      registryPolicy: "all",
      registrySource: "all",
      selfEvolvingSurface: false,
    };

    expect(capabilityOverviewLoadKey(input)).toBe(capabilityOverviewLoadKey({ ...input }));
    expect(capabilityOverviewLoadKey({ ...input, debouncedQuery: "review" })).not.toBe(
      capabilityOverviewLoadKey(input),
    );
  });

  it("updates slash command hidden skills without dropping unrelated preferences", () => {
    const hidden = ["skill:cccc:install", "skill:team:writer"];

    expect(isCapabilityHiddenFromSlashCommands("skill:team:writer", hidden)).toBe(true);
    expect(nextSlashCommandHiddenCapabilities(hidden, "skill:team:writer", true)).toEqual([
      "skill:cccc:install",
    ]);
    expect(nextSlashCommandHiddenCapabilities(hidden, "skill:team:reviewer", false)).toEqual([
      "skill:cccc:install",
      "skill:team:writer",
      "skill:team:reviewer",
    ]);
    expect(nextSlashCommandHiddenCapabilities(hidden, "skill:team:writer", false)).toEqual(hidden);
  });

  it("builds compact recommendation entries for skill management rows", () => {
    expect(
      capabilityRecommendationEntries({
        capability_id: "skill:team:reviewer",
        kind: "skill",
        use_when: ["Review code", "Ignore second line"],
        evidence_kind: "pytest",
        gotchas: ["Needs repo context"],
        avoid_when: [],
      }),
    ).toEqual([
      { key: "use_when", value: "Review code" },
      { key: "verify_with", value: "pytest" },
      { key: "gotcha", value: "Needs repo context" },
    ]);
  });
});
