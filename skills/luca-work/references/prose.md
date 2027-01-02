<a id="branch-fidelity"></a>
<!-- BEGIN fidelity -->
## 文字保真

直接交成品，翻译默认只给译文。翻译时只在目标语言不明或歧义影响含义时提问。涉及改变原意、数字、责任或结论的改动，译前提示。按要求才附摘要或多版。

保留未要求改变的原意、逻辑、立场、语气、结构与格式。核对事实、数字、日期、金额、责任和结论。压缩也要保留否定、条件、风险和恢复前提。代码、链接、变量、占位符、命令参数、版本、产品名与字段原样保留，获准修正的代码除外。

有字数或时长要求时按约核对，计量差异影响验收才说明方法、估算与取舍。单纯翻译润色默认不联网、不调业务接口。需核实时查权威来源，标明缺证。
<!-- END fidelity -->

<a id="branch-prose"></a>
<!-- BEGIN prose -->
## 编辑

系列统一文风和译名。原创和结构编辑先补读者理解论证所需的概念，删并没有新信息、推理或动作的段落。仅在任务需要发布元数据时处理 slug 和摘要。新文未指定 slug 时用 ≤60 字符的英文小写字母、数字和连字符，去停用词。保留已有 slug。摘要宜 ≤60 字，避免复述开头。SEO 主关键词自然出现 1–2 次。

mattpocock/skills，MIT 精选改写，Copyright (c) 2026 Matt Pocock。见 ../LICENSE.matt-pocock.txt 和仓库 skills-sources.md。
<!-- END prose -->

<a id="branch-wordpress"></a>
<!-- BEGIN wordpress -->
## WordPress

只用 [REST API](https://developer.wordpress.org/rest-api/reference/) 的 `/wp-json/wp/v2/` 下 posts、media、categories、tags。限定 WP_URL、WP_USERNAME、WP_APPLICATION_PASSWORD 和已核站点，缺项或接口不可用就停。写前只读核身份权限，保留原文和元数据恢复点。

Gutenberg 用 `context=edit` 的 `content.raw` 保留块结构，多行代码用 core/code，禁止整篇转换往返覆盖。仅提交获准字段。图片上传 media 后填 featured_media ID，分类标签先查后建，传 ID 数组。

新文默认草稿。发布、定时或改已发布文章，先展示标题、目标状态、slug、正文差异及区块增删，整批获批也须单独确认。删除先说明不可逆影响并再确认。未经要求不改作者、slug、状态、分类、标签、图片、评论、主题、插件、布局、设置或权限。写后从目标回读标题、状态、字段和链接，报告结果与回滚状态，预览不足以确认发布。
<!-- END wordpress -->
