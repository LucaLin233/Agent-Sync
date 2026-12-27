// 真实设置存储路径：优先用 PASEO_SERVER_SETTINGS_STORE 覆盖；未指定时从
// devDependency @getpaseo/server 的已装版本解析，保证 npm test / CI 默认不跳过。
import { createRequire } from "node:module";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const EXPORT = "@getpaseo/server";
const RELATIVE_STORE = "dist/server/server/plugins/settings/index.js";

export function resolveSettingsStore() {
  const override = process.env.PASEO_SERVER_SETTINGS_STORE;
  if (override) return override;
  try {
    const entry = realpathSync(require.resolve(EXPORT));
    const root = join(dirname(entry), "../../.."); // .../@getpaseo/server
    const candidate = join(root, RELATIVE_STORE);
    return existsSync(candidate) ? candidate : undefined;
  } catch {
    return undefined;
  }
}

export function missingSettingsStoreReason() {
  return process.env.PASEO_SERVER_SETTINGS_STORE
    ? "PASEO_SERVER_SETTINGS_STORE 不存在或不是可导入的文件"
    : "缺少 @getpaseo/server 的真实设置存储实现";
}
