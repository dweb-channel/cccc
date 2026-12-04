# 复算代理指令消融结果

正式结果来自 18 个有效试次，原始求解模型为 Claude Sonnet 5.5，独立裁判为 Claude Opus 5.5。归档使用模型服务实际返回的标识 `claude-sonnet-5-5` 与 `claude-opus-5-5`。正式归档里的 `raw/grades-with-lock` 和 `raw/scorecard-final` 对应同一轮验收。

## 校验交付包

在交付目录运行 `shasum -a 256 -c EVIDENCE.sha256`。用空目录解开运行包后，其中的 `MANIFEST.sha256` 覆盖每份证据文件。清单不对自身求摘要，外层包摘要覆盖清单本身。附带的独立库存包汇集最终 308 个文件、43,937 个单元的清点，以及原始自动提议和消费者依据。独立语义包保留先前封存的两个语义归档原件与内层逐文件摘要。

```sh
run_dir="$(mktemp -d)"
tar -xzf agent-context-run-evidence.tar.gz -C "$run_dir"
(cd "$run_dir" && shasum -a 256 -c MANIFEST.sha256)
```

## 重放原来的 18 份提交

准备含实验基线 `9338e675d862b9ecd8a05f67ed9024533387b5ba` 和两个历史父提交 `ee55d95a49c2f517ec565686d816b9619fb95448`、`d539b3243034f9b794b13de6d4ce350788da3bfd` 的 CCCC Git 仓库。使用 Python 3.11+ 和 Git，指定另一个空的临时目录。运行包里的 `lab/local-inputs.tar.gz` 提供试验当时实际存在的仓库本地指令，不要求本机仍然安装这些技能。

```sh
scratch_dir="$(mktemp -d)"
python3 -B "$run_dir/audit/eval/replay_evidence.py" \
  --evidence "$run_dir" --repo /path/to/4c --scratch "$scratch_dir"
```

脚本重新生成六个无父提交模板，对齐冻结的文件与实际系统上下文，再逐条重放 18 个独立会话里已经成功执行的文件写入。它核对每份改动后的源文件与封存 SHA，随后从日志和原裁判判分重算逐文件暴露、每个试次及中位数。整个正式报表目录逐文件回验，结果写入新临时目录的 `replay-verification.json`。

要重新运行客观探针，可在全新的临时目录重复上述命令并追加 `--reprobe`。这一步需要 Node、npm 及历史锁文件的 npm 缓存。脚本在临时目录执行 `npm ci --offline --ignore-scripts`，用锁定的 Rolldown 1.1.5 编译真实任务会话模块，并生成和检查发行归档。最终依赖集中 i18next 为 26.3.6。基础报表重放无需 npm，也不会调用模型。

## 解释方法附录

- `method/grades-original` 保存首次构造的全部匿名材料及原裁判封存。该次缺少历史项目的一个合法依赖。
- `method/scorecard-initial` 保存早期工作树文本重放结果。Git 对 PowerShell 源文件执行的 CRLF 转换当时未被正确还原，6 次 archive 重放曾被误报。
- `method/scorecard-crlf-repaired` 使用修复后的工作树字节重放首次评分。随后统一补齐历史 npm 锁，在相同 18 份求解输出上重新构建、重新封存并进行独立盲评。只有一个匿名输入包发生变化。
- `raw/grades-with-lock` 保留正式的 18 个匿名补丁、真实编译模块或归档、探针结果和完整裁判记录。`raw/trials` 中的原求解轨迹只保留一份。
- `VERSIONS.json` 区分实报模型、锁中依赖和打包时测得的本机工具版本。`raw/scorecard-final/scorecard.json` 给出正式逐次原始分数。

这些结果适用于两个历史任务、每组 3 次重复、指定模型和该受限文件工具集。重新发起模型请求会产生新的随机样本。已封存判分的确定性重放与新一次模型实验应分别报告。
