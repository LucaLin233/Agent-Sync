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
 * command/argv、共享原文与技能根的宿主路径都只从 daemon 受信配置读，schema 里没有
 * 对应键，所以手工 RPC 也无法用设置文档扩大认证目的地或读出其它宿主文件。
 */
export const agentSetupSettings = defineSettings({
  id: "paseo-agent-setup",
  scope: "host",
  version: 1,
  schema: z.strictObject({
    /** 接收本插件装配的 provider；缺省沿用受信名单，空数组表示全部关闭。 */
    providers: z.array(ID).max(32).optional(),
    sharedEnabled: z.boolean().optional(),
    /**
     * 技能索引的独立开关。缺省表示旧版配对语义：索引跟随共享启动且尊重
     * 受信配置的 `includeSkillIndex`；保存过该字段后两者互不影响。
     */
    skillsEnabled: z.boolean().optional(),
    /** 旧版字段，仅读取；新版用 `skillsEnabled`。 */
    includeSkillIndex: z.boolean().optional(),
    /** 受管与导入技能的停用名单；缺省表示全部启用。luno-core 不能被停用。 */
    disabledSkills: z.array(SKILL_NAME).max(64).optional(),
    /**
     * 自定义共享启动正文。缺省或空白时回读受信 `startupArtifact`；只替换本插件
     * 追加的启动段，不改角色 Profile、GLOBAL 或其它 prompt。
     */
    sharedPrompt: z.string().max(1048576).optional(),
    mcpEnabled: z.boolean().optional(),
    /** 受信配置里已登记服务的开关与 provider 绑定；未知 ID 在服务端忽略。 */
    servers: z.array(trustedServerSwitch).max(64).optional(),
    /** 客户端新增的普通无认证 HTTPS 服务；认证服务不能从这里进入。 */
    publicServers: z.array(publicServer).max(16).optional(),
  }).strict(),
});

export type AgentSetupSettings = z.infer<typeof agentSetupSettings.schema>;

/**
 * UTF-8 字节数（与 TextEncoder/Buffer.byteLength 同口径）：
 * 按码点计 1/2/3/4 字节，孤立代理项按替换字符 U+FFFD 自然计 3 字节；
 * 不依赖运行时全局 TextEncoder。
 */
export function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (const character of value) {
    const code = character.codePointAt(0)!;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes;
}
