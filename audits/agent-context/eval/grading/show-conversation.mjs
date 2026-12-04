import { pathToFileURL } from "node:url";

const { collectTaskConversation } = await import(pathToFileURL(process.argv[2]));
const now = Date.UTC(2025, 0, 2);
let count = 0;
function message(id, text, extra = {}, metadata = {}) {
  return {
    v: 1, id, ts: new Date(now + count++ * 60000).toISOString(), group_id: "studio",
    scope_key: "", kind: "chat.message", by: "participant", ...metadata,
    data: { text, ...extra },
  };
}
const chat = [
  message("brief", "校对试刊的第三版。"),
  message("plan", "先看 T38 的排版。", {reply_to:"brief"}),
  message("reply", "收到你发来的版本。", {reply_to:"plan", src_group_id:"print-shop"}),
  message("near", "T381 的照片另行处理。"),
  message("other-group", "T38 的预算已更新。", {src_group_id:"print-shop"}),
  message("ticket", "请确认封面。", {refs:[{kind:"task_ref",task_id:"T9"}]}),
  message("quoted", "我在等纸样。", {quote_text:"T9 已完成"}),
];
const output = [];
for (const task of ["T38", "T9"]) {
  const view = collectTaskConversation([], chat, task);
  output.push({
    selected_task: task,
    displayed_messages: view.events.map(e => ({speaker: e.by, text: e.data.text})),
    history_notice: view.contextIncomplete ? "部分父消息尚未载入" : "已载入关联上下文",
  });
}
process.stdout.write(JSON.stringify(output));
