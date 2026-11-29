import { defineRpc, type RpcInput, type RpcOutput } from "@getpaseo/plugin";
import { z } from "zod";
import { SKILL_NAME } from "./settings";

/** 技能链接必须为公开 HTTPS URL，支持的站点由 daemon 校验。 */
export const SKILL_LINK = z.url().max(2048).refine((raw) => {
  const url = new URL(raw);
  return url.protocol === "https:" && !url.username && !url.password && !url.hash && !url.search;
}, { message: "skill_link_requires_https" });

/** 设置页只提交一个公开链接；下载、包结构校验与固定导入根都由 daemon 完成。 */
export const importSkillRpc = defineRpc({
  name: "skills.import",
  input: z.strictObject({ url: SKILL_LINK }),
  output: z.object({
    name: z.string(),
    path: z.string(),
    files: z.number(),
  }),
});

/** 删除只接受已导入技能的目录名；不能传宿主路径。 */
export const removeSkillRpc = defineRpc({
  name: "skills.remove",
  input: z.strictObject({ name: SKILL_NAME }),
  output: z.object({ name: z.string() }),
});

export type ImportSkillInput = RpcInput<typeof importSkillRpc>;
export type ImportSkillOutput = RpcOutput<typeof importSkillRpc>;
export type RemoveSkillInput = RpcInput<typeof removeSkillRpc>;
export type RemoveSkillOutput = RpcOutput<typeof removeSkillRpc>;
