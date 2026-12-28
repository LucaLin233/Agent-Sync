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
  roleGuard: z.object({
    enabled: z.boolean(), diagnostics: z.boolean(), providers: z.array(z.string()),
  }).optional(),
  mcpEnabled: z.boolean(),
  servers: z.array(z.object({
    id: z.string(), enabled: z.boolean(), providers: z.array(z.string()),
  })),
  publicServers: z.array(z.object({
    id: z.string(), enabled: z.boolean(), providers: z.array(z.string()), url: z.string(),
  })),
});

/** 只读元数据：受信配置里可公开的部分，加上首次打开设置页所需的有效值。 */
export const setupMetadataSchema = z.object({
  /** 是否存在受信 agent-setup.json；false 表示未配置，不是可保存的空配置。 */
  configured: z.boolean().optional(),
  providers: z.array(z.string()),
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
  mcp: z.object({
    enabled: z.boolean(),
    bridgeConfigured: z.boolean(),
    servers: z.array(serverView),
  }),
});

export type SetupMetadata = z.infer<typeof setupMetadataSchema>;

/** 没有受信配置时的只读空元数据：设置页仍可读取，但不能新增、保存或重置。 */
export function emptyMetadata(): SetupMetadata {
  return {
    configured: false,
    providers: [],
    settings: {
      mcpEnabled: false, servers: [], publicServers: [],
    },
    ignored: [],
    settingsAvailable: false,
    settingsRevision: null,
    mcp: { enabled: false, bridgeConfigured: false, servers: [] },
  };
}

export const setupMetadataRpc = defineRpc({
  name: "setup-metadata",
  input: z.object({ reload: z.boolean().optional() }),
  output: setupMetadataSchema,
});
