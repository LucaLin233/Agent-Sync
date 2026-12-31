# T3 Code · 复用现有角色

沿用 T3 自带的实例选择和平台派发，不加切换拦截。日常换上游时，选择同一行的另一个实例。普通 Codex 实例照常保留。

| 用途 | CCHP | CCH |
| --- | --- | --- |
| 总控调度 | cchp-dispatch | cch-dispatch |
| 任务执行 | cchp-implement | cch-implement |
| 独立审查 | cchp-review | cch-review |

以下是 T3 v0.1.18 和 Codex CLI 0.180.0 的离线配置示例。在 Agent-Sync 仓库根执行，复用现有渲染器生成六个实例的启动参数片段。仅包含仓库公开角色正文。输出到标准输出，不写配置。

```sh
python3 -B tools/link-install.py --checkout "$PWD" --render-paseo-profile-prompts cchp cch |
python3 -IB -c '
import json, shlex, sys
profiles = json.load(sys.stdin)
expected = {g + "-" + r for g in ("cchp", "cch") for r in ("dispatch", "implement", "review")}
if profiles.keys() != expected or not all(isinstance(v, str) and v.strip() for v in profiles.values()):
    sys.exit("请检查渲染结果")
print(json.dumps({k: "-c " + shlex.quote("developer_instructions=" + json.dumps(v, ensure_ascii=False))
                  for k, v in profiles.items()}, ensure_ascii=False, indent=2))
'
```

输出按实例 ID 取 JSON 解码后的值。它只提供角色参数，保留各实例原有上游、模型和 OnlyBoxes 参数，勿覆盖整项配置或重复添加同名参数。不要把私人提示词或凭据放进启动参数。

平台派发沿用 `delegate_task`，用 `target.providerInstanceId` 指定实例。共享 Codex Home 时，恢复旧线程可能沿用原指令。更新角色正文后用新线程核对。

示例未启用 T3 受管身份。实际平台派发与上游切换仍待联调。
