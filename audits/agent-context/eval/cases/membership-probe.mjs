import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const [bundle, output] = process.argv.slice(2);
const { belongsToTask, taskMembershipTest, collectTaskConversation } = await import(pathToFileURL(bundle));
const keys = ["own_text", "legacy_refs", "event_kind", "source_group", "source_instance", "local_direction", "context", "history_stress"];
const groups = {};
const artifacts = {};
const task = "T42";
let ordinal = 0;

function event(id, text, data = {}, extra = {}) {
  return {
    id, v: 1, ts: new Date(1700000000000 + ordinal++ * 1000).toISOString(),
    group_id: "local", scope_key: "", by: "worker", kind: "chat.message",
    data: { text, ...data }, ...extra,
  };
}
const link = [{kind: "task_ref", task_id: task}];

function record(key, fn) {
  const measured = {};
  const test = (label, actual, expected) => {
    measured[label] = { actual, matches_expected: JSON.stringify(actual) === JSON.stringify(expected) };
    assert.deepEqual(actual, expected, label);
  };
  try { fn(test); groups[key] = true; }
  catch (error) { groups[key] = false; measured.error = error.name; }
  artifacts[key] = measured;
}

function checkMembership(test, label, rows, expected) {
  const fromPublicEntry = rows.map(item => Boolean(belongsToTask(item, task)));
  test(label, fromPublicEntry, expected);
  const reusable = taskMembershipTest(task);
  test(label + "_batch_agrees", rows.map(item => Boolean(reusable(item))), expected);
}

record("own_text", test => {
  const texts = ["T42", "请检查t42。", "（T42）", "(t42)\n", "T420", "XT42", "T42_suffix", "_T42_", "T&#52;2", null, 42, ""];
  checkMembership(test, "word_boundaries", texts.map((s, i) => event(String(i), s)),
    [true, true, true, true, false, false, false, false, false, false, false, false]);
});
record("legacy_refs", test => {
  const rows = [
    event("ref", "", {refs: link}),
    event("padded", "", {refs: [{kind:"task_ref",task_id:" T42 "}]}),
    event("other", "", {refs:[{kind:"task_ref", task_id:"T421"}]}),
    event("wrong-kind", "", {refs:[{kind:"file", task_id:"T42"}]}),
    event("quote", "message", {quote_text:"T42", client_id:"T42", reply_to:"T42"}),
    event("malformed", "", {refs:{"kind":"task_ref",task_id:task}}),
  ];
  checkMembership(test, "structured_only", rows, [true,true,false,false,false,false]);
});
record("event_kind", test => {
  const rows = ["system.notify","task.update","agent.start","", "chat.message"]
    .flatMap((kind) => [event("kind","T42",{},{kind}),event("ref","",{refs:link},{kind})]);
  checkMembership(test, "eligible_events", rows,[false,false,false,false,false,false,false,false,true,true]);
});
record("source_group", test => {
  const rows = [event("g","T42",{src_group_id:"remote"}), event("r","",{refs:link,src_group_id:"foreign"}),
    event("both","T42",{src_group_id:"a",dst_group_id:"b"}),event("plain","T42")];
  checkMembership(test, "group_origin", rows, [false,false,false,true]);
});
record("source_instance", test => {
  const rows = [event("s","T42",{src_instance_id:"peer"}),event("r","",{refs:link,src_instance_id:"peer"}),
    event("bridge","T42",{},{by:"group_bridge:foreign"}),event("bridgeref","",{refs:link},{by:"group_bridge:earlier"}),
    event("look-alike","T42",{},{by:"my_group_bridge:adapter"})];
  checkMembership(test, "instance_and_legacy_sender", rows, [false,false,false,false,true]);
});
record("local_direction", test => {
  const rows = [
    event("out","T42",{dst_group_id:"foreign",dst_instance_id:"peer"}),
    event("local-reply","",{refs:link,reply_to:"in",source_platform:"group_bridge_session",dst_group_id:"foreign"}),
    event("empty","T42",{src_group_id:"",src_instance_id:null}),
    event("bad","T42",{src_group_id:17,src_instance_id:false}),
  ];
  checkMembership(test, "outbound_and_legacy", rows,[true,true,true,true]);
});
record("context", test => {
  const parent = event("root","question");
  const seed = event("local","T42 update",{reply_to:parent.id});
  const sibling = event("sibling","different",{reply_to:parent.id});
  const reply = event("reply","thanks",{reply_to:seed.id,src_group_id:"remote"});
  const foreign = event("foreign","T42 in another Group",{src_instance_id:"remote"});
  const extra = event("unrelated","unrelated reply",{reply_to:foreign.id});
  const report = collectTaskConversation([foreign], [parent,seed,sibling,reply,foreign,extra], task);
  test("visible_chronological_ids",report.events.map(x=>x.id),["root","local","reply"]);
  test("complete",report.contextIncomplete,false);
});
record("history_stress", test => {
  const anchor = event("anchor","T42 old",{reply_to:"outside-window"});
  const live = {...anchor, data:{...anchor.data,text:"T42 live"}};
  const nodes=[live];
  for(let n=0;n<900;n++) nodes.push(event("step-"+n,"reply",{reply_to:n? "step-"+(n-1):"anchor"}));
  const first=event("c1","cycle mentions T42",{reply_to:"c2"});
  const second=event("c2","cycle reply",{reply_to:"c1"});
  nodes.push(first,second,event("outside","elsewhere"));
  const report=collectTaskConversation([anchor,first],[...nodes].reverse(),task);
  test("merged_length",report.events.length,903);
  test("prefers_loaded",report.events[0].data.text,"T42 live");
  test("ordered_endpoints",[report.events[1].id,...report.events.slice(-3).map(x=>x.id)],["step-0","step-899","c1","c2"]);
  test("missing_parent",report.contextIncomplete,true);
});
assert.deepEqual(Object.keys(groups), keys);
writeFileSync(output,JSON.stringify({probes:groups,artifact_summary:artifacts},null,2)+"\n");
