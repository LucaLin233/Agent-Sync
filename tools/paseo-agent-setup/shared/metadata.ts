import { z } from "zod";
import { defineRpc } from "@getpaseo/plugin";
import { ID } from "./settings";

const serverView = z.object({
  id: z.string(),
  /** 归一后的 MCP 名：`-` 变 `_`，界面据此提示同名冲突。 */
  name: z.string(),
  transport: z.string(),
  /** 认证服务：只给出变量名与配对目标；变量值永远不经过这里。 */
  auth: z.object({
    tokenEnv: z.string(),
    header: z.string(),
    prefix: z.string(),
    url: z.string(),
  }).nullable(),
  /** 普通 http/stdio 的目标或启动命令，只供只读核对。 */
  url: z.string().nullable(),
  command: z.string().nullable(),
  /** 该服务原本许可的 provider；设置里的绑定只能取其子集。 */
  allowedProviders: z.array(z.string()),
  /** 界面只可改开关；目标、变量、命令、provider 绑定都由受信配置决定。 */
  editable: z.object({ enabled: z.boolean(), providers: z.boolean(), target: z.boolean() }),
});

/** 设置页提交的完整表单值；等价于保存文档。 */
const settingsView = z.object({
  providers: z.array(ID),
  sharedEnabled: z.boolean(),
  skillsEnabled: z.boolean(),
  includeSkillIndex: z.boolean(),
  mcpEnabled: z.boolean(),
  servers: z.array(z.object({
    id: z.string(), enabled: z.boolean(), providers: z.array(z.string()),
  })),
  publicServers: z.array(z.object({
    id: z.string(), enabled: z.boolean(), providers: z.array(z.string()), url: z.string(),
  })),
  /** 自定义启动正文；未自定义时省略，保存时也不会把默认原文写回。 */
  sharedPrompt: z.string().optional(),
  disabledSkills: z.array(z.string()),
});

/** 只读元数据：受信配置里可公开的部分，加上首次打开设置页所需的有效值。 */
export const setupMetadataSchema = z.object({
  providers: z.array(z.string()),
  effectiveProviders: z.array(z.string()),
  /** 当前生效的完整设置值：设置页用它作首次表单值，避免表单从空对象起步。 */
  settings: settingsView,
  /** 服务端实际忽略的客户端条目，界面照实反馈。 */
  ignored: z.array(z.object({ id: z.string(), reason: z.string() })),
  /** 设置初始化或更新失败时的固定诊断码；null 表示当前有效。 */
  settingsError: z.string().nullable().optional(),
  /** 是否已有成功采用的设置快照；false 时元数据只是受信配置视图。 */
  settingsAvailable: z.boolean().optional(),
  /** 服务端实际采用的设置 revision；无有效快照时为 null。 */
  settingsRevision: z.string().nullable().optional(),
  shared: z.object({
    enabled: z.boolean(),
    includeSkillIndex: z.boolean(),
    includeBackground: z.boolean(),
    /** 受管检出与技能根：daemon 受信配置的固定路径，界面只展示，不可填写。 */
    checkout: z.string(),
    skillsRoot: z.string(),
    configured: z.boolean(),
    /** 受信配置的启动件路径，只展示。 */
    startupArtifact: z.string(),
    /** 自定义正文与启动件共用的字节上限，来自受信配置。 */
    maxStartupBytes: z.number(),
    /** 当前实际注入的启动正文与来源；读取失败时只给错误码，不给半段内容。 */
    startup: z.object({
      source: z.enum(["custom", "artifact"]),
      /** 当前实际注入的正文（自定义优先）。 */
      text: z.string(),
      /** 受信启动件原文；用于区分「恢复默认」与真正的自定义，读取失败为空。 */
      defaultText: z.string(),
      error: z.string().nullable(),
    }),
    /** Paseo 管理的导入技能根；只展示，不接受客户端路径。 */
    importedRoot: z.string(),
    managed: z.array(z.object({ name: z.string(), description: z.string(), enabled: z.boolean() })),
    managedError: z.string().nullable(),
    /** 导入根读取失败时的错误码；此时 imported 为空，不代表没有已导入技能。 */
    importedError: z.string().nullable(),
    imported: z.array(z.object({
      name: z.string(), path: z.string(), description: z.string(), enabled: z.boolean(),
    })),
  }),
  mcp: z.object({
    enabled: z.boolean(),
    bridgeConfigured: z.boolean(),
    servers: z.array(serverView),
  }),
});

export type SetupMetadata = z.infer<typeof setupMetadataSchema>;

/** 没有受信配置时的空元数据：设置页可用，但没有任何可装配的服务或路径。 */
export function emptyMetadata(): SetupMetadata {
  return {
    providers: [],
    effectiveProviders: [],
    settings: {
      providers: [], sharedEnabled: false, skillsEnabled: false, includeSkillIndex: false,
      mcpEnabled: false, servers: [], publicServers: [], disabledSkills: [],
    },
    ignored: [],
    shared: {
      enabled: false, includeSkillIndex: false, includeBackground: false,
      checkout: "", skillsRoot: "", configured: false, startupArtifact: "", maxStartupBytes: 65536,
      startup: { source: "artifact", text: "", defaultText: "", error: null },
      importedRoot: "", managed: [], managedError: null, importedError: null, imported: [],
    },
    mcp: { enabled: false, bridgeConfigured: false, servers: [] },
  };
}

export const setupMetadataRpc = defineRpc({
  name: "setup-metadata",
  input: z.object({ reload: z.boolean().optional() }),
  output: setupMetadataSchema,
});
