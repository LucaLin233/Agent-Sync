---
name: luno-authoring
description: 代码编写、修复、重构与回归，翻译润色、地区与语气适配、软件 i18n、文章与 SEO、WordPress/Gutenberg 编辑发布。仅查 CI 或运行脚本不触发代码编写。
---
# LUNO｜代码与文字制作

## 分支

路径相对技能根。按任务完整读取命中分支，跨项取并集。

文字任务（含 WordPress 中的文字工作与 alt 等）、软件 i18n（含只改 RTL 或回退逻辑）或涉及 WordPress 文章内容（含只读核对）时，均须完整读取 `references/prose.md`〔分支 fidelity〕。

- **代码**。代码编写、修复、重构及代码审查的实施侧核对，完整读 `references/coding.md`〔分支 coding〕。
- **软件 i18n**。涉及 locale 文件、翻译键、复数与地区格式、RTL 或回退，完整读 `references/coding.md`〔分支 i18n〕。改代码或审查代码时连同 `references/coding.md`〔分支 coding〕。
- **文字编辑**。翻译、润色、改写、地区适配、语气转换、文章编辑、标题、摘要与 SEO，完整读 `references/prose.md`〔分支 prose〕。
- **WordPress/Gutenberg**。读写和发布完整读 `references/prose.md`〔分支 wordpress〕。涉及文章内容时连同 `references/prose.md`〔分支 prose〕。

仅查 CI、运行脚本或核对 Surge 配置引用不触发代码编写；修改脚本功能时与 `luno-ops` 及命中的 `luno-surge` 合读。实施侧自验按任务入口处理。正式审查、独立判断、独立验收或独立放行（包括独立核验 CI）另完整读 `luno-core/references/review.md`〔分支 review〕，再按其触发读取后续资源。实施侧自验不能替代独立验收。
