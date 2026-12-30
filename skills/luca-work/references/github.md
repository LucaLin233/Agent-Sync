# GitHub

本地 git 改内容，远端对象、认证辅助和状态回读按当前 gh 帮助。改 Agent-Sync 前从 `luca-core` 入口读同步流程。合并、关闭、删除、分支保护、触发流水线须用户明确要求。固定 PR 元数据可按仓库 README 用当前端已审副本 tools/auth-call.py 的 pr-meta，另核 CI 与签名。

默认按仓库限定 GH_TOKEN。细粒度令牌读私库遇 404，同轮说明核路径和权限、提供获准检出等选择。仅确认无法覆盖且账号级令牌适用时，才按明确的单次授权（可预先给出）使用已注入的 GH_TOKEN_CLASSIC，禁止自动回退。轮换或撤销前逐端核引用含设备、平台和 CI，确认无消费者。

私有 Git 只允许一次性管道。先核用户授权、非空 GH_TOKEN、可信 gh、获准 github.com 仓库的 HTTPS origin。单条命令先清空 helper 和目标生效的 extraHeader，关交互及 askpass，再仅用 `gh auth git-credential`，GH_CONFIG_DIR 指向自建空临时目录，用后立即清理。空目录不隔离系统 keyring，不能确认排除保存态、既有 helper 和 keyring 就停。禁止 login、setup-git、改全局配置、调试和令牌进入 argv。

推送和查询先清跟踪调试变量、关终端提示，源头只取必要非秘密字段。发现跟踪先核原因、原操作和副作用，有泄漏立即停并按总控处置。仅确认无泄漏且仍获准、满足重试条件时以最小环境重试一次，记退出码。私库用 `gh api` 回读，raw CDN 可能缓存。

按当前帮助用 `gh pr checks`、`gh run view` 或限时 `gh run watch`，只取必要状态和失败日志。pending 退出码 8 仍在等待，零记录不能判通过。分清 Actions、Commit Status 和 Check Runs，查状态不含重跑、合并或部署。

openclaw/openclaw，MIT 精选改写，Copyright (c) 2026 OpenClaw Foundation。见 ../LICENSE.openclaw.txt 和仓库 skills-sources.md。
