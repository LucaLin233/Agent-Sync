---
name: luno-authoring
description: 代码编写、修复、重构与回归；翻译润色、地区语气适配、软件i18n、文章/SEO及WordPress/Gutenberg编辑发布。
---
# LUNO｜代码与文字制作

## 分支

路径相对技能根。按任务完整读取命中分支，跨项取并集。

所有文字任务（包括软件 i18n 和 WordPress 中的文字工作）均须完整读取 `references/prose.md`〔分支 fidelity〕。

- **代码**。代码编写、修复、重构及代码审查的实施侧核对，完整读 `references/coding.md`〔分支 coding〕。
- **软件 i18n**。涉及 locale 文件、翻译键、复数与地区格式、RTL 或回退，完整读 `references/coding.md`〔分支 i18n〕和 `references/prose.md`〔分支 fidelity〕。改代码或审查代码时连同 `references/coding.md`〔分支 coding〕。
- **文字编辑**。翻译、润色、改写、地区适配、语气转换、文章编辑、标题、摘要与 SEO，完整读 `references/prose.md`〔分支 prose〕和 `references/prose.md`〔分支 fidelity〕。
- **WordPress/Gutenberg**。读写和发布完整读 `references/prose.md`〔分支 wordpress〕。涉及文章内容时连同 `references/prose.md`〔分支 prose〕和 `references/prose.md`〔分支 fidelity〕。

普通 CI 查询和实施侧自验按各自的任务入口处理。正式审查、独立判断、独立验收或独立放行（包括独立核验 CI）另完整读 `luno-core/references/review.md`〔分支 review〕，再按其触发读取后续资源。实施侧自验不能替代独立验收。
