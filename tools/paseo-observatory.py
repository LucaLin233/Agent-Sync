#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Paseo 观测台（Agent Observatory）报告的固定窄入口。

只做的事：经官方 @getpaseo/client 连接已核本地 daemon，读报告、按显式选择的
finding 状态写一次反馈并回读，或对改进建议做同样的按 actionId 校验与回读。

用法：
  paseo-observatory.py report list   --server-id ID [--agent-id ID]
  paseo-observatory.py report show   --server-id ID --job-id JOB [--details]
  paseo-observatory.py suggestion list
  paseo-observatory.py suggestion show --job-id JOB [--details]
  paseo-observatory.py finding dry-run   --server-id ID --job-id JOB --finding-id F --status S
  paseo-observatory.py finding close     --server-id ID --job-id JOB --finding-id F --status S
  paseo-observatory.py finding verify    --server-id ID --job-id JOB --finding-id F
  paseo-observatory.py suggestion dry-run --server-id ID --job-id JOB --action-id A --status S
  paseo-observatory.py suggestion close   --server-id ID --job-id JOB --action-id A --status S
  paseo-observatory.py suggestion verify  --server-id ID --job-id JOB --action-id A
  paseo-observatory.py inventory [--agent-id ID] [--batch-timeout S]
  paseo-observatory.py feedback dry-run --item '{"kind":"finding","jobId":J,"entryId":E,"status":S}' [...]
  paseo-observatory.py feedback apply   --item '{"kind":"finding","jobId":J,"entryId":E,"status":S}' [...]
  paseo-observatory.py timeline summary --agent-id UUID --limit N   # 仅 --owner-socket

设计约束（与报告 closeout-channel-friction、inline-rpc-repetition、
credential-env-inheritance 对应）：
- 固定动作与固定 RPC 方法名；无任意 URL、命令、方法名或表达式入口。
- 目标只接受显式回环 IP（127.0.0.1 或 [::1]）加端口，或显式本机 owner socket
  绝对路径（由 --owner-socket 传入，来源为已核同一 daemon 的官方 ownerEndpoint）；
  连接后必须核 serverId 等于 --server-id，不符即停。不解析 localhost，避免宿主解析
  到非回环地址。owner socket 不读取也不传递 PASEO_PASSWORD。
- 子进程环境从零重建，只给 PATH 与按名获准注入的 PASEO_PASSWORD；不继承父环境。
- 默认只输出稳定 JSON 一行，字段仅 ID、状态、时间、公开枚举和计数；显式 `--details`
  只追加有界脱敏文本和可定位引用 ID；不回显报告正文、原始证据、日志、配置、连接
  信息或 SDK 错误原文。
- inventory 是显式只读全量清点：先用 list/history 返回的已知 ID 定位，再逐条读取
  当前可读报告与已完成建议；单次 RPC 受 --timeout，全批受 --batch-timeout。个别
  已列对象后续不可用会带 jobId 记入 issues 并标记 complete=false，不以零代替。
- report list 在清单自报 available:false 或缺少 jobs 数组时输出 ok:false 与对应
  code、count=null，不以成功零条表示不可用；合法空清单仍为 ok:true/count=0。
  为兼容只按退出码判断 RPC 是否完成的调用者，这两种不可用仍返回 0。
- dry-run 只发读调用，零写；close 由显式动作、条目与目标状态表达意图，回执不明时
  先回读、不重写。feedback 按报告分组：dry-run 每组只读一次；apply 写前每组只读
  一次，逐项调用官方反馈 RPC，成功或回执不明后每个受影响报告只回读一次并核所有
  原 ID；部分失败不盲重投。现版反馈回包是 job 本身，旧版是 {job}，均须精确匹配
  jobId；回执不明按原报告回读，不重写。组写前读取或写后回读出现 job_id_mismatch
  时保留退出码 5 与原机器码、停止后续组且不重试已触发的回读；组写前共同环境门禁
  在 dry-run/apply 都保留退出码 2 与 daemon_capability_missing。来源反馈有项但状态
  缺失或不属本类枚举时以 source_status_invalid 拒绝该项，读投影输出 null。
- 明细只在显式 `--details` 时附加：固定字段与长度上限，只含公开枚举、经插件生成
  源头脱敏后截断的标题/处置要点和可定位引用 ID；不转发 raw、原始证据、日志、异常
  文本或任意字段，也不改变凭据传递边界。
- 版本不作静态门禁：CLI 只核官方包身份、其自带 SDK 包与入口；连接后按 server_info 的
  serverId 与 features.plugins 能力位判定，缺失在首次 RPC 前停止。
- 退出码：0 成功且已核实；1 参数/输入不合法；2 环境（CLI/SDK/Node/daemon 能力）不合格；
  3 需要认证或认证失败；4 daemon 身份不符；5 写入后回读不符或不明，或清点不完整。
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time

FINDING_STATUSES = ("open", "resolved", "false_positive")
SUGGESTION_STATUSES = ("open", "adopted", "done", "dismissed")
FINDING_SEVERITIES = ("high", "medium", "low")
FINDING_CATEGORIES = ("failure", "loop", "efficiency", "coordination", "quality")
SUGGESTION_SCOPES = ("instructions", "workflow", "profile", "project", "code", "tooling")
SUGGESTION_IMPACTS = FINDING_SEVERITIES
SUGGESTION_EFFORTS = ("small", "medium", "large")
SUGGESTION_JOB_STATUSES = ("queued", "collecting", "analyzing", "completed", "failed", "canceled", "skipped")
SUGGESTION_TRIGGERS = ("manual", "auto")
DETAIL_TITLE_MAX, DETAIL_TEXT_MAX, DETAIL_STEP_MAX = 160, 240, 160
DETAIL_STEPS_MAX, DETAIL_REFS_MAX, DETAIL_REF_MAX = 3, 6, 160
REF_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:#/@-]{0,159}")
RPC_PLUGIN = "agent-observatory"
REQUIRED_DAEMON_FEATURE = "plugins"
# 可确认影响所有后续组的共有环境门禁；单组 RPC 结果缺失、超时等仍只阻塞该组。
SHARED_ENV_GATES = ("daemon_capability_missing", "node_unresolved")
# 固定方法白名单：run_bridge 只放行这里登记的方法，读/写分类供调用方核对。
METHODS = {
    "observatory.insights.list": "read",
    "observatory.insights.report": "read",
    "observatory.insights.suggestions": "read",
    "observatory.insights.feedback": "write",
    "observatory.insights.action-feedback": "write",
}
LOOPBACK = re.compile(r"^(?:127\.0\.0\.1|\[::1\]):\d{1,5}$")
AGENT_UUID_RE = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
TIMELINE_LIMIT_MAX = 50

RC_OK, RC_INPUT, RC_ENV, RC_AUTH, RC_IDENTITY, RC_VERIFY = 0, 1, 2, 3, 4, 5

NODE_BRIDGE = r"""
const fs = require('node:fs');
const path = require('node:path');
const req = JSON.parse(fs.readFileSync(0, 'utf8'));
const clientPkg = path.join(req.cliRoot, 'node_modules', '@getpaseo', 'client');
const { createHostClient } = require(path.join(clientPkg, 'dist', 'node', 'index.js'));
(async () => {
  const config = {
    clientId: 'agent-sync-paseo-observatory',
    clientType: 'cli',
    connectTimeoutMs: req.timeoutMs,
    reconnect: { enabled: false },
  };
  if (req.usePassword && process.env.PASEO_PASSWORD) config.password = process.env.PASEO_PASSWORD;
  const client = createHostClient(req.target, config);
  const out = { stage: 'connect' };
  try {
    await client.connect();
    const info = client.getLastServerInfoMessage() || null;
    out.serverId = info && typeof info.serverId === 'string' ? info.serverId : null;
    out.daemonVersion = info && typeof info.version === 'string' ? info.version : null;
    const expectedServerId = typeof req.serverId === 'string' ? req.serverId : '';
    if (!expectedServerId.trim() || !out.serverId || out.serverId !== expectedServerId) {
      process.stdout.write(JSON.stringify({ ok: false, code: 'identity_mismatch', stage: 'identity',
        serverId: out.serverId, daemonVersion: out.daemonVersion }));
      return;
    }
    // server_info.features 是 daemon 自报的公开能力位；缺插件能力时在首次 RPC 前停，
    // 不比对固定版本号，也不把客户端版本当作服务端支持。
    const features = info && typeof info.features === 'object' && info.features ? info.features : {};
    if (features[req.requiredFeature] !== true) {
      process.stdout.write(JSON.stringify({ ok: false, code: 'capability_missing', stage: 'identity',
        serverId: out.serverId, daemonVersion: out.daemonVersion }));
      return;
    }
    out.stage = 'rpc';
    const results = [];
    for (const call of req.calls) {
      if (!req.allowedMethods.includes(call.method)) {
        process.stdout.write(JSON.stringify({ ok: false, code: 'method_not_allowed', stage: 'rpc' }));
        return;
      }
      results.push(await client.invokePluginRpc(req.plugin, call.method, call.input));
    }
    process.stdout.write(JSON.stringify({ ok: true, serverId: out.serverId,
      daemonVersion: out.daemonVersion, results }));
  } catch (error) {
    // 0.17.4 的 DaemonAuthenticationError 只带 name 和 reason，没有 code。
    const name = error && typeof error === 'object' ? error.name : '';
    const reason = error && typeof error === 'object' ? error.reason : '';
    const authFailure = name === 'DaemonAuthenticationError'
      && (reason === 'password_required' || reason === 'incorrect_password');
    process.stdout.write(JSON.stringify({ ok: false,
      code: authFailure ? 'auth' : (out.stage === 'rpc' ? 'rpc_error' : 'connect_error'),
      stage: out.stage }));
  } finally {
    try { await client.close(); } catch (_) { /* 关闭失败不改变已得结论 */ }
  }
})();
"""


NODE_TIMELINE_BRIDGE = r"""
const fs = require('node:fs');
const path = require('node:path');
const req = JSON.parse(fs.readFileSync(0, 'utf8'));
const clientPkg = path.join(req.cliRoot, 'node_modules', '@getpaseo', 'client');
const { createHostClient } = require(path.join(clientPkg, 'dist', 'node', 'index.js'));

// 只输出计数和已核安全字段；原始时间线、正文、工具 detail 与异常都留在本进程内。
const TYPES = new Set([
  'user_message', 'assistant_message', 'reasoning', 'tool_call', 'todo',
  'error', 'notification', 'compaction', 'plugin', 'provider_switch',
]);
const TOOL_STATUSES = new Set(['running', 'completed', 'failed', 'canceled']);
const TEXT_FIELDS = {
  user_message: ['text'], assistant_message: ['text'], reasoning: ['text'],
  error: ['message'], notification: ['message'],
};
const DETAIL_FIELDS = {
  shell: ['command', 'output'], read: ['content'],
  edit: ['oldString', 'newString', 'unifiedDiff'], write: ['content'],
  search: ['query', 'content'], fetch: ['prompt', 'result'],
  worktree_setup: ['log'], sub_agent: ['description', 'log'],
  plain_text: ['text'], plan: ['text'],
};
const TOOL_NAMES_MAX = 32;
const TOOL_NAME_RE = /^[A-Za-z0-9_.:/@-]{1,80}$/;
const TRUNCATED_RE = /(?:…|\.\.\.)?\[truncated(?:\s[^\]]*)?\]/g;
const MESSAGE_TRUNCATED_RE = /\[Message truncated\]/g;
const IMAGE_RE = /\[image\]/g;

function placeholderCounts(text) {
  return {
    truncated: (text.match(TRUNCATED_RE) || []).length + (text.match(MESSAGE_TRUNCATED_RE) || []).length,
    image: (text.match(IMAGE_RE) || []).length,
  };
}
function emptyTextStats() {
  return { stringFieldsCovered: 0, length: 0, truncated: 0, image: 0 };
}
function addString(acc, value) {
  if (typeof value !== 'string') return;
  acc.stringFieldsCovered += 1;
  acc.length += value.length;
  const p = placeholderCounts(value);
  acc.truncated += p.truncated;
  acc.image += p.image;
}
function sortedObject(obj) {
  return Object.fromEntries(Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
function nonNegativeInt(value) {
  return Number.isInteger(value) && value >= 0 ? value : null;
}
function boolOrNull(value) {
  return typeof value === 'boolean' ? value : null;
}
function summarizeTimeline(result, limit, agentId) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return { ok: false, code: 'timeline_result_missing' };
  }
  if (result.error !== null && result.error !== undefined && result.error !== '') {
    return { ok: false, code: 'timeline_fetch_error' };
  }
  if (result.agentId !== agentId) return { ok: false, code: 'agent_id_mismatch' };
  if (result.projection !== 'projected') return { ok: false, code: 'timeline_projection_unexpected' };
  if (result.direction !== 'tail') return { ok: false, code: 'timeline_direction_unexpected' };
  if (!Array.isArray(result.entries)) return { ok: false, code: 'timeline_entries_missing' };
  if (result.entries.length > limit) return { ok: false, code: 'timeline_entries_exceed_limit' };

  const typeCounts = {};
  const toolNames = Object.create(null);
  const toolStatusCounts = {};
  const toolText = Object.assign(emptyTextStats(), { knownDetailItems: 0, unknownDetailItems: 0 });
  const textByType = {};
  let shapeIssues = 0;
  let nonObjectEntries = 0;

  for (const entry of result.entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      nonObjectEntries += 1;
      continue;
    }
    const item = entry.item;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      shapeIssues += 1;
      continue;
    }
    const itemType = item.type;
    if (typeof itemType !== 'string' || !TYPES.has(itemType)) {
      shapeIssues += 1;
      continue;
    }
    typeCounts[itemType] = (typeCounts[itemType] || 0) + 1;
    if (itemType === 'tool_call') {
      const detail = item.detail;
      const detailType = detail && typeof detail === 'object' && !Array.isArray(detail)
        ? detail.type : null;
      if (typeof detailType === 'string' && Object.prototype.hasOwnProperty.call(DETAIL_FIELDS, detailType)) {
        toolText.knownDetailItems += 1;
        for (const field of DETAIL_FIELDS[detailType]) addString(toolText, detail[field]);
      } else {
        toolText.unknownDetailItems += 1;
      }
      if (typeof item.name === 'string' && TOOL_NAME_RE.test(item.name)) {
        toolNames[item.name] = (toolNames[item.name] || 0) + 1;
      }
      if (typeof item.status === 'string' && TOOL_STATUSES.has(item.status)) {
        toolStatusCounts[item.status] = (toolStatusCounts[item.status] || 0) + 1;
      }
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(TEXT_FIELDS, itemType)) {
      if (!textByType[itemType]) textByType[itemType] = emptyTextStats();
      for (const field of TEXT_FIELDS[itemType]) addString(textByType[itemType], item[field]);
    }
  }

  const boundedNames = Object.entries(toolNames)
    .sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, TOOL_NAMES_MAX);
  const window = result.window && typeof result.window === 'object' && !Array.isArray(result.window)
    ? result.window : {};
  return {
    ok: true,
    summary: {
      agentId,
      direction: result.direction,
      projection: result.projection,
      page: {
        hasOlder: boolOrNull(result.hasOlder),
        hasNewer: boolOrNull(result.hasNewer),
        reset: boolOrNull(result.reset),
        staleCursor: boolOrNull(result.staleCursor),
        gap: boolOrNull(result.gap),
        window: {
          minSeq: nonNegativeInt(window.minSeq),
          maxSeq: nonNegativeInt(window.maxSeq),
          nextSeq: nonNegativeInt(window.nextSeq),
        },
      },
      entries: {
        requestedLimit: limit,
        entriesReturned: result.entries.length,
        entriesCovered: Object.values(typeCounts).reduce((a, b) => a + b, 0),
        nonObjectEntries,
        shapeIssues,
        typeCounts: sortedObject(typeCounts),
        toolNameCounts: Object.fromEntries(boundedNames),
        toolNameCountsTruncated: Object.keys(toolNames).length > boundedNames.length,
        toolStatusCounts: sortedObject(toolStatusCounts),
        toolText: {
          knownDetailItems: toolText.knownDetailItems,
          unknownDetailItems: toolText.unknownDetailItems,
          stringFieldsCovered: toolText.stringFieldsCovered,
          length: toolText.length,
          truncated: toolText.truncated,
          image: toolText.image,
        },
        textByType: sortedObject(textByType),
      },
    },
  };
}

(async () => {
  const config = {
    clientId: 'agent-sync-paseo-observatory',
    clientType: 'cli',
    connectTimeoutMs: req.timeoutMs,
    reconnect: { enabled: false },
  };
  const client = createHostClient(req.target, config);
  const out = { stage: 'connect' };
  try {
    await client.connect();
    const info = client.getLastServerInfoMessage() || null;
    out.serverId = info && typeof info.serverId === 'string' ? info.serverId : null;
    const expectedServerId = typeof req.serverId === 'string' ? req.serverId : '';
    if (!expectedServerId.trim() || !out.serverId || out.serverId !== expectedServerId) {
      process.stdout.write(JSON.stringify({ ok: false, code: 'identity_mismatch', stage: 'identity' }));
      return;
    }
    if (typeof client.fetchAgentTimeline !== 'function') {
      process.stdout.write(JSON.stringify({ ok: false, code: 'timeline_unsupported', stage: 'identity' }));
      return;
    }
    out.stage = 'timeline';
    const result = await client.fetchAgentTimeline(req.agentId, {
      direction: 'tail', limit: req.limit, projection: 'projected',
    });
    const summary = summarizeTimeline(result, req.limit, req.agentId);
    process.stdout.write(JSON.stringify(Object.assign({ serverId: out.serverId }, summary)));
  } catch (error) {
    const name = error && typeof error === 'object' ? error.name : '';
    const reason = error && typeof error === 'object' ? error.reason : '';
    const authFailure = name === 'DaemonAuthenticationError'
      && (reason === 'password_required' || reason === 'incorrect_password');
    process.stdout.write(JSON.stringify({ ok: false,
      code: authFailure ? 'auth' : (out.stage === 'timeline' ? 'timeline_error' : 'connect_error'),
      stage: out.stage }));
  } finally {
    try { await client.close(); } catch (_) { /* 关闭失败不改变已得结论 */ }
  }
})();
"""


class Fail(Exception):
    """固定类别失败：只带类别，不带原文。"""

    def __init__(self, rc, code):
        super().__init__(code)
        self.rc, self.code = rc, code


def child_env(allow_password):
    """从零构造子进程环境：只给 PATH 与按名获准的 PASEO_PASSWORD。"""
    env = {"PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin")}
    if allow_password:
        value = os.environ.get("PASEO_PASSWORD")
        if value:
            env["PASEO_PASSWORD"] = value
    return env


def validate_target(target):
    if not LOOPBACK.match(target or ""):
        raise Fail(RC_INPUT, "target_not_loopback")
    port = int(target.rsplit(":", 1)[1])
    if port < 1 or port > 65535:
        raise Fail(RC_INPUT, "target_port_invalid")
    return target


def validate_server_id(value):
    """serverId 必须是非空且非全空白的显式期望值，不改写调用方给出的非空值。"""
    if not isinstance(value, str) or not value.strip():
        raise Fail(RC_INPUT, "server_id_invalid")
    return value


def validate_owner_socket(path):
    """只接受已核 daemon 官方 ownerEndpoint 的绝对本机 socket 路径。"""
    if not isinstance(path, str) or not path or "\x00" in path or not os.path.isabs(path):
        raise Fail(RC_INPUT, "owner_socket_invalid")
    if len(path.encode("utf-8")) > 107:
        raise Fail(RC_INPUT, "owner_socket_invalid")
    return path


def _read_manifest(cli_root):
    try:
        with open(os.path.join(cli_root, "package.json"), "rb") as handle:
            return json.loads(handle.read().decode("utf-8"))
    except (OSError, ValueError):
        return None


def resolve_cli(explicit):
    """解析已核的 Paseo CLI 包根，并同时校验 CLI 与 SDK 版本及 SDK 入口。

    只读 argv 给的路径，不读环境、配置或保存态。接受 @getpaseo/cli 包根目录，或其
    bin 下的可执行文件路径；版本管理器（如 mise）的转发 shim 不是真实入口，会
    按解析失败处理而不是被猜成包根。
    """
    if not explicit:
        raise Fail(RC_INPUT, "paseo_cli_required")
    candidate = os.path.realpath(explicit)
    candidates = [candidate]
    if os.path.isfile(candidate):
        candidates.append(os.path.realpath(os.path.join(os.path.dirname(candidate), "..")))
    for cli_root in candidates:
        pkg = _read_manifest(cli_root) if os.path.isdir(cli_root) else None
        if not pkg or pkg.get("name") != "@getpaseo/cli":
            continue
        sdk_root = os.path.join(cli_root, "node_modules", "@getpaseo", "client")
        sdk_pkg = _read_manifest(sdk_root) if os.path.isdir(sdk_root) else None
        if not sdk_pkg or sdk_pkg.get("name") != "@getpaseo/client":
            raise Fail(RC_ENV, "sdk_package_missing")
        # 只要求 CLI 自带的官方客户端包与入口存在；固定 release 会在正常升级后误伤。
        # 兼容性由连接后 daemon 自报的能力位判定，不以包版本号冒充能力或实测。
        if not isinstance(sdk_pkg.get("version"), str) or not sdk_pkg.get("version"):
            raise Fail(RC_ENV, "sdk_package_invalid")
        if not os.path.isfile(os.path.join(sdk_root, "dist", "node", "index.js")):
            raise Fail(RC_ENV, "sdk_entry_missing")
        return cli_root
    raise Fail(RC_ENV, "paseo_cli_not_package")


def run_bridge(cli_root, target, server_id, calls, allow_password, timeout_s, node=None):
    """以最小环境调用官方 SDK 桥；请求经 stdin 传递，不进 argv。"""
    node = node or shutil.which("node")
    if not node or not os.path.isfile(node):
        raise Fail(RC_ENV, "node_unresolved")
    request = json.dumps({
        "cliRoot": cli_root, "target": target, "serverId": server_id,
        "plugin": RPC_PLUGIN, "timeoutMs": min(timeout_s, 30) * 1000,
        "requiredFeature": REQUIRED_DAEMON_FEATURE,
        "usePassword": bool(allow_password),
        "allowedMethods": sorted(METHODS),
        "calls": [{"method": m, "input": i} for m, i in calls],
    })
    try:
        proc = subprocess.run(
            [node, "-e", NODE_BRIDGE],
            input=request.encode("utf-8"),
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            env=child_env(allow_password), cwd="/", timeout=timeout_s, check=False,
        )
    except subprocess.TimeoutExpired:
        raise Fail(RC_ENV, "bridge_timeout")
    raw = proc.stdout.decode("utf-8", "replace").strip()
    try:
        payload = json.loads(raw) if raw else {}
    except ValueError:
        raise Fail(RC_ENV, "bridge_unparsable")
    if not isinstance(payload, dict):
        raise Fail(RC_ENV, "bridge_unparsable")
    if payload.get("ok"):
        return payload
    code = payload.get("code")
    if code == "identity_mismatch":
        raise Fail(RC_IDENTITY, "daemon_identity_mismatch")
    if code == "capability_missing":
        raise Fail(RC_ENV, "daemon_capability_missing")
    if code == "method_not_allowed":
        raise Fail(RC_ENV, "rpc_method_not_allowed")
    if code == "auth":
        raise Fail(RC_AUTH, "daemon_auth_required")
    raise Fail(RC_ENV, "bridge_failed")


def expect_read(payload, index):
    results = payload.get("results") or []
    if index >= len(results) or not isinstance(results[index], dict):
        raise Fail(RC_ENV, "rpc_result_missing")
    return results[index]


def run_timeline_bridge(cli_root, target, server_id, agent_id, limit, timeout_s, node=None):
    """owner socket 专用：只经官方 SDK 调一次 fetchAgentTimeline，不读保存态与凭据。"""
    node = node or shutil.which("node")
    if not node or not os.path.isfile(node):
        raise Fail(RC_ENV, "node_unresolved")
    request = json.dumps({
        "cliRoot": cli_root, "target": target, "serverId": server_id,
        "agentId": agent_id, "limit": limit, "timeoutMs": min(timeout_s, 30) * 1000,
    })
    try:
        proc = subprocess.run(
            [node, "-e", NODE_TIMELINE_BRIDGE],
            input=request.encode("utf-8"),
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            env=child_env(False), cwd="/", timeout=timeout_s, check=False,
        )
    except subprocess.TimeoutExpired:
        raise Fail(RC_ENV, "bridge_timeout")
    raw = proc.stdout.decode("utf-8", "replace").strip()
    try:
        payload = json.loads(raw) if raw else {}
    except ValueError:
        raise Fail(RC_ENV, "bridge_unparsable")
    if not isinstance(payload, dict):
        raise Fail(RC_ENV, "bridge_unparsable")
    if payload.get("ok"):
        return payload
    code = payload.get("code")
    if code == "identity_mismatch":
        raise Fail(RC_IDENTITY, "daemon_identity_mismatch")
    if code == "timeline_unsupported":
        raise Fail(RC_ENV, "timeline_unsupported")
    if code == "auth":
        raise Fail(RC_AUTH, "daemon_auth_required")
    if code == "timeline_error":
        raise Fail(RC_ENV, "timeline_fetch_failed")
    if code in ("agent_id_mismatch", "timeline_projection_unexpected",
                "timeline_direction_unexpected", "timeline_entries_exceed_limit"):
        raise Fail(RC_VERIFY, code)
    if code in ("timeline_result_missing", "timeline_fetch_error", "timeline_entries_missing"):
        raise Fail(RC_ENV, code)
    raise Fail(RC_ENV, "bridge_failed")


def _timeline_validate_agent_id(value):
    if not isinstance(value, str) or not AGENT_UUID_RE.fullmatch(value):
        raise Fail(RC_INPUT, "agent_id_invalid")
    return value


def _timeline_validate_limit(value):
    if not isinstance(value, int) or isinstance(value, bool) or not (1 <= value <= TIMELINE_LIMIT_MAX):
        raise Fail(RC_INPUT, "limit_invalid")
    return value


def cmd_timeline_summary(args, ctx):
    """只读单页时间线摘要：仅 owner socket，一次 fetchAgentTimeline，零写。"""
    if not ctx["owner_socket"]:
        raise Fail(RC_INPUT, "owner_socket_required")
    agent_id = _timeline_validate_agent_id(args.agent_id)
    limit = _timeline_validate_limit(args.limit)
    payload = run_timeline_bridge(
        ctx["cli"], ctx["target"], ctx["server_id"], agent_id, limit,
        ctx["timeout"], ctx["node"])
    summary = payload.get("summary")
    if not isinstance(summary, dict):
        raise Fail(RC_ENV, "timeline_result_missing")
    entries = summary.get("entries")
    if not isinstance(entries, dict) or not isinstance(entries.get("entriesReturned"), int):
        raise Fail(RC_ENV, "timeline_entries_missing")
    if entries["entriesReturned"] > limit:
        raise Fail(RC_VERIFY, "timeline_entries_exceed_limit")
    out = {"ok": True, "command": "timeline summary",
           "serverId": payload.get("serverId")}
    for key in ("agentId", "direction", "projection", "page", "entries"):
        out[key] = summary.get(key)
    emit(out)
    return RC_OK


JOB_ID_MAX, ENTRY_ID_MAX = 128, 80
# 两个列表接口的公开上限；达到上限时无法证明没有更早对象。
LIST_JOBS_MAX, SUGGESTION_HISTORY_MAX = 140, 20


def _feedback_status(feedback, entry_id, valid):
    """反馈项不存在时按 open 计，非法反馈结构或状态返回 None。"""
    if not isinstance(feedback, dict):
        return None
    if entry_id not in feedback:
        return "open"
    current = feedback.get(entry_id)
    status = current.get("status") if isinstance(current, dict) else current
    return status if isinstance(status, str) and status in valid else None


def _enum(value, allowed):
    return value if isinstance(value, str) and value in allowed else None


def _clip_text(value, limit):
    """只接受字符串，去掉控制字符和首尾空白后按字符数截断。"""
    if not isinstance(value, str):
        return None
    text = "".join(
        " " if ch in "\r\n\t" else ch
        for ch in value
        if ch in "\r\n\t" or 32 <= ord(ch) != 127
    ).strip()
    return text[:limit]


def _refs(value):
    """只保留有界、可定位的引用 ID，不转发原始证据。"""
    if not isinstance(value, list):
        return []
    refs = []
    for item in value:
        if isinstance(item, str) and REF_RE.fullmatch(item) and item not in refs:
            refs.append(item)
            if len(refs) >= DETAIL_REFS_MAX:
                break
    return refs


def _text_list(value, max_items, limit):
    if not isinstance(value, list):
        return []
    out = []
    for item in value:
        if isinstance(item, str):
            clipped = _clip_text(item, limit)
            if clipped:
                out.append(clipped)
                if len(out) >= max_items:
                    break
    return out


def _finding_details(finding):
    """finding 有限明细：公开枚举、标题/处置要点、引用 ID；不含 detail 或原始证据。"""
    return {
        "severity": _enum(finding.get("severity"), FINDING_SEVERITIES),
        "category": _enum(finding.get("category"), FINDING_CATEGORIES),
        "title": _clip_text(finding.get("title"), DETAIL_TITLE_MAX),
        "recommendation": _clip_text(finding.get("recommendation"), DETAIL_TEXT_MAX),
        "evidenceRefs": _refs(finding.get("evidence")),
    }


def _valid_id(value, limit):
    return isinstance(value, str) and 0 < len(value) <= limit


def _suggestion_refs(value, evidence_map):
    """建议引用只投影映射中的 {ref,jobId,findingId}，缺映射或非法值略过。"""
    if not isinstance(value, list):
        return []
    mapping = evidence_map if isinstance(evidence_map, dict) else {}
    refs = []
    seen = set()
    for item in value:
        if not isinstance(item, str) or not REF_RE.fullmatch(item) or item in seen:
            continue
        seen.add(item)
        mapped = mapping.get(item)
        if not isinstance(mapped, dict):
            continue
        job_id = mapped.get("jobId")
        finding_id = mapped.get("findingId")
        if not _valid_id(job_id, JOB_ID_MAX):
            continue
        if finding_id is not None and not _valid_id(finding_id, ENTRY_ID_MAX):
            continue
        refs.append({"ref": item, "jobId": job_id, "findingId": finding_id})
        if len(refs) >= DETAIL_REFS_MAX:
            break
    return refs


def _action_details(action, evidence_map):
    """建议条目有限明细：公开枚举、标题/处置要点、映射后的引用；不含 instruction/task。"""
    return {
        "scope": _enum(action.get("scope"), SUGGESTION_SCOPES),
        "impact": _enum(action.get("impact"), SUGGESTION_IMPACTS),
        "effort": _enum(action.get("effort"), SUGGESTION_EFFORTS),
        "title": _clip_text(action.get("title"), DETAIL_TITLE_MAX),
        "why": _clip_text(action.get("why"), DETAIL_TEXT_MAX),
        "steps": _text_list(action.get("steps"), DETAIL_STEPS_MAX, DETAIL_STEP_MAX),
        "evidenceRefs": _suggestion_refs(action.get("evidence"), evidence_map),
    }


def project_report(job, details=False):
    """只投影已确认非秘密字段；details 为显式有限明细，默认投影不变。"""
    report = job.get("report")
    if not isinstance(report, dict):
        raise Fail(RC_INPUT, "report_unavailable")
    feedback = job.get("findingFeedback", {})
    items = []
    for finding in report.get("findings") or []:
        if not isinstance(finding, dict):
            continue
        fid = finding.get("id")
        if not isinstance(fid, str):
            continue
        item = {"findingId": fid, "status": _feedback_status(feedback, fid, FINDING_STATUSES)}
        if details:
            item.update(_finding_details(finding))
        items.append(item)
    return {"jobId": job.get("id"), "findings": items}


def project_suggestions(job, details=False):
    report = job.get("report") if isinstance(job.get("report"), dict) else {}
    feedback = job.get("feedback", {})
    items = []
    for action in report.get("actions") or []:
        if not isinstance(action, dict):
            continue
        aid = action.get("id")
        if not isinstance(aid, str):
            continue
        item = {"actionId": aid, "status": _feedback_status(feedback, aid, SUGGESTION_STATUSES)}
        if details:
            item.update(_action_details(action, job.get("evidence")))
        items.append(item)
    return {"jobId": job.get("id"), "actions": items}


def _check_id(value, limit):
    if not _valid_id(value, limit):
        raise Fail(RC_INPUT, "identifier_invalid")


def _job_from(data, job_id):
    """只接受与请求 jobId 精确相等的 job；缺失或不符即停，不读写错对象。"""
    job = data.get("job") if isinstance(data, dict) and isinstance(data.get("job"), dict) else None
    if job is None:
        raise Fail(RC_INPUT, "job_not_found")
    if job.get("id") != job_id:
        raise Fail(RC_VERIFY, "job_id_mismatch")
    return job


def _feedback_receipt_state(data, job_id):
    """反馈 RPC 回包兼容现版直接 job 与旧版 {job}，始终核 exact jobId。"""
    if not isinstance(data, dict):
        return "unclear", None
    if "job" in data:
        job = data.get("job")
        if not isinstance(job, dict):
            return "unclear", None
    elif "id" in data:
        job = data
    else:
        return "unclear", None
    rid = job.get("id")
    if rid is None:
        return "unclear", None
    if rid != job_id:
        raise Fail(RC_VERIFY, "job_id_mismatch")
    return "sent", job


def _count(value):
    """整数计数原样投影；字段缺失或类型不符给 None，不误报 0。"""
    if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
        return value
    return None


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False, sort_keys=True) + "\n")


def project_report_strict(job, details=False):
    """清点专用：报告或条目结构不完整时明确失败，不静默丢条目当零。"""
    report = job.get("report")
    if not isinstance(report, dict) or not isinstance(report.get("findings"), list):
        raise Fail(RC_INPUT, "report_unavailable")
    for finding in report.get("findings"):
        if not isinstance(finding, dict) or not isinstance(finding.get("id"), str) or not finding.get("id"):
            raise Fail(RC_INPUT, "report_entry_invalid")
    return project_report(job, details=details)


def project_suggestions_strict(job, details=False):
    """清点专用：已完成建议缺报告或条目结构不完整时明确失败。"""
    report = job.get("report")
    if not isinstance(report, dict) or not isinstance(report.get("actions"), list):
        raise Fail(RC_INPUT, "report_unavailable")
    for action in report.get("actions"):
        if not isinstance(action, dict) or not isinstance(action.get("id"), str) or not action.get("id"):
            raise Fail(RC_INPUT, "report_entry_invalid")
    return project_suggestions(job, details=details)


def _status_counts(items, entry_key, valid):
    counts = {status: 0 for status in valid}
    unknown = []
    for item in items:
        status = item.get("status")
        if status in counts:
            counts[status] += 1
        else:
            unknown.append(item.get(entry_key))
    return counts, unknown


def _issue(issues, kind, job_id, code, entry_id=None):
    """问题只带类别和已核长度的 ID，不带远端原文。"""
    item = {"kind": kind, "code": code}
    if isinstance(job_id, str) and 0 < len(job_id) <= JOB_ID_MAX:
        item["jobId"] = job_id
    if isinstance(entry_id, str) and 0 < len(entry_id) <= ENTRY_ID_MAX:
        item["entryId"] = entry_id
    issues.append(item)


_monotonic = time.monotonic


def _remaining(ctx):
    deadline = ctx.get("deadline")
    return None if deadline is None else deadline - _monotonic()


def _inventory_call(ctx, method, input_value):
    """单次 RPC 复用既有桥；剩余全批时间不足时先停，不越期限。"""
    remaining = _remaining(ctx)
    if remaining is not None and remaining < 1:
        raise Fail(RC_ENV, "batch_timeout")
    timeout = ctx["timeout"]
    if remaining is not None:
        timeout = min(timeout, int(remaining))
    return run_bridge(ctx["cli"], ctx["target"], ctx["server_id"],
                      [(method, input_value)], ctx["allow_password"], timeout, ctx["node"])


def _valid_job_id(value):
    return isinstance(value, str) and 0 < len(value) <= JOB_ID_MAX


def cmd_inventory(args, ctx):
    """只读全量清点：报告与建议分别计数，并列出未处理 ID。"""
    if args.agent_id is not None:
        _check_id(args.agent_id, 256)
    issues = []
    ctx["deadline"] = _monotonic() + ctx["batch_timeout"]
    server_id = None
    findings = {
        "available": 0, "unavailable": 0, "unknownAvailability": 0,
        "read": 0, "entries": 0, "statusCounts": {s: 0 for s in FINDING_STATUSES},
        "unhandled": [], "unhandledJobs": [], "complete": True,
    }
    suggestions = {
        "listed": 0, "read": 0, "entries": 0,
        "statusCounts": {s: 0 for s in SUGGESTION_STATUSES},
        "unhandled": [], "unhandledJobs": [], "historyTruncated": False, "complete": True,
    }

    # 发现：list 返回的 jobId 是唯一来源；只读取 list 标为可读的报告。
    listed_jobs = []
    try:
        payload = _inventory_call(
            ctx, "observatory.insights.list",
            {"agentId": args.agent_id} if args.agent_id else {})
        if isinstance(payload.get("serverId"), str):
            server_id = payload.get("serverId")
        data = expect_read(payload, 0)
        if data.get("available") is False:
            findings["complete"] = False
            _issue(issues, "finding", None, "observatory_unavailable")
        jobs = data.get("jobs")
        if not isinstance(jobs, list):
            findings["complete"] = False
            _issue(issues, "finding", None, "jobs_unavailable")
            jobs = []
        if len(jobs) >= LIST_JOBS_MAX:
            findings["complete"] = False
            _issue(issues, "finding", None, "list_limit")
        seen_jobs = set()
        for job in jobs:
            if not isinstance(job, dict):
                findings["complete"] = False
                _issue(issues, "finding", None, "job_entry_invalid")
                continue
            available = job.get("reportAvailable")
            if available is True:
                findings["available"] += 1
                job_id = job.get("id")
                if not (isinstance(job_id, str) and job_id in seen_jobs):
                    listed_jobs.append(job_id)
                    if isinstance(job_id, str):
                        seen_jobs.add(job_id)
            elif available is False:
                # 清单明示不可读：不在“可读报告”范围内，只计数，不当作发现为零。
                findings["unavailable"] += 1
            else:
                findings["unknownAvailability"] += 1
                findings["complete"] = False
                _issue(issues, "finding", job.get("id"), "report_availability_unknown")
    except Fail as exc:
        if exc.rc in (RC_AUTH, RC_IDENTITY):
            raise
        findings["complete"] = False
        _issue(issues, "finding", None, exc.code)

    for index, job_id in enumerate(listed_jobs):
        if not _valid_job_id(job_id):
            findings["complete"] = False
            _issue(issues, "finding", None, "job_id_invalid")
            continue
        remaining = _remaining(ctx)
        if remaining is not None and remaining <= 0:
            findings["complete"] = False
            for rest in listed_jobs[index:]:
                _issue(issues, "finding", rest if _valid_job_id(rest) else None, "batch_timeout")
            break
        try:
            payload = _inventory_call(ctx, "observatory.insights.report", {"jobId": job_id})
            if server_id is None and isinstance(payload.get("serverId"), str):
                server_id = payload.get("serverId")
            job = _job_from(expect_read(payload, 0), job_id)
            view = project_report_strict(job)
        except Fail as exc:
            if exc.rc in (RC_AUTH, RC_IDENTITY):
                raise
            findings["complete"] = False
            _issue(issues, "finding", job_id, exc.code)
            if exc.code == "batch_timeout":
                for rest in listed_jobs[index + 1:]:
                    _issue(issues, "finding", rest if _valid_job_id(rest) else None, "batch_timeout")
                break
            continue
        findings["read"] += 1
        items = view.get("findings") or []
        findings["entries"] += len(items)
        counts, unknown = _status_counts(items, "findingId", FINDING_STATUSES)
        for status, count in counts.items():
            findings["statusCounts"][status] += count
        for entry_id in unknown:
            findings["complete"] = False
            _issue(issues, "finding", job_id, "status_unknown", entry_id)
        open_items = [item for item in items if item.get("status") == "open"]
        if open_items:
            findings["unhandledJobs"].append(job_id)
            findings["unhandled"].extend(
                {"jobId": job_id, "findingId": item.get("findingId")} for item in open_items)

    # 建议：history 的 jobId 是唯一来源；只清点 status=completed 的建议。
    # 首次 suggestions({}) 已附默认 completed job 的完整报告，本轮直接复用，
    # 同一对象不再按 jobId 重取；其余完成报告各读取一次。
    suggestion_jobs = []
    preloaded = {}
    try:
        payload = _inventory_call(ctx, "observatory.insights.suggestions", {})
        if server_id is None and isinstance(payload.get("serverId"), str):
            server_id = payload.get("serverId")
        data = expect_read(payload, 0)
        history = data.get("history")
        if not isinstance(history, list):
            suggestions["complete"] = False
            _issue(issues, "suggestion", None, "history_unavailable")
            history = []
        # history 达到公开上限时，无法证明没有更早的已完成建议。
        suggestions["historyTruncated"] = len(history) >= SUGGESTION_HISTORY_MAX
        if suggestions["historyTruncated"]:
            suggestions["complete"] = False
            _issue(issues, "suggestion", None, "history_limit")
        seen = set()
        for item in history:
            if not isinstance(item, dict) or item.get("status") != "completed":
                continue
            job_id = item.get("id")
            if not _valid_job_id(job_id):
                suggestions["complete"] = False
                _issue(issues, "suggestion", None, "job_id_invalid")
                continue
            if job_id not in seen:
                seen.add(job_id)
                suggestion_jobs.append(job_id)
        default_job = data.get("job")
        if isinstance(default_job, dict) and default_job.get("status") == "completed":
            job_id = default_job.get("id")
            if _valid_job_id(job_id):
                preloaded[job_id] = default_job
                if job_id not in seen:
                    seen.add(job_id)
                    suggestion_jobs.append(job_id)
    except Fail as exc:
        if exc.rc in (RC_AUTH, RC_IDENTITY):
            raise
        suggestions["complete"] = False
        _issue(issues, "suggestion", None, exc.code)

    suggestions["listed"] = len(suggestion_jobs)
    for index, job_id in enumerate(suggestion_jobs):
        job = preloaded.get(job_id)
        if job is None:
            remaining = _remaining(ctx)
            if remaining is not None and remaining <= 0:
                suggestions["complete"] = False
                for rest in suggestion_jobs[index:]:
                    _issue(issues, "suggestion", rest, "batch_timeout")
                break
        try:
            if job is None:
                payload = _inventory_call(
                    ctx, "observatory.insights.suggestions", {"jobId": job_id})
                if server_id is None and isinstance(payload.get("serverId"), str):
                    server_id = payload.get("serverId")
                job = _job_from(expect_read(payload, 0), job_id)
            view = project_suggestions_strict(job)
        except Fail as exc:
            if exc.rc in (RC_AUTH, RC_IDENTITY):
                raise
            suggestions["complete"] = False
            _issue(issues, "suggestion", job_id, exc.code)
            if exc.code == "batch_timeout":
                for rest in suggestion_jobs[index + 1:]:
                    _issue(issues, "suggestion", rest, "batch_timeout")
                break
            continue
        suggestions["read"] += 1
        items = view.get("actions") or []
        suggestions["entries"] += len(items)
        counts, unknown = _status_counts(items, "actionId", SUGGESTION_STATUSES)
        for status, count in counts.items():
            suggestions["statusCounts"][status] += count
        for entry_id in unknown:
            suggestions["complete"] = False
            _issue(issues, "suggestion", job_id, "status_unknown", entry_id)
        unhandled_items = [item for item in items if item.get("status") in ("open", "adopted")]
        if unhandled_items:
            suggestions["unhandledJobs"].append(job_id)
            suggestions["unhandled"].extend(
                {"jobId": job_id, "actionId": item.get("actionId")} for item in unhandled_items)

    complete = findings["complete"] and suggestions["complete"] and not issues
    out = {
        "ok": complete, "command": "inventory",
        "serverId": server_id or ctx["server_id"],
        "scope": {"agentId": args.agent_id} if args.agent_id else {},
        "findings": findings, "suggestions": suggestions,
        "complete": complete, "issues": issues,
    }
    if not complete:
        out["code"] = "inventory_incomplete"
    emit(out)
    return RC_OK if complete else RC_VERIFY


def cmd_report_list(args, ctx):
    payload = run_bridge(ctx["cli"], ctx["target"], ctx["server_id"],
                         [("observatory.insights.list", {"agentId": args.agent_id} if args.agent_id else {})],
                         ctx["allow_password"], ctx["timeout"], ctx["node"])
    data = expect_read(payload, 0)
    base = {"command": "report list", "serverId": payload.get("serverId")}
    # 清单自报不可用或结构不完整时不能输出成功零条：沿用 inventory 的不可用语义，
    # 明确失败但仍保留 rc=0，避免破坏只按退出码判断 RPC 是否完成的既有调用者。
    if data.get("available") is False:
        emit({**base, "ok": False, "code": "observatory_unavailable",
              "count": None, "jobs": []})
        return RC_OK
    if not isinstance(data.get("jobs"), list):
        emit({**base, "ok": False, "code": "jobs_unavailable",
              "count": None, "jobs": []})
        return RC_OK
    rows = []
    for job in data["jobs"]:
        if not isinstance(job, dict):
            continue
        findings = _count(job.get("findings"))
        resolved = _count(job.get("resolvedFindings"))
        available = job.get("reportAvailable")
        available = available if isinstance(available, bool) else None
        job_id = job.get("id")
        rows.append({"jobId": job_id if _valid_job_id(job_id) else None,
                     "agentId": job.get("agentId") if isinstance(job.get("agentId"), str) else None,
                     "createdAt": job.get("createdAt") if isinstance(job.get("createdAt"), str) else None,
                     "findings": findings, "resolved": resolved,
                     "reportAvailable": available})
    emit({**base, "ok": True, "count": len(rows), "jobs": rows})
    return RC_OK


def cmd_report_show(args, ctx):
    _check_id(args.job_id, JOB_ID_MAX)
    payload = run_bridge(ctx["cli"], ctx["target"], ctx["server_id"],
                         [("observatory.insights.report", {"jobId": args.job_id})],
                         ctx["allow_password"], ctx["timeout"], ctx["node"])
    job = _job_from(expect_read(payload, 0), args.job_id)
    emit({"ok": True, "command": "report show", "serverId": payload.get("serverId"),
          **project_report(job, details=args.details)})
    return RC_OK


def cmd_suggestion_list(args, ctx):
    payload = run_bridge(ctx["cli"], ctx["target"], ctx["server_id"],
                         [("observatory.insights.suggestions", {})],
                         ctx["allow_password"], ctx["timeout"], ctx["node"])
    data = expect_read(payload, 0)
    base = {"command": "suggestion list", "serverId": payload.get("serverId")}
    history = data.get("history") if isinstance(data, dict) else None
    if not isinstance(history, list):
        emit({**base, "ok": False, "code": "history_unavailable",
              "count": None, "jobs": []})
        return RC_OK
    rows = []
    for item in history:
        if not isinstance(item, dict):
            continue
        job_id = item.get("id")
        rows.append({
            "jobId": job_id if _valid_job_id(job_id) else None,
            "status": _enum(item.get("status"), SUGGESTION_JOB_STATUSES),
            "trigger": _enum(item.get("trigger"), SUGGESTION_TRIGGERS),
            "createdAt": _clip_text(item.get("createdAt"), 64),
            "updatedAt": _clip_text(item.get("updatedAt"), 64),
            "actions": _count(item.get("actions")),
            "openActions": _count(item.get("openActions")),
        })
    emit({**base, "ok": True, "count": len(rows), "jobs": rows})
    return RC_OK


def cmd_suggestion_show(args, ctx):
    _check_id(args.job_id, JOB_ID_MAX)
    payload = run_bridge(ctx["cli"], ctx["target"], ctx["server_id"],
                         [("observatory.insights.suggestions", {"jobId": args.job_id})],
                         ctx["allow_password"], ctx["timeout"], ctx["node"])
    job = _job_from(expect_read(payload, 0), args.job_id)
    view = project_suggestions_strict(job, details=args.details)
    emit({"ok": True, "command": "suggestion show",
          "serverId": payload.get("serverId"), **view})
    return RC_OK


def _read_job(ctx, kind, job_id):
    method = "observatory.insights.report" if kind == "finding" else "observatory.insights.suggestions"
    payload = run_bridge(ctx["cli"], ctx["target"], ctx["server_id"], [(method, {"jobId": job_id})],
                         ctx["allow_password"], ctx["timeout"], ctx["node"])
    job = _job_from(expect_read(payload, 0), job_id)
    return payload, (project_report(job) if kind == "finding" else project_suggestions(job))


def _read_entry(args, ctx, kind):
    return _read_job(ctx, kind, args.job_id)


def _feedback_call(kind, job_id, entry_id, status):
    if kind == "finding":
        return ("observatory.insights.feedback",
                {"jobId": job_id, "findingId": entry_id, "status": status})
    return ("observatory.insights.action-feedback",
            {"jobId": job_id, "actionId": entry_id, "status": status})


def _entry_key(kind):
    return ("findingId", "findings") if kind == "finding" else ("actionId", "actions")


def _lookup(view, kind, entry_id):
    key, bucket = _entry_key(kind)
    for item in view.get(bucket) or []:
        if item.get(key) == entry_id:
            return item
    return None


def cmd_entry(args, ctx, kind, mode):
    valid = FINDING_STATUSES if kind == "finding" else SUGGESTION_STATUSES
    entry_id = args.finding_id if kind == "finding" else args.action_id
    _check_id(args.job_id, JOB_ID_MAX)
    _check_id(entry_id, ENTRY_ID_MAX)
    if mode != "verify" and args.status not in valid:
        raise Fail(RC_INPUT, "status_invalid")
    before_payload, before = _read_entry(args, ctx, kind)
    before_item = _lookup(before, kind, entry_id)
    if before_item is None:
        raise Fail(RC_INPUT, "entry_not_found")
    before_status = before_item.get("status")
    out = {"serverId": before_payload.get("serverId"), "jobId": args.job_id,
           _entry_key(kind)[0]: entry_id,
           "beforeStatus": before_status if before_status in valid else None}
    if mode == "verify":
        verified = before_status in valid
        out.update({"ok": verified, "command": f"{kind} verify", "write": False,
                    "status": before_status if verified else None, "verified": verified})
        if not verified:
            out["code"] = "source_status_invalid"
        emit(out)
        return RC_OK if verified else RC_VERIFY
    if before_status is None:
        # 与既有 entry_not_found 同级：来源状态不可核时不写，按输入/读取拒绝停止。
        raise Fail(RC_INPUT, "source_status_invalid")
    if mode == "dry-run":
        out.update({"ok": True, "command": f"{kind} dry-run", "write": False,
                    "plannedStatus": args.status, "verified": None})
        emit(out)
        return RC_OK
    if before_status == args.status:
        out.update({"ok": True, "command": f"{kind} close", "write": False,
                    "idempotent": True, "afterStatus": args.status, "verified": True})
        emit(out)
        return RC_OK
    write_call = _feedback_call(kind, args.job_id, entry_id, args.status)
    write_state = "sent"
    try:
        written = run_bridge(ctx["cli"], ctx["target"], ctx["server_id"], [write_call],
                             ctx["allow_password"], ctx["timeout"], ctx["node"])
        written_data = expect_read(written, 0)
        write_state, _ = _feedback_receipt_state(written_data, args.job_id)
    except Fail as exc:
        if exc.rc in (RC_AUTH, RC_IDENTITY):
            raise
        if exc.code == "job_id_mismatch":
            emit({"ok": False, "command": f"{kind} close", "write": True,
                  "writeState": "sent", "plannedStatus": args.status, "code": exc.code})
            return RC_VERIFY
        write_state = "unclear"
    # 无论回执如何都只回读一次实际状态；回读不明不重写，ID 不符也不改读别的对象。
    after_item = None
    after_status = None
    read_state = "ok"
    try:
        _, after = _read_entry(args, ctx, kind)
        after_item = _lookup(after, kind, entry_id)
        after_status = after_item.get("status") if after_item else None
    except Fail as exc:
        read_state = exc.code
    # 投影后的 None 既可能是条目消失，也可能是非法状态；按原条目是否仍存在区分。
    after_invalid = after_item is not None and after_status not in valid
    if after_invalid:
        after_status = None
    verified = after_status == args.status
    out.update({"command": f"{kind} close", "write": True, "writeState": write_state,
                "plannedStatus": args.status, "afterStatus": after_status, "verified": verified,
                "ok": verified})
    if read_state != "ok":
        out["readState"] = read_state
    if not verified and read_state == "ok" and after_invalid:
        out["code"] = "source_status_invalid"
    emit(out)
    return RC_OK if verified else RC_VERIFY



def _parse_batch_items(raw_items):
    items = []
    seen = set()
    for raw in raw_items:
        try:
            obj = json.loads(raw)
        except ValueError:
            raise Fail(RC_INPUT, "item_invalid")
        if not isinstance(obj, dict) or set(obj) != {"kind", "jobId", "entryId", "status"}:
            raise Fail(RC_INPUT, "item_invalid")
        kind = obj["kind"]
        if kind not in ("finding", "suggestion"):
            raise Fail(RC_INPUT, "kind_invalid")
        valid = FINDING_STATUSES if kind == "finding" else SUGGESTION_STATUSES
        if obj["status"] not in valid:
            raise Fail(RC_INPUT, "status_invalid")
        _check_id(obj["jobId"], JOB_ID_MAX)
        _check_id(obj["entryId"], ENTRY_ID_MAX)
        key = (kind, obj["jobId"], obj["entryId"])
        if key in seen:
            raise Fail(RC_INPUT, "item_duplicate")
        seen.add(key)
        items.append({"kind": kind, "jobId": obj["jobId"],
                      "entryId": obj["entryId"], "status": obj["status"]})
    return items


def _group_batch_items(items):
    groups = []
    index = {}
    for item in items:
        key = (item["kind"], item["jobId"])
        if key not in index:
            index[key] = len(groups)
            groups.append({"kind": key[0], "jobId": key[1], "items": []})
        groups[index[key]]["items"].append(item)
    return groups


def _batch_item_out(item):
    return {
        "kind": item["kind"], "jobId": item["jobId"], "entryId": item["entryId"],
        "plannedStatus": item["status"], "beforeStatus": None, "afterStatus": None,
        "write": False, "writeState": "not_sent", "verified": None, "status": "pending",
    }


def _mark_not_attempted(item, code="not_attempted"):
    item.update({"verified": False, "status": "unverified", "write": False,
                 "writeState": "not_sent", "code": code})


def cmd_feedback(args, ctx):
    """按报告分组的显式反馈：dry-run 只读；apply 逐项写并每组只回读一次。

    任一项写入回执明确出现 job_id_mismatch 时停止后续写入，仍只回读原报告一次，
    并保留该错误。组读取遇到 job_id_mismatch 或写前共同环境门禁时，两种模式均停止
    后续组；apply 在读取、写入或回读遇到 RC_AUTH/RC_IDENTITY 时也停批。保留原退出码
    和机器错误码，输出已完成组、当前组和未尝试组的条目状态；单组 RPC 失败仅阻塞该组。
    """
    items = _parse_batch_items(args.item)
    groups = _group_batch_items(items)
    mode = args.action
    write = mode == "apply"
    out_items = []
    group_outs = []
    for group in groups:
        gout = {"kind": group["kind"], "jobId": group["jobId"], "read": False,
                "readbackCount": 0, "items": []}
        for item in group["items"]:
            oi = _batch_item_out(item)
            out_items.append(oi)
            gout["items"].append(oi)
        group_outs.append(gout)
    server_id = None
    stopped = False
    receipt_mismatch = False
    stop_rc = None
    stop_code = None

    def record_stop(rc, code):
        nonlocal stopped, stop_rc, stop_code
        if stop_rc is None:
            stop_rc, stop_code = rc, code
        stopped = True

    for group, gout in zip(groups, group_outs):
        kind, job_id = group["kind"], group["jobId"]
        group_items = gout["items"]
        if stopped:
            gout["skipped"] = True
            skip_code = ("stopped_after_receipt_mismatch"
                         if receipt_mismatch and stop_rc is None else "not_attempted")
            gout["skipCode"] = skip_code
            for oi in group_items:
                _mark_not_attempted(oi, skip_code)
            continue
        try:
            payload, view = _read_job(ctx, kind, job_id)
            if isinstance(payload.get("serverId"), str):
                server_id = payload.get("serverId")
            gout["read"] = True
        except Fail as exc:
            gout["readState"] = exc.code
            # 写前共同门禁（如 daemon 缺少插件能力）和身份/认证一样停止全部后续写，
            # 保留原退出码与机器码；dry-run 也必须如实报门禁，不吞成条目不存在。
            if exc.rc in (RC_AUTH, RC_IDENTITY):
                if not write:
                    raise
                gout["stopCode"] = exc.code
                record_stop(exc.rc, exc.code)
                for oi in group_items:
                    _mark_not_attempted(oi)
                continue
            if exc.code in SHARED_ENV_GATES or exc.code == "job_id_mismatch":
                gout["stopCode"] = exc.code
                record_stop(exc.rc, exc.code)
                for oi in group_items:
                    _mark_not_attempted(oi)
                    oi["code"] = exc.code
                continue
            for oi in group_items:
                oi.update({"verified": False, "status": "unverified", "code": exc.code})
            continue
        writable = []
        for oi in group_items:
            found = _lookup(view, kind, oi["entryId"])
            if found is None:
                oi.update({"verified": False, "status": "unverified",
                           "code": "entry_not_found"})
                continue
            source_status = found.get("status")
            oi["beforeStatus"] = source_status if source_status in (
                FINDING_STATUSES if kind == "finding" else SUGGESTION_STATUSES) else None
            # 来源反馈结构或状态非法时拒绝写入该项。
            if source_status is None:
                oi.update({"verified": False, "status": "unverified",
                           "code": "source_status_invalid"})
                continue
            if not write:
                continue
            if source_status == oi["plannedStatus"]:
                oi.update({"writeState": "idempotent", "afterStatus": oi["plannedStatus"],
                           "verified": True, "status": "verified"})
            else:
                writable.append(oi)
        if not write or not writable:
            continue
        for idx, oi in enumerate(writable):
            if stopped:
                _mark_not_attempted(oi)
                continue
            oi["write"] = True
            try:
                written = run_bridge(
                    ctx["cli"], ctx["target"], ctx["server_id"],
                    [_feedback_call(kind, job_id, oi["entryId"], oi["plannedStatus"])],
                    ctx["allow_password"], ctx["timeout"], ctx["node"])
                data = expect_read(written, 0)
                state, _ = _feedback_receipt_state(data, job_id)
                oi["writeState"] = state
            except Fail as exc:
                if exc.rc in (RC_AUTH, RC_IDENTITY):
                    oi.update({"writeState": "unclear", "receiptCode": exc.code,
                               "verified": False, "status": "unverified",
                               "code": exc.code})
                    gout["stopCode"] = exc.code
                    record_stop(exc.rc, exc.code)
                    for rest in writable[idx + 1:]:
                        _mark_not_attempted(rest)
                    break
                if exc.code == "job_id_mismatch":
                    oi.update({"writeState": "sent", "receiptCode": "job_id_mismatch",
                               "receiptMismatch": True})
                    stopped = True
                    receipt_mismatch = True
                    gout["receiptMismatch"] = True
                    for rest in writable[idx + 1:]:
                        rest.update({"verified": False, "status": "unverified",
                                     "code": "stopped_after_receipt_mismatch"})
                    break
                oi["writeState"] = "unclear"
                oi["receiptCode"] = exc.code
        # 写前读取已失败时没有已发送项，不做回读；身份错误意味着目标身份不再可信，
        # 不冒险回读；认证错误仍可对已发送的原报告只回读一次，失败如实保留。
        if not gout["read"]:
            continue
        if stop_rc == RC_IDENTITY and not any(
                oi.get("write") or oi.get("writeState") == "idempotent" for oi in group_items):
            continue
        if stop_rc == RC_IDENTITY:
            gout["readbackState"] = "skipped_after_identity_error"
            for oi in group_items:
                if oi.get("writeState") == "idempotent":
                    continue
                if oi.get("verified") is None:
                    oi.update({"verified": False, "status": "unverified"})
                    if "code" not in oi:
                        oi["code"] = stop_code
            continue
        gout["readbackCount"] = 1
        try:
            payload2, after_view = _read_job(ctx, kind, job_id)
            if isinstance(payload2.get("serverId"), str):
                server_id = payload2.get("serverId")
            for oi in group_items:
                if oi["writeState"] == "not_sent":
                    continue
                after_item = _lookup(after_view, kind, oi["entryId"])
                after_status = after_item.get("status") if after_item else None
                if after_status not in (FINDING_STATUSES if kind == "finding"
                                        else SUGGESTION_STATUSES):
                    after_status = None
                oi["afterStatus"] = after_status
                if oi.get("receiptMismatch"):
                    oi["verified"] = False
                    oi["status"] = "unverified"
                    oi["code"] = "job_id_mismatch"
                    continue
                ok_item = after_item is not None and oi["afterStatus"] == oi["plannedStatus"]
                oi["verified"] = ok_item
                oi["status"] = "verified" if ok_item else "unverified"
                if not ok_item and "code" not in oi:
                    if after_item is None:
                        oi["code"] = "entry_not_found"
                    elif after_status is None:
                        oi["code"] = "source_status_invalid"
                    else:
                        oi["code"] = "status_mismatch"
        except Fail as exc:
            gout["readbackState"] = exc.code
            if exc.rc in (RC_AUTH, RC_IDENTITY):
                if not write:
                    raise
                gout["stopCode"] = stop_code or exc.code
                record_stop(exc.rc, exc.code)
                for oi in group_items:
                    if oi.get("writeState") == "idempotent":
                        continue
                    oi["verified"] = False
                    oi["status"] = "unverified"
                    if "code" not in oi:
                        oi["code"] = exc.code
                continue
            # 回读响应 jobId 不符说明读到了别的对象：停止后续组、不再重试本次回读，
            # 已发送/未知的写入结果原样保留，不能改成未发送或重写。
            if exc.code == "job_id_mismatch" and not receipt_mismatch:
                gout["stopCode"] = stop_code or exc.code
                record_stop(exc.rc, exc.code)
                for oi in group_items:
                    if oi.get("writeState") == "idempotent":
                        continue
                    oi["verified"] = False
                    oi["status"] = "unverified"
                    if "code" not in oi:
                        oi["code"] = exc.code
                continue
            # 其余写后读失败不影响已发送事实，按已发送/未知状态如实报告。
            for oi in group_items:
                if oi.get("writeState") == "idempotent":
                    continue
                oi.update({"verified": False, "status": "unverified"})
                if "code" not in oi:
                    oi["code"] = exc.code

    total = len(out_items)
    verified = sum(1 for i in out_items if i.get("verified") is True)
    unverified = sum(1 for i in out_items if i.get("verified") is False)
    pending = sum(1 for i in out_items if i.get("verified") is None)
    if stop_rc is not None:
        ok = False
        top_verified = False if write else None
        rc = stop_rc
    elif not write:
        ok = unverified == 0 and total > 0
        top_verified = None
        rc = RC_OK if ok else RC_INPUT
    else:
        top_verified = total > 0 and verified == total and unverified == 0
        ok = top_verified and not receipt_mismatch
        rc = RC_OK if ok else RC_VERIFY
    out = {
        "ok": ok, "command": f"feedback {mode}", "mode": mode, "write": write,
        "serverId": server_id or ctx["server_id"], "groups": group_outs,
        "items": out_items,
        "counts": {"total": total, "verified": verified,
                   "unverified": unverified, "pending": pending},
        "verified": top_verified,
    }
    if stop_rc is not None:
        out.update({"stopped": True, "stopCode": stop_code, "stopRc": stop_rc,
                    "code": stop_code})
    elif receipt_mismatch:
        out["receiptMismatch"] = True
        out["code"] = "job_id_mismatch"
    elif any(i.get("code") == "source_status_invalid" for i in out_items):
        out["code"] = "source_status_invalid"
    elif not ok:
        out["code"] = "feedback_unverified" if write else "entry_not_found"
    emit(out)
    return rc


class Parser(argparse.ArgumentParser):
    """参数错误只报固定类别，不回显原始参数值。"""

    def error(self, _):
        self.exit(RC_INPUT, '{"ok": false, "code": "invalid_arguments"}\n')


def build_parser():
    parser = Parser(prog="paseo-observatory.py", add_help=True)
    target_group = parser.add_mutually_exclusive_group(required=True)
    target_group.add_argument("--target",
                              help="现场已核的本地 loopback daemon 地址，如 127.0.0.1:<port>")
    target_group.add_argument("--owner-socket",
                              help="已核同一 daemon 的官方 ownerEndpoint 绝对路径")
    parser.add_argument("--server-id", required=True, help="预期 daemon serverId")
    parser.add_argument("--paseo-cli", required=True,
                        help="已核的 @getpaseo/cli 包根或其 bin 文件路径")
    parser.add_argument("--timeout", type=int, default=30, help="单次桥调用上限秒")
    sub = parser.add_subparsers(dest="command", required=True)
    inventory = sub.add_parser("inventory")
    inventory.add_argument("--agent-id")
    inventory.add_argument("--batch-timeout", type=int, default=90,
                           help="全批期限秒，默认 90；单次 RPC 另受 --timeout 限制")
    timeline = sub.add_parser("timeline")
    timeline_actions = timeline.add_subparsers(dest="action", required=True)
    summary = timeline_actions.add_parser("summary")
    summary.add_argument("--agent-id", required=True)
    summary.add_argument("--limit", type=int, required=True,
                         help=f"显式正整数上限，1..{TIMELINE_LIMIT_MAX}")
    feedback = sub.add_parser("feedback")
    feedback_actions = feedback.add_subparsers(dest="action", required=True)
    for action in ("dry-run", "apply"):
        cmd = feedback_actions.add_parser(action)
        cmd.add_argument("--item", action="append", required=True,
                         help="JSON 对象 {kind,jobId,entryId,status}，可重复")
    for name in ("report", "finding", "suggestion"):
        group = sub.add_parser(name)
        actions = group.add_subparsers(dest="action", required=True)
        if name == "report":
            for action in ("list", "show"):
                cmd = actions.add_parser(action)
                if action == "list":
                    cmd.add_argument("--agent-id")
                else:
                    cmd.add_argument("--job-id", required=True)
                    cmd.add_argument("--details", action="store_true",
                                     help="显式附加有限明细（有界文本、公开枚举、引用 ID）")
        elif name == "suggestion":
            for action in ("list", "show", "dry-run", "close", "verify"):
                cmd = actions.add_parser(action)
                if action == "list":
                    continue
                cmd.add_argument("--job-id", required=True)
                if action == "show":
                    cmd.add_argument("--details", action="store_true",
                                     help="显式附加有限明细（有界文本、公开枚举、引用 ID）")
                    continue
                cmd.add_argument("--action-id", required=True)
                if action != "verify":
                    cmd.add_argument("--status", required=True)
        else:
            for action in ("dry-run", "close", "verify"):
                cmd = actions.add_parser(action)
                cmd.add_argument("--job-id", required=True)
                cmd.add_argument("--finding-id", required=True)
                if action != "verify":
                    cmd.add_argument("--status", required=True)
    return parser


def main(argv=None):
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        if args.owner_socket is not None:
            owner_socket = validate_owner_socket(args.owner_socket)
            target = "unix://" + owner_socket
            allow_password = False
        else:
            target = validate_target(args.target)
            allow_password = True
        server_id = validate_server_id(args.server_id)
        ctx = {"cli": resolve_cli(args.paseo_cli), "target": target,
               "server_id": server_id,
               "timeout": max(1, min(args.timeout, 120)), "node": shutil.which("node"),
               "batch_timeout": max(1, min(getattr(args, "batch_timeout", 90), 600)),
               "allow_password": allow_password, "owner_socket": args.owner_socket is not None}
        if args.command == "timeline":
            return cmd_timeline_summary(args, ctx)
        if args.command == "inventory":
            return cmd_inventory(args, ctx)
        if args.command == "feedback":
            return cmd_feedback(args, ctx)
        if args.command == "report":
            return cmd_report_list(args, ctx) if args.action == "list" else cmd_report_show(args, ctx)
        if args.command == "suggestion" and args.action in ("list", "show"):
            return cmd_suggestion_list(args, ctx) if args.action == "list" else cmd_suggestion_show(args, ctx)
        kind = "finding" if args.command == "finding" else "suggestion"
        return cmd_entry(args, ctx, kind, args.action)
    except Fail as exc:
        emit({"ok": False, "code": exc.code})
        return exc.rc
    except KeyboardInterrupt:
        emit({"ok": False, "code": "interrupted"})
        return RC_ENV


if __name__ == "__main__":
    sys.exit(main())
