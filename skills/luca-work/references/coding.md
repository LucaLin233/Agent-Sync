<a id="branch-coding"></a>
<!-- BEGIN coding -->
## 代码改动

按项目约定和受影响的行为选检查，涉及生成物核生成入口。用能区分新旧行为的样例从用户入口验结果与副作用，覆盖外部输入、权限与故障。慢或偶发故障留命令和预算内命中率。未跑的检查明示。

需求与测试冲突先核契约，联动实现、断言与说明，不削弱有效检查。重构前后跑同组检查，单列行为变化。分批迁移核兼容与旧引用。提交前核差分，撤自己引入的无关改动。既有死代码删除另核授权。

MIT 精选改写，Copyright (c) 2026 Matt Pocock。见 ../LICENSE.matt-pocock.txt 和仓库 skills-sources.md。
<!-- END coding -->

<a id="branch-i18n"></a>
<!-- BEGIN i18n -->
## 软件本地化

先读项目词表和 locale 文件。保留键、变量、占位符和结构，逐语言核缺键、多键、硬编码和混用语言，已接入的文件也要查，专名除外。用项目机制或 ICU 处理复数、性数和插值，不拼串。日期、数字按地区格式化。设默认回退并实测缺译，适用 RTL 时用逻辑属性，实测方向和不同长度的布局。

先跑已有检查。只有验收必需、工具不足且获准写入时才补最小脚本。交代文件、键、检查范围、跳过项和未覆盖语言。

davila7/claude-code-templates，MIT 精选改写，Copyright (c) 2025 Daniel (San) Ávila。见 ../LICENSE.davila7.txt 和仓库 skills-sources.md。
<!-- END i18n -->
