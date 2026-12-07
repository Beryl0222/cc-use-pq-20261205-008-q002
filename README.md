# 道路通告语义核对台

在向公众发布道路通行简讯前，核对原文涉及的道路、方向、车道、车型和时间。工具保留词语在原文中的位置。合成样本只供离线核对，不能查询实际路况。

使用 Node.js 22。首次准备运行 `npm ci --ignore-scripts`，之后可离线执行 `npm run build`、`npm test`、`npm run acceptance` 和 `npm run thread-acceptance`。运行 `npm start` 可查看可用命令，实际调用也可使用 `node dist/src/cli.js`。

## 输入与解释

主文件是一个 JSON 对象，含 `lexicon` 和 `documents`。道路包含 `id`、`area`、`name`、`aliases`、`directions`。每个方向包含 `id`、`aliases` 和车道编号 `lanes`。车型集合 `vehicles` 含型号 ID 和可识别别名。使用这份字典来判断全部车道或车型是什么。

资料含 `id`、`channel`、`kind`、`published`、`offset` 和 `text`。时刻字段使用 UTC ISO 字符串，`offset` 是来源当地时区相对 UTC 的分钟数，缺省为 480。可用 `area`、`roadHint` 缩小歧义地名。原始资料类型为 `authority`、`observer`、`relay`，分别代表权威发布、现场观察和转述。转述请登记 `refersTo` 指向的来源。只有同一发布渠道能通过 `supersedes` 替代既有声明，并且只在两个声明共同覆盖的范围内生效。待审文本单独用 `draft` 类型。

`received` 是资料入库（核对台实际接收）的 UTC 时刻，缺省等于 `published`；因此一条更正可以 `published` 更早却 `received` 更晚，“当时能看到什么”与“通告何时发出”分开核对。`continues` 登记短消息显式补充、承接的既有通告编号（也兼容 `supplements`、`continuesFrom`、`follows` 字段名；转发短句的 `refersTo` 同样作为显式来源链）。没有可用显式链时，跨文档承接只在同渠道、先于本条入库的声明中寻找结构相容的先行词；不按路名或时间最近配对。「上述路段」类承接沿用原方向与限定，「另一侧/对向」类只翻转方向，道路、车道编号和车型集合一律继承先行声明（同一文档内紧邻子句也按此翻转）。若有两个映射到不同范围、会改变通行决定的有效先行词，短句保留 `continuation-ambiguous` 待核问题且不生成断言；显式声明的原文尚未入库时记 `continuation-pending-source`。晚到原文入库后，新一版汇总可据此复核此前无法确认的范围；已保存报告仍按其 `knownAt`（以 `received` 为准）复现当时结论。

`extract` 分别保留声明和无法核定的短句。文本支持阿拉伯时间、明确的本地日期、今天和明天。区间右端不包含在有效时间内。没有时刻的声明使用发布时刻起至词典 `maxDefaultHours` 的工作期限，缺省 12 小时。只写“单道”、没有方向、方向冲突、无明确日界的反向时间区间或其他待证条件时，应查看提取问题。单文档内支持就近的“该段”“其余”以及紧邻的“另一侧”承接；跨消息的“上述路段/另一侧”由 `threads` 承接链解析。引号、计划和未确认说法不会单独确立一个有效范围。

## 日常核对

- 用 `survey` 浏览资料和问题，`wording` 回读提及、触发词与原文，`sources` 查询原始来源，`aliases` 检查名称冲突。
- 用 `threads` 核对跨文档短句承接：`--known` 可指定当时已入库的时刻，输出每条短句的先行词、裁决（`bound`/`ambiguous`/`pending`/`unresolved`）、继承后的道路方向车道车型与候选；`feed-replay --from --to` 按 `received` 时刻逐快照重放，给出接收顺序、每步承接裁决、各范围状态变化和始终未被替代的独立通知。`npm run thread-acceptance` 运行「两条同渠道相邻通知＋『另一侧』补充＋晚入库更正引用」的端到端重放核对。
- 用 `range` 看某方向的车道和车型状态。查询指定事实发生时间与当时能看到的已知时间（按 `received` 过滤，缺省等于 `published`）。每片区间有确认理由及相反话语。两个同渠道的观察不是两份独立证据。`changes` 对照更新前后，`conflicts` 保留同范围的相反说法。
- 用 `verify` 核对待发文案。草稿覆盖任何缺证或相反范围都会产生指出原文的结果，默认输出聚合视图，`--full` 输出原子范围的原因。用 `compare` 查两版草案的结论，用 `rewrite` 对照字面改写是否改变了可提取的含义。
- `save`、`read` 和 `replay` 用本地目录保存并核对报告。重复保存相同资料得到同一摘要，同名内容变化必须另取名字。需要人工标注回归时，`check-labels` 按唯一引文与路段、方向、车道、车型、状态和语气核对；未标注的候选不等于错误。

`search` 可按关键词、已知时点和可选道路方向找原句；`passages` 同时列出转述的原始来源。 `worklist` 汇总多份待发稿在同范围和时段的疑点，`packet` 可输出人工核查所需的原句与依据。 `safe-copy` 只为已确认的车道、车型和时段生成可回读的文案，未知范围单独列出。
