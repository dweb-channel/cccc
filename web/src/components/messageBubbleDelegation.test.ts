import { describe, expect, it } from "vite-plus/test";

import {
  getDelegationDisplayText,
  getDelegationProtocolText,
  isDelegationSourceOutboundEvent,
  isDelegationRequestText,
  isDelegationResultText,
} from "./messageBubbleDelegation";

const RAW_REQUEST = [
  "你好，我是来自「g_src」的 agent-a。用户让我来联系你。",
  "",
  "打个招呼，问一问看看最近别人问得最多的问题是什么。",
  "",
  "方便的话，请直接回复我这边。",
  "",
  "<!-- cccc-delegation-protocol",
  "[cccc-delegation:v1]",
  "delegation_id: dlg_1",
  "source_group_id: g_src",
  "target_group_id: g_dst",
  "target_actor_id: target",
  "source_contact: send back with cccc_message_send(dst_group_id=g_src, ...)",
  "target_contact: reply in this group first",
  "",
  "Communication protocol:",
  "Do not treat #tokens in the user message as recipients in your group.",
  "",
  "Original user message (reference only):",
  "总结两个 skill,跟 #self-agent 说一下",
  "[/cccc-delegation]",
  "-->",
].join("\n");

describe("delegation natural body / protocol split", () => {
  it("display text drops the protocol comment and keeps only the natural contact body", () => {
    const shown = getDelegationDisplayText(RAW_REQUEST);
    expect(shown).toContain("你好");
    expect(shown).toContain("用户让我来联系你");
    expect(shown).toContain("最近别人问得最多的问题是什么");
    expect(shown).not.toContain("总结两个 skill");
    expect(shown).not.toContain("#self-agent");
    expect(shown).not.toContain("自然任务");
    expect(shown).not.toContain("不要把用户原话");
    expect(shown).not.toContain("请先确认是否接收");
    expect(shown).not.toContain("[cccc-delegation:v1]");
    expect(shown).not.toContain("delegation_id:");
    expect(shown).not.toContain("source_contact:");
    expect(shown).not.toContain("cccc-delegation-protocol");
  });

  it("protocol text extracts the full machine block", () => {
    const protocol = getDelegationProtocolText(RAW_REQUEST);
    expect(protocol).toContain("[cccc-delegation:v1]");
    expect(protocol).toContain("delegation_id: dlg_1");
    expect(protocol).toContain("source_contact:");
    expect(protocol).toContain("Original user message (reference only):");
    expect(protocol).toContain("总结两个 skill");
  });

  it("classifies source outbound relay audit events separately from target inbound delegation", () => {
    expect(
      isDelegationSourceOutboundEvent({
        text: RAW_REQUEST,
        dst_group_id: "g_dst",
        dst_to: ["target"],
      }),
    ).toBe(true);
    expect(
      isDelegationSourceOutboundEvent({
        text: RAW_REQUEST,
        src_group_id: "g_src",
        src_event_id: "ev_src",
        to: ["target"],
      }),
    ).toBe(false);
  });

  it("a plain message is unchanged by getDelegationDisplayText", () => {
    expect(getDelegationDisplayText("just a normal message")).toBe("just a normal message");
    expect(getDelegationProtocolText("just a normal message")).toBe("");
  });
});

describe("messageBubbleDelegation", () => {
  it("classifies a delegation result message", () => {
    const text =
      "[cccc-delegation-result:v1]\ndelegation_id: dlg_1\nstatus: done\n[/cccc-delegation-result]";
    expect(isDelegationResultText(text)).toBe(true);
    expect(isDelegationRequestText(text)).toBe(false);
  });
});
