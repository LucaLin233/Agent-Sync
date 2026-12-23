import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** Provider 与服务 ID 共用同一字符集；只作标识，不授予任何权限。 */
export const ID = z.string().trim().min(1).max(64).regex(/^[a-z0-9][a-z0-9_-]*$/);
/** 技能目录名：不含下划线，便于与 MCP 的 `-`/`_` 归一规则区分。 */
export const SKILL_NAME = z.string().trim().min(1).max(64).regex(/^[a-z0-9][a-z0-9-]*$/);
/**
 * 客户端可新增的普通服务：只允许 HTTPS 且不含 userinfo。
 * 认证头、变量、命令与参数没有对应字段，所以这条路径无法承载凭据。
 */
export const PUBLIC_HTTPS_URL = z.url().max(2048).refine((raw) => {
  const url = new URL(raw);
  // 与 server/config.ts 的 checkedPublicUrl 同口径：https、无 userinfo、无 query、无 fragment。
  return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
}, { message: "public_url_requires_plain_https" });

const publicServer = z.strictObject({
  id: ID,
  enabled: z.boolean(),
  /** 旧版逐服务绑定；新版界面不写，缺省时挂到所有已登记 provider。 */
  providers: z.array(ID).max(32).optional(),
  url: PUBLIC_HTTPS_URL,
});

const trustedServerSwitch = z.strictObject({
  /** 受信配置里的服务 ID；客户端只能改开关与 provider 绑定。 */
  id: ID,
  enabled: z.boolean(),
  /** 旧版逐服务绑定；新版界面不写，缺省时用该服务在受信配置里的全部允许项。 */
  providers: z.array(ID).max(32).optional(),
});

/**
 * Host 设置只拥有不改变信任边界的字段，全部可选；缺省即沿用 `agent-setup.json`。
 *
 * 认证服务的 scheme/host/port/path/query/header/prefix、token 变量名、stdio 的
 * command/argv、技能根的宿主路径都只从 daemon 受信配置读，schema 里没有
 * 对应键，所以手工 RPC 也无法用设置文档扩大认证目的地或读出其它宿主文件。
 */
export const agentSetupSettings = defineSettings({
  id: "paseo-agent-setup",
  scope: "host",
  version: 1,
  schema: z.strictObject({
    /** 接收本插件装配的 provider；缺省沿用受信名单，空数组表示全部关闭。 */
    providers: z.array(ID).max(32).optional(),
    /** 旧版索引配对开关的一半，仅用于迁移。 */
    sharedEnabled: z.boolean().optional(),
    skillsEnabled: z.boolean().optional(),
    /** 旧版字段，仅读取；新版用 `skillsEnabled`。 */
    includeSkillIndex: z.boolean().optional(),
    /** 受管与导入技能的停用名单；缺省表示全部启用。luno-core 不能被停用。 */
    disabledSkills: z.array(SKILL_NAME).max(64).optional(),
    /** 兼容旧文档，解析时丢弃退役的正文。 */
    sharedPrompt: z.unknown().optional(),
    mcpEnabled: z.boolean().optional(),
    /** 受信配置里已登记服务的开关与 provider 绑定；未知 ID 在服务端忽略。 */
    servers: z.array(trustedServerSwitch).max(64).optional(),
    /** 客户端新增的普通无认证 HTTPS 服务；认证服务不能从这里进入。 */
    publicServers: z.array(publicServer).max(16).optional(),
  }).transform(({ sharedPrompt: _retired, ...settings }) => settings),
});

export type AgentSetupSettings = z.infer<typeof agentSetupSettings.schema>;
