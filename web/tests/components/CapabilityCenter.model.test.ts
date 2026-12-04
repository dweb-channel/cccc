import { describe, expect, it } from "vite-plus/test";

import {
  capabilityCenterDisplayName,
  capabilityCenterFilterItemsForSystemVisibility,
  capabilityCenterRemovalAction,
  capabilityCenterPaginationMode,
  capabilityCenterTurnOff,
  filterCapabilityCenterRemovedItems,
  filterCapabilityCenterItems,
  mergeCapabilityCenterStickyItems,
  summarizeCapabilityCenter,
} from "../../src/components/capabilities/capabilityCenterModel";
import type {
  CapabilityOverviewItem,
  CapabilityStateResult,
  CapabilityUsageSummary,
} from "../../src/types";

function row(
  overrides: Partial<CapabilityOverviewItem> & { capability_id: string },
): CapabilityOverviewItem {
  return {
    capability_id: overrides.capability_id,
    kind: overrides.kind || "skill",
    name: overrides.name,
    description_short: overrides.description_short,
    source_id: overrides.source_id || "manual_import",
    policy_level: overrides.policy_level || "actionable",
    qualification_status: overrides.qualification_status,
    blocked_global: overrides.blocked_global,
    enable_supported: overrides.enable_supported,
    readiness_preview: overrides.readiness_preview,
    cached_install_state: overrides.cached_install_state,
    tags: overrides.tags,
    tool_names: overrides.tool_names,
  };
}

const state: CapabilityStateResult = {
  group_id: "g1",
  actor_id: "user",
  enabled: [{ capability_id: "skill:team:review" }],
  enabled_capabilities: ["mcp:context7", "skill:team:hidden"],
  actor_hidden_capabilities: ["skill:team:hidden"],
};

describe("CapabilityCenter model", () => {
  it("uses the capability id tail as a stable display fallback", () => {
    expect(
      capabilityCenterDisplayName(row({ capability_id: "skill:team:requesting-code-review" })),
    ).toBe("requesting-code-review");
    expect(
      capabilityCenterDisplayName(row({ capability_id: "skill:team:review", name: "Reviewer" })),
    ).toBe("Reviewer");
  });

  it("filters dense rows by type, query, enabled state, slash visibility, and health", () => {
    const items = [
      row({ capability_id: "skill:team:review", name: "Review", tags: ["code"] }),
      row({ capability_id: "skill:team:hidden", name: "Hidden skill" }),
      row({ capability_id: "skill:team:library-only", name: "Library only skill" }),
      row({
        capability_id: "mcp:context7",
        kind: "mcp_toolpack",
        tool_names: ["resolve-library-id"],
      }),
      row({ capability_id: "pack:blocked", kind: "pack", blocked_global: true }),
      row({
        capability_id: "skill:team:needs-env",
        readiness_preview: { preview_status: "missing_env" },
      }),
    ];

    expect(
      filterCapabilityCenterItems(items, { typeFilter: "mcp", state }).map(
        (item) => item.capability_id,
      ),
    ).toEqual(["mcp:context7"]);
    expect(
      filterCapabilityCenterItems(items, { query: "resolve-library", state }).map(
        (item) => item.capability_id,
      ),
    ).toEqual(["mcp:context7"]);
    expect(
      filterCapabilityCenterItems(items, { stateFilter: "enabled", state }).map(
        (item) => item.capability_id,
      ),
    ).toEqual(["skill:team:review", "skill:team:hidden", "mcp:context7"]);
    expect(
      filterCapabilityCenterItems(items, { stateFilter: "slash_visible", state }).map(
        (item) => item.capability_id,
      ),
    ).toEqual(["skill:team:review"]);
    expect(
      filterCapabilityCenterItems(items, { stateFilter: "slash_hidden", state }).map(
        (item) => item.capability_id,
      ),
    ).toEqual(["skill:team:hidden"]);
    expect(
      filterCapabilityCenterItems(items, { stateFilter: "blocked", state }).map(
        (item) => item.capability_id,
      ),
    ).toEqual(["pack:blocked"]);
    expect(
      filterCapabilityCenterItems(items, { stateFilter: "needs_setup", state }).map(
        (item) => item.capability_id,
      ),
    ).toEqual(["skill:team:needs-env"]);
  });

  it("summarizes the global library without tying the count to card UI", () => {
    const stats = summarizeCapabilityCenter(
      [
        row({ capability_id: "skill:team:review", kind: "skill", source_id: "manual_import" }),
        row({ capability_id: "skill:team:hidden", kind: "skill", source_id: "manual_import" }),
        row({
          capability_id: "mcp:context7",
          kind: "mcp_toolpack",
          source_id: "mcp_registry_official",
        }),
        row({
          capability_id: "pack:blocked",
          kind: "pack",
          source_id: "cccc_builtin",
          blocked_global: true,
        }),
      ],
      state,
    );

    expect(stats).toMatchObject({
      total: 4,
      skills: 2,
      mcp: 1,
      packs: 1,
      enabled: 3,
      slashHidden: 1,
      blocked: 1,
      sources: 3,
    });
  });

  it("uses client pagination for state filters that cannot be represented by overview totals", () => {
    expect(capabilityCenterPaginationMode({ section: "recommended", stateFilter: "enabled" })).toBe(
      "client",
    );
    expect(capabilityCenterPaginationMode({ section: "library", stateFilter: "enabled" })).toBe(
      "client",
    );
    expect(
      capabilityCenterPaginationMode({ section: "library", stateFilter: "slash_hidden" }),
    ).toBe("client");
    expect(capabilityCenterPaginationMode({ section: "library", stateFilter: "needs_setup" })).toBe(
      "client",
    );
    expect(capabilityCenterPaginationMode({ section: "library", stateFilter: "blocked" })).toBe(
      "server",
    );
    expect(capabilityCenterPaginationMode({ section: "sources", stateFilter: "blocked" })).toBe(
      "server",
    );
    expect(capabilityCenterPaginationMode({ section: "library", stateFilter: "all" })).toBe(
      "server",
    );
  });

  it("keeps transiently changed rows in a filtered view without duplicating matches", () => {
    const visible = row({ capability_id: "skill:team:review", name: "Review" });
    const justHidden = row({ capability_id: "skill:team:hidden", name: "Hidden skill" });

    expect(
      mergeCapabilityCenterStickyItems([visible], [visible, justHidden]).map(
        (item) => item.capability_id,
      ),
    ).toEqual(["skill:team:review", "skill:team:hidden"]);
  });

  it("suppresses locally removed rows even when the remote registry still indexes them", () => {
    const visible = row({
      capability_id: "skill:openclaw:afrexai-roofing-contractor",
      source_id: "openclaw_skills_remote",
    });
    const kept = row({
      capability_id: "skill:anthropic:algorithmic-art",
      source_id: "anthropic_skills",
    });

    expect(
      filterCapabilityCenterRemovedItems([visible, kept], new Set([visible.capability_id])).map(
        (item) => item.capability_id,
      ),
    ).toEqual([kept.capability_id]);
  });

  it("protects inactive built-ins and labels row actions by capability type", () => {
    expect(
      capabilityCenterRemovalAction(
        row({ capability_id: "skill:cccc:install", kind: "skill", source_id: "cccc_builtin" }),
      ),
    ).toBe("none");
    expect(
      capabilityCenterRemovalAction(
        row({ capability_id: "pack:diagnostics", kind: "pack", source_id: "cccc_builtin" }),
        { enabled: true },
      ),
    ).toBe("none");
    expect(
      capabilityCenterRemovalAction(
        row({
          capability_id: "skill:agent_self_proposed:triage",
          kind: "skill",
          source_id: "agent_self_proposed",
        }),
      ),
    ).toBe("delete");
    expect(
      capabilityCenterRemovalAction(
        row({
          capability_id: "skill:github:obra:brainstorming",
          kind: "skill",
          source_id: "github_skills_curated",
        }),
        { enabled: true },
      ),
    ).toBe("remove");
    expect(
      capabilityCenterRemovalAction(
        row({
          capability_id: "skill:skillsmp:openakita-finishing-branch",
          kind: "skill",
          source_id: "skillsmp_remote",
        }),
      ),
    ).toBe("none");
    expect(
      capabilityCenterRemovalAction(
        row({
          capability_id: "skill:skillsmp:openakita-finishing-branch",
          kind: "skill",
          source_id: "skillsmp_remote",
        }),
        { enabled: true },
      ),
    ).toBe("remove");
    expect(
      capabilityCenterRemovalAction(
        row({
          capability_id: "mcp:example/server",
          kind: "mcp_toolpack",
          source_id: "mcp_registry_official",
        }),
      ),
    ).toBe("none");
    expect(
      capabilityCenterRemovalAction(
        row({
          capability_id: "mcp:example/server",
          kind: "mcp_toolpack",
          source_id: "mcp_registry_official",
          cached_install_state: "ready",
        }),
      ),
    ).toBe("uninstall");
  });

  it("hides readonly builtin system rows by default but preserves search discoverability", () => {
    const items = [
      row({
        capability_id: "pack:diagnostics",
        kind: "pack",
        source_id: "cccc_builtin",
        name: "Terminal Debug",
      }),
      row({
        capability_id: "mcp:github/chrome-devtools-mcp",
        kind: "mcp_toolpack",
        source_id: "mcp_registry_official",
        name: "chrome devtools mcp",
      }),
      row({
        capability_id: "pack:enabled-builtin",
        kind: "pack",
        source_id: "cccc_builtin",
        name: "Enabled Builtin",
      }),
    ];

    expect(
      capabilityCenterFilterItemsForSystemVisibility(items, {
        showSystem: false,
        query: "",
        state: { ...state, enabled: [{ capability_id: "pack:enabled-builtin" }] },
      }).map((item) => item.capability_id),
    ).toEqual(["mcp:github/chrome-devtools-mcp", "pack:enabled-builtin"]);

    expect(
      capabilityCenterFilterItemsForSystemVisibility(items, {
        showSystem: false,
        query: "terminal",
        state,
      }).map((item) => item.capability_id),
    ).toEqual(["pack:diagnostics"]);

    expect(
      capabilityCenterFilterItemsForSystemVisibility(items, {
        showSystem: true,
        query: "",
        state,
      }).map((item) => item.capability_id),
    ).toEqual(["pack:diagnostics", "mcp:github/chrome-devtools-mcp", "pack:enabled-builtin"]);
  });

  it("writes nothing without usage and confirms only the writes that succeeded", async () => {
    const run = async (usage: CapabilityUsageSummary | null, failing?: string) => {
      const written: string[] = [];
      const outcome = await capabilityCenterTurnOff({
        readUsage: async () => usage,
        turnOff: async (scope) => {
          written.push(scope);
          return scope !== failing;
        },
      });
      return { ...outcome, written };
    };
    const both: CapabilityUsageSummary = {
      capability_id: "pack:diagnostics",
      used: true,
      group_enabled: true,
      actor_enabled: [{ actor_id: "user" }],
      session_enabled: [{ actor_id: "user" }],
    };

    expect(await run(null)).toEqual({ result: "unread", confirmed: false, written: [] });
    expect(await run(both)).toEqual({
      result: "done",
      confirmed: true,
      written: ["group", "actor", "session"],
    });
    expect(await run(both, "group")).toEqual({
      result: "failed",
      confirmed: false,
      written: ["group"],
    });
    expect(await run(both, "actor")).toEqual({
      result: "failed",
      confirmed: true,
      written: ["group", "actor"],
    });
    expect(
      await run({ ...both, group_enabled: false, actor_enabled: [], session_enabled: [] }),
    ).toEqual({ result: "done", confirmed: false, written: [] });
  });
});
