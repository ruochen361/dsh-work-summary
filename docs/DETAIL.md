# dsh-work-summary · 日报 / 周报 / 月报

把「定时写工作日报」扩展成日报、周报、月报三条流水线：采集、校验、写盘、推看板由工具确定性地完成，模型只负责写正文。

运行期数据都放在 `~/.dsh/dsh-work-summary`（Windows：`%USERPROFILE%\.dsh\dsh-work-summary`）：日报、周报/月报、看板、`_主线.md`、`_工作区.md`、`_源数据`、`_归档`、`_日志`、`settings.json`，以及可随时删除的派生索引 `index.db`。首次激活时自动创建，目录可在设置页改；代码与提示词随插件仓库走。

## 它提供什么

| 工具 | 作用 |
|---|---|
| `daily_report_collect` | 运行 `collect-day.ps1` 采集当天痕迹（先自动发现近两天活跃的工作区），返回源数据路径、小节清单、看板未完成条数、工作区列表，以及六节日报模板；超过 60 个源数据时自动按季度归档 |
| `daily_report_save` | 校验六个固定小节（一、今日概览 … 六、明日开场清单），写 `日报-YYYY-MM-DD.md`，按 `#### M-…` 小节维护 `_主线.md` 账本，再把「明日开场清单」推进看板；返回质量软校验 `warnings` 与主线列表 |
| `work_summary_period` | 跑 `collect-range.ps1` 采集区间底稿，按区间日报 + 看板拼四节周报/月报，同款校验后落盘并推看板；`offset: 1` 取上一周期 |
| `daily_report_board` | `show` 列未完成待办；`done` 移到「已完成」；`drop` 移到「已放弃」；`update` 改优先级 / 截止日 / 状态 |
| `daily_report_mainline` | `close` 收口一条主线（状态「完成」+ 记收口日期）；`status` 改成指定状态（「完成」改回「进行中 / 受阻」需 `force: true`）；`list` 按受阻 → 进行中 → 完成 → 放弃列出账本，交付做完但当天日报没写「完成」时不必补写日报 |

`daily_report_save` 缺小节、只写了骨架、或留有 `TODO / 待填 / {{…}}` 时会直接报错且**不写文件**，按报错补齐后重调即可；同一日期重复提交会整篇覆盖。正文里的 `#### M-YYYY-MM-DD-NN` 主线小节会同时维护 `_主线.md`，引用账本外的旧 ID、新 ID 缺小节或状态非法同样报错且不写任何文件。采集写 `_源数据`，超过 60 个时自动把旧文件归档到 `_归档`。

## 质量自检（软校验）

质量检查在结构硬校验之后、写盘之前执行，**只返回提醒，不改变落盘结果**。`daily_report_save` 的结果多一个 `warnings` 数组，`text` 里也会列出同样内容：

- **证据密度**：统计正文中的路径（Windows 盘符、UNC、POSIX/相对路径、带扩展名文件名）与 7–40 位十六进制提交号，去重后少于 `quality.minEvidence`（默认 3）就提醒。
- **空话词**：命中「继续推进 / 加强沟通 / 持续优化 / 进一步提升 / 稳步推进 / 深入推进 / 扎实做好 / 高度重视 / 协同发力 / 形成闭环 / 提质增效 / 落地见效」时列出命中词，提醒换成具体动作、对象或结果。
- **建议可执行性**：`## 五、后续建议` 里既没有路径，也没有命令（`npm test`、`pwsh …`、`Get-…` 等）时提醒补具体文件或命令。

`quality.minEvidence` 可以写成嵌套对象，也兼容扁平的 `quality.minEvidence` 键；非正整数退回默认 3。`warnings` 为空表示没发现问题，日报照常写入并推看板。

## 源数据归档

每次 `collect-day.ps1` 结束时会数一遍 `_源数据/*.md`。超过 60 个时，按文件名里的数据日期排序，把最旧的超出部分按季度打进 `_归档/YYYY-QN.zip`：

- 只处理不是当天的文件；当天文件永远留在 `_源数据`。
- 打包后先读 zip 条目，确认这些文件都在，再删除原文件；失败只写一行「归档失败」，采集照常以退出码 0 结束。
- 同一季度包已存在时用 `-Update` 追加，并在 `_归档/索引.md` 追加一行（归档时间、季度、新增数、区间、包名）。
- 归档结果同时写进当天源数据的「6. 源数据归档」和运行日志；没触发归档时两处都不写。

## 工作区自动发现

`collect-day.ps1` 不依赖单个固定根：每次采集先扫窗口内（`-Date` 当天与前一天，共两个日历日）的 DSH 会话文件 `session.v4.jsonl.zstd`，把每条 `session` 记录的 `cwd` 当成候选工作区：

- 同一路径去重，junction / symlink 解析到真实路径后归并；默认只精确跳过 `HOME` 本身（家目录下的项目仍可发现），并跳过 `HOME\AppData`、`~/.dsh`、数据目录、TEMP、Windows / Program Files / ProgramData 与盘符根，避免把系统目录当工作区。
- 上限 12 个工作区、每区 400 个改动文件、12 个 Git 仓库；单个工作区最多遍历 20000 个目录，到顶就在源数据里注明「目录数超过上限，已停止遍历」。超出的截断并注明，不静默丢。
- 父子工作区同时出现时，子区从父区扫描中剪掉，文件数不重复统计。
- `settings.json` 的 `workspace` 是可选的额外固定根，留空就只按会话发现；给了就一直扫，即使当天没有会话。显式根也拒绝盘符根（`F:\` 这类整盘扫描没有意义）。
- `_工作区.md` 在数据目录首次采集时自动生成：`## 别名` 支持 `- F:\history_novel = 小说`，`## 忽略` 支持 `- D:\scratch`；显式配置的根不受忽略影响。别名只影响显示名，路径仍是真实路径。`<!-- ... -->` 注释块里的示例不生效。
- 找不到内置会话解压组件（Node 24 的 zstd 与 `scripts/zstd-frames.mjs`）或有会话解压失败时，源数据第 0 节会写明警告；不会静默当成「没有工作区」。
- 一个工作区都没发现（没有会话、没有显式根）时，退回数据目录本身，并在源数据里写「未从会话发现工作区，退回指定根。」，不会产出空表。

源数据第 0 节「工作区（近两天活跃）」是一张表：

| 工作区 | 路径 | 近两天会话 | 近两天工具调用 | 当日改动文件 |

第 1 / 2 / 5 节都按 `### 名字（`路径`）` 分块，改动文件、Git 提交与产物目录各归各的工作区。`daily_report_collect` 解析这张表，把 `workspaces`（`name` / `path` / `sessions` / `tools` / `files`）随结果返回；设置页的「工作区」块只读展示最近一次采集发现的工作区。

## 主线账本与日报结构

「主线」是一次完整的交付，可以跨天、跨工作区。日报正文用 `#### M-YYYY-MM-DD-NN 标题` 标记主线，小节内固定三行：

- `- 工作区：绝对路径`（跨多个工作区用逗号分隔）
- `- 状态：进行中 / 完成 / 受阻 / 放弃`（四值精确匹配；「未完成」这类否定式会被拒绝）
- `- 判据：可验收的结果`

`daily_report_save` 是日报进账本的唯一入口，`daily_report_mainline`（或面板「收口」）是唯一的直接改状态入口：

- 写入前读 `<reportDir>\_主线.md`，校验正文引用的每个 M-ID：日期晚于日报日期、日期不是当天且不在账本里、当天新 ID 没有 `####` 小节、缺少 `- 状态：` 行、状态不在四种之内、ID 序号不是两位，都会报错，日报与账本都不写。已收口（完成 / 放弃）的主线被日报改回「进行中 / 受阻」同样直接报错：只允许先走 `daily_report_mainline status force:true` 显式重开，日报侧合并也会冻结该节。
- 校验通过后合并：新 ID 追加；旧 ID 只在日报日期不早于「最近产出」时更新状态与判据，标题 / 工作区 / 看板始终补全，首次产出取较早日期、最近产出取较晚日期——补写旧日报只补证据，不会把已完成回拨成进行中。账本里的 `- 备注：` 会原样保留。
- 账本日期缺失或写成 `—` 时按空处理，周期报告照常生成，区间显示 `— → —`。
- `mainline.stallDays`（默认 3）：未完成且未放弃、最近产出距今 ≥ 阈值的主线在返回值里显示「受阻」；如果「四、问题与风险」没有提到它，追加一条软提醒。
- 采集脚本第 7 节「未清主线」读同一份账本，按 `-Date` 算挂起天数，源数据里就能看到哪些交付停住了；另列最近 7 天已收口条目，提醒写日报时不要再写回进行中。

### 主线收口

交付做完了、当天日报又还没写 `- 状态：完成` 时，不必为了改一个状态补写整份日报：调 `daily_report_mainline { action: "close", id }`，或点面板上那行的「收口」。账本条目的 `- 收口：YYYY-MM-DD` 就是这一次收口的日期（由工具按 `scheduleTimeZone` 取当天）。

- 状态是声明值，不是推导值：收口只改状态与收口日期，`- 最近产出：` 保持原样——最近产出是「最后有证据的日期」，收口是「我宣布这条交付不再推进」，两者可以不同，也不该互相覆盖。
- 收口只写一行 `- 收口：`，同日重复收口是幂等的（第二次返回 `changed: false`，文件不改）；带 `evidence` 时写成 `- 备注：<日期> 收口：…`，同一句不重复追加。
- 把「完成」改回「进行中 / 受阻」等于回拨交付状态，必须显式 `force: true`；重开时收口日期清空，避免账本里同时出现「进行中」和「收口」。完成 → 放弃是换终点而不是重开，收口日期保留。
- 未知 ID 报错并给最近 3 个候选，不新建条目；日报把已收口的主线又写成「进行中 / 受阻」时保存前直接报错、提示先显式重开，`mergeLedger` 兜底冻结该节，不再清收口日期。
- 并发保护：工具与 HTTP 路由共用 `applyMainlineChange`，`daily_report_save` 写账本也走同一个 `queueLedgerWrite`，进程内串行；队列里的任务先重读账本再合并（不能拿保存开始时读到的旧快照写回，否则会把同时发生的收口盖掉）；写文件先落临时文件再 `rename`，最后回读条目数，条数不符即报错，不会留下半截账本。

日报结构：一、今日概览是一张 2–4 行的主线总览表（主线 / 工作区 / 今日产出 / 状态 / 下一步）；二、做了什么按 `### 工作区名（路径）` 分块，块内每条主线一个 `####` 小节；三、结果与产出表增加「主线」列；四、问题与风险、五、后续建议、六、明日开场清单都标 M-ID。六个小节名不变，既有校验与周期聚合不用改。

## 周报 / 月报聚合

`work_summary_period { from?, to?, kind?, offset?, content?, push? }` 把「一段区间」当成一份更大的日报来做：

- 区间：`from` / `to` 成对；都不传时 `week` 取本周一至今天、`month` 取本月 1 号至今天。`kind` 可省，整月判 `month`、跨度 7 天判 `week`、其余 `custom`；最长 400 天。定时任务用 `offset: 1` 取上一个周期（上一周 / 上一月），`offset` 取 0–60，且不能与 `from` / `to` 同时给。
- 采集：`scripts/collect-range.ps1` 写 `_源数据/周期-<from>_<to>.md`，含区间概况、日报覆盖、每日概览、产出汇总、问题与风险、开场清单、看板现状、Git 提交、工作区改动、源数据覆盖、复发候选，以及第 12 节「主线（区间）」——合并日报 `#### M-...` 小节与 `_主线.md` 账本，按工作区分组列出首次 → 最近产出、状态、判据 x/y 与挂起天数；账本里未清、本期日报没写小节的标「本期未推进」；主线 ID 自带的日期晚于区间结束时不会出现（补写历史周期时不倒灌）。
- 正文：四节固定（首节 `本周/本月/本期主线`，末节 `下周/下月/下期开场`，中间「关键产出」「未清与复发」）。不传 `content` 时从区间日报 + `_主线.md` + 看板自动拼草稿；首节按工作区分组，每条主线写成 `M-ID 标题：起点 → 终点（状态，判据 x/y，挂起 N 天）`，跨期未动的标「本期未推进」。传了 `content` 就走同一套缺节 / 空骨架 / 占位符校验。
- 落盘：周报 `周报-<from>_<to>.md`；整月 `月报-YYYY-MM.md`，非整月 `月报-<from>_<to>.md`；自定义 `周期-<from>_<to>.md`。
- 看板：只推最后一节，`push-to-board.ps1 -Section <末节名>`，按标题 / 条目指纹去重，同一区间连跑第二次新增 0 条。

## 投入统计（token / 时间）

`collect-day.ps1` 在采集时就把投入算好，写进源数据第 3.5 节；日报、周报、月报只照抄，不重新估算。

- 数据来源：`~/.dsh/sessions/**/session.v4.jsonl.zstd`（多 zstd frame，由 `scripts/zstd-frames.mjs` 按 RFC 8878 逐帧解）。token 只认 `assistant/message.data.usage`（`inputTokens` / `outputTokens` / `cacheReadTokens` / `totalTokens`），`assistant/attempt` 里的 0 值占位不计。
- 活跃：会话内事件时间排序，相邻间隔封顶 5 分钟再求和；多个并行会话的活跃区间取并集，不直接相加。按工作区表里的「活跃」是组内并集，合计行是全工作区并集，所以合计可能小于各行之和。
- 模型：`assistant/message` 首个 stream 块的时间（`time` 或 `time0`）到消息落盘时间。
- 工具：`tool/call` → `tool/result` 按 callId 配对，单次封顶 10 分钟；`ask_user_question` 与 `plugin_manager` 属于「等你回话 / 审批」，单列 `等你确认`，不计入工具耗时。
- 输出：日报源数据 `## 3.5 投入统计（token / 时间）`，含 `**投入：**`、`**Token：**`、按工作区 11 列表格、口径脚注与 `<!-- dsh-usage {...} -->`；区间源数据 `## 13. 投入（token / 时间，区间）` 按天相加，含覆盖 N/M 天、缺日期、按工作区 9 列表格与 `<!-- dsh-usage-range {...} -->`。缺数据的旧区间不会静默留空：第 1 节写「区间内没有 token/时间数据」，第 13 节提示按正常方式重新采集即可补上。
- Host：`daily_report_collect` 解析当天源数据的注释，返回 `usage` 与 `usageLine`；`work_summary_period` 解析区间注释，自动草稿第一节自带投入两行 + 按工作区表，返回值带 `usage` / `usageLine`。
- 软校验：`daily_report_save` / `work_summary_period` 在源数据有投入、正文却没有任何 token 数字时给一条提醒（不阻断落盘），提醒把 3.5 节的原句补进「一、今日概览」表下。
- 缓存命中率 = `cache / (input + cache)`；金额换算不内置，需要时按单价自己乘。

## 脚本参数契约（`PS_SWITCHES`）

Host 调 PowerShell 脚本时统一走 `runScript`：参数由 `psArg` 拼装，**`-开关` 要么在 `index.js` 的 `PS_SWITCHES` 里裸写、要么按字面值加引号**。漏登记的开关会被单引号包住，PowerShell 就不再把它当开关，而是当位置参数顶进前面的 `[string]` 参数——`-StallDays` 曾这样顶进 `$DshHome`，会话目录变成不存在的 `-StallDays\sessions`，采集每天稳定产出 0 个会话且退出码仍是 0。

- 防线之一：`collect-day.ps1` 开头检查 `DshHome` / `Workspace` / `ReportDir` 是否以 `-` 开头，命中就抛「参数错位」并指向 `PS_SWITCHES`。
- 防线之二：`test/args.test.mjs` 把三个脚本 `param(...)` 里的开关与 `PS_SWITCHES` 双向对账，脚本加参数忘了登记、或清单里留了死条目都会失败。
- 新增脚本参数时：先改脚本、再登记 `PS_SWITCHES`、再跑 `node test/args.test.mjs`。

## 受限沙箱下的采集

DSH 文件沙箱会拒绝对命名管道的访问，PowerShell 里任何「捕获原生进程 stdout」的写法都会失败：`& zstd -d -c $file`、`& zstd -o $tmp $src`、`$x = & git ... 2>$null` 都踩同一个坑（`Access to the path '\\.\pipe\LOCAL\dotnet_...' is denied`），而且沙箱里 `Process.ExitCode` 可能是空值。

- 解压：不依赖外部 `zstd.exe`。`scripts/zstd-frames.mjs` 先按 RFC 8878 逐个 frame 走到帧尾，再交给 Node 24 内置 `node:zlib` 的 `zstdDecompressSync`；多帧不会只解第一帧，截断、尾随垃圾、保留块和声明长度不符都会报错。`Expand-ZstdLines` 选 `DSH_NODE_EXECUTABLE`（或 PATH 里的 Node），设置 `ELECTRON_RUN_AS_NODE=1` 后用 `Start-Process -NoNewWindow -Wait -RedirectStandardOutput/-RedirectStandardError` 把 JSONL 落到 `$env:TEMP\dsh-session-<guid>.jsonl`，按「产物文件存在且非空」判成败，读完即删；DSH 打包的 Electron 用这个环境变量才按 Node 运行，`Process.ExitCode` 可能为空，不能拿它判成败。失败计入 `sessionProblems['decompress']` 并在第 0 节告警，不会静默当成 0 会话。
- Git：先 `& $gitExe --version 2>$null` 探一次，被拒就只在第 2 节写一行「受限环境跳过」，不再让整份源数据失败；循环内再被拒也只记一行。

## 计划任务

`scheduleEnabled` 打开时（默认打开），插件在激活后确保存在三条托管任务。日报按标题（精确或前缀）识别，周报 / 月报按各自标题识别；日报还会用提示词认领引用 `collect-day.ps1` 的旧任务，避免互相认领：

- **日报**：标题 `scheduleTitle`（默认 `每日工作日报`），时间 `scheduleTime`（默认 23:00）。
- **周报**：标题 `weekScheduleTitle`（默认 `每周工作周报`），每周一 `weekScheduleTime`（默认 01:00），生成上一周（周一至周日）。
- **月报**：标题 `monthScheduleTitle`（默认 `每月工作月报`），每月 1 号 `monthScheduleTime`（默认 01:00），生成上一个自然月。

已有任务时：同步提示词到当前版本；周报 / 月报还会把任务的时间与启停对齐 `settings.json` 里保存的值（小时或分钟不同才改 rrule）。都没有时：

- 日报：`scheduleAdopt` 打开则先认领提示词里引用 `collect-day.ps1` 的旧任务，改写提示词但**保留原来的时间与投递会话**；否则新建一条，投递到可复用的新会话（`new_once`）。
- 周报 / 月报：对应 `weekScheduleEnabled` / `monthScheduleEnabled` 为 `true`（默认）才新建，`false` 就不建。

设置页改周报 / 月报的时间或启停时，先写 `settings.json` 再 `schedule.edit`；任务被删掉后，下次重启会按保存的值重建。日报时间仍然只改任务自己的 rrule。

计划任务只是把流程讲一遍，正文规则仍以 `promptPath`（默认插件目录下的 `PROMPT.md`）为准，改规则不用改插件代码。周期任务的提示词要求调用 `work_summary_period` 并传 `{"kind":"week","offset":1}`（月报同理），由工具自己算上一周期。

新建的周报 / 月报任务从下一个触发点开始，不会补跑刚过去的周期；要补当期报告，直接手动调一次 `work_summary_period`。

## 本地索引

`readState` 默认走 `<reportDir>/index.db`，把最近 91 份日报与 40 份周报/月报的结构化字段缓存下来；`/state` 仍然只回这些窗口的正文，全量只回一条 `index` 摘要，不把全部正文塞进路由。索引是派生缓存，删掉 `index.db`（含 `-wal` / `-shm`）后下一次 `/state` 会自动重建，页面数据不变。

- 表结构：`reports`（日期、路径、大小、mtime、行数、产出数、强度分、证据数、标题 JSON、正文）、`periods`（文件、类型、区间、大小、mtime、正文）、`report_mainlines`（日报日期 + 主线 ID，外键级联）、`meta`（schema / parser 版本、文件集、最近重建/对账时间）。
- 对账：每次 `/state` 先 `readdir` 比对文件名集合；新增文件按内容 upsert，删除文件删行；91/40 窗口内 stat 变化才重读。窗口外的老文件不读正文，避免全量扫描。外部改写但 `mtime` 与大小都不变时不保证立刻发现，这是 R13 接受的边界。
- 写入：`daily_report_save` 与 `work_summary_period` 先在文件系统落盘，成功后再 upsert 索引；索引失败只写运行日志并让 `/state` 回退文件读取，不会让日报/周期保存失败。同一文件并发保存时按 `mtime` 守卫，旧内容不覆盖新内容。
- 降级：`node:sqlite` 不可用、数据库损坏、`reportDir` 只读或 `index.enabled=false` 时，`/state` 走原来的逐文件读取，返回 `index.mode = "files"` 与原因；损坏库会被改名为 `index.db.bad-<时间>`（连同 `-wal` / `-shm`），不会阻塞页面。可用 `DSH_WORK_SUMMARY_DISABLE_SQLITE=1` 强制验证降级路径。
- `/state` 返回的 `index` 形如 `{ mode: "sqlite", totalReports, totalPeriods, firstDate, lastDate, rebuiltAt, rebuildMs, reconcileMs }`；`mode: "files"` 时带 `reason`。

## 侧边栏页面

插件带一个浏览器半（`client.js`，由 `package.json` 的 `dsh.client` 声明）：在左侧栏注册「日报」入口，点击后在主区打开同名页面，不必切换会话。

- 面板默认停在「看板」，页签顺序是「看板 / 日报 / 周期 / 统计 / 设置」。日报列表按日期倒序，点一天看正文；日报页顶部还有「主线」面板，读 `_主线.md` 账本：列出未清主线（受阻排前面）、工作区末级目录、状态、最近产出、收口日期与挂起天数，未清的行带「收口」按钮（`POST /dsh-work-summary/mainline`，成功后就地刷新并提示，不必补写日报），账本为空时提示怎么生成。「周期」标签单列周报/月报，点一份看整篇；「统计」按天展示最近 13 周的产出强度，下面再列 30 天产出趋势和看板交付结构，点热力图格子跳到当天日报；标题、列表、引用做了轻量排版，Markdown 表格（表头 + `|---|` 分隔行 + 数据行，首尾竖线可省略）会合成真正的表格（`thead` / `tbody`，按 `:---` / `---:` / `:---:` 左 / 右 / 居中，列数以分隔行为准裁剪补空），其余按纯文本渲染。
- 看板按「待办 / 进行中 / 已完成 / 已放弃」分节展示；待办与进行中再按「已过期 → P1 → P2 → P3 → 未标注」分组，组内按截止日升序、无截止日排最后，同截止日再按日期倒序。每行显示日期、来源、`#h` 指纹与详情，右侧可直接改优先级、截止日、状态，改完立即写回；待办 / 进行中还带「开工」，在当前工作区新建会话并把这条待办发过去。
- 「设置」标签可以改日报文件目录、额外工作区根、日报 / 周报 / 月报的触发时间、临时暂停或恢复投递、改运行日志目录：读写走 `GET|POST /dsh-work-summary/schedule`，POST body 为 `{"reportDir":"D:\\reports"}`、`{"time":"HH:MM"}`、`{"active":true|false}`、`{"weekTime":"HH:MM"}`、`{"weekActive":true|false}`、`{"monthTime":"HH:MM"}`、`{"monthActive":true|false}`、`{"workspace":"D:\\projects"}` 或 `{"logDir":"D:\\logs"}`（logDir 空串表示回落到默认目录）。工作区不用登记，采集时从近两天有活动的 DSH 会话自动发现；输入框只是额外固定的根，留空表示只自动发现，页面下方只读列出最近一次采集发现的工作区。
- 日报时间以那条任务的 rrule 为唯一真源：设置页直接 `schedule.edit` 改 `timing`，不写 YAML，也不另存配置，所以重启后不会被 `scheduleTime` 默认值盖回去（它只在需要新建任务时用一次）。周报 / 月报的时间与启停额外落到 `settings.json`，重启时再对齐任务，任务被删也能重建。
- 页面数据由 Host 的路由提供：`GET /dsh-work-summary/state`（看板全文 + 最近 91 份日报正文 + 最近 40 份周报/月报 + `mainlines` 主线视图 + `index` 索引摘要，`cache-control: no-store`）、`POST /dsh-work-summary/board`（看板写回）、`POST /dsh-work-summary/mainline`（主线收口，body `{"id":"M-2026-12-07-01"}`，可带 `status` / `evidence` / `force`）与上面那条设置路由。每份日报额外带 `lines`（非空行数）、`outputs`（第三节「结果与产出」里的表格行或列表项数）和 `score = lines + outputs * 3`，顶层带 `today`（按 `scheduleTimeZone` 算的当天）。
- 日报与周期正文仍然只读；看板页的写入口只改条目元数据 / 状态，主线面板的「收口」只改账本状态与收口日期，都不动正文。命令行等价操作是 `push-to-board.ps1 -Done/-Drop/-Update` 与 `daily_report_mainline`。「开工」只新建会话并发送任务，不修改看板文件。

## 看板写回

条目格式是 `- [ ] 日期 ｜ 标题 ｜ 来源：… ｜ #h指纹 ｜ @P1 ｜ !2026-11-30`，优先级与截止日两段可省略，老看板不需要迁移。`@P1` / `@P2` / `@P3` 表示优先级，`!YYYY-MM-DD` 表示截止日；`none` 用于清空。

- 页面每行一次只提交一个字段：`POST /dsh-work-summary/board`，body 形如 `{"keyword":"#h12345678","priority":"P1"}`、`{"keyword":"标题片段","due":"2026-11-30"}` 或 `{"keyword":"…","status":"doing"}`；同一指纹跨小节重复时页面会额外带上 `"section":"待办"`。
- `keyword` 优先用条目的 `#h` 指纹，避免标题重复；指纹按完整标签匹配（`#h` + 8 位十六进制，不会命中长指纹的前缀）。也可以用标题子串；匹配到多条直接 400，错误里列出每条候选的行号与小节名。
- 同一 `#h` 指纹可能在「待办」和「已完成」各有一条：同一条任务完成后又被重新加进待办，而指纹是按内容算的。此时用 `section`（脚本里是 `-InSection`，取 `待办` / `进行中` / `已完成` / `已放弃`）指定改哪一条；不加 `section` 会明确报错而不是猜。
- `status` 取 `todo` / `doing` / `done` / `drop`，分别对应四个小节；跨节移动会保留「详情」行，标记完成 / 放弃时补当天日期。只改优先级或截止日时保留原来的完成 / 放弃日期。
- 日报「六、明日开场清单」写成任务清单（`- [ ] 标题`）也能推：勾选框会被剥掉，标题与详情都不带 `[ ]`；`- [x]` / `✅` 开头视为已办，不进看板。旧条目标题里已经有 `[ ]` 时，查重先剥掉再比，不会重复追加。
- 同一条目重复提交同一个值是幂等的；脚本按单条匹配后重写，不会追加副本。失败返回 400 与中文原因，页面在顶部显示，不改本地缓存。

## 看板一键开工

待办 / 进行中条目的右侧有「开工」：在待办所属的工作区新建一个会话，把这条待办作为首条用户消息发出去，直接进入处理，不需要复制标题或手动粘贴。

- 工作区按优先链选：① 条目正文（标题 / 详情 / 来源）里出现的绝对路径，取与 DSH 工作区 `path` 最长匹配的那个，父子工作区时落得更深；② 正文里的 `M-YYYY-MM-DD-NN` 在 `_主线.md` 登记的工作区（页面从 `/state` 的 `mainlines` 取）；③ 当前会话所属的工作区；④ 工作区列表第一项。按钮的 `title` 会写明将用哪个工作区。一个工作区都没有时直接报「还没有工作区」。
- 路径匹配只认路径边界、忽略大小写与 `\` / `/` 差异：`C:\work\docs` 不会命中 `C:\work\docs2`，也不会因为工作区没在 DSH 里登记就硬建会话。
- 新建会话用客户端 `sessions.create({ workspaceId })`；随后用 `sessions.using(sessionId, { source: 'controllerOperation' }, …)` 拿到 `binding.session` 发首条消息，确认被接受后再 `uiWorkspace.openSession(sessionId)` 切过去。这样发送失败时页面还留在看板，能直接看到原因。
- 首条消息包含「看板待办：标题」、登记日期、优先级、截止日、详情、来源和 `#h` 指纹，末尾要求先简短说明计划、直接开始处理，完成后把待办标成已完成。
- 发送走 `session.prompt([{ type: 'text', text }], 'queue')`；它失败时不抛异常，页面检查 `result.ok === false` 并把 `result.error.message` 显示出来。创建期间按钮显示「建会话…」并禁用。
- 这是纯客户端能力，不改 Host 路由和看板文件；页面刷新后生效。没有 `sessions.create` / `sessions.using` 的旧版 DSH 会提示升级。

## 贡献热力图

「统计」页签上半部分把最近 13 周（周一起始，最多 91 天，未来格禁用）排成 7 行 × 13 列的日历格，格子随窗口在 18–44px 之间伸缩，颜色只表示当天日报的 `score`：

- 强度按窗口内**有日报**样本的 25 / 50 / 75 分位动态切 4 档，没有固定阈值；样本少于 4 天时上档会自然空着，不会硬凑。
- 未到日期画成禁用格；有日期但无日报画虚框，点击提示「该日无日报（日期）」；有日报点击切到「日报」页签并定位到该日。
- 格子 `title` / `aria-label` 写明「日期 · N 行 · N 条产出 · 强度 N」，图例注明「行数 + 产出条数 × 3」的口径，颜色不是阅读正文的替代品。
- 数据只来自 `/state`，渲染是纯前端映射；91 格的节点量级不需要额外请求或缓存。

## 统计页

「统计」页签 = 热力图 + 两张卡片，全部由 `/state` 直接算，不新增请求，也不引入图表库。

- **产出趋势**：最近 30 个自然日，按每份日报的 `outputs` 画柱；缺日报的日期补 0，空档不会被“连平”。折线是含当天的 7 日移动平均，首日窗口不足 7 天时按已有天数平均。纵轴取窗口最大值向上取偶数，至少为 2；柱的 tooltip 同时给出当天行数。
- **看板交付结构**：按「待办 / 进行中 / 已完成 / 已放弃」四个小节计数，堆叠条宽度为各状态占比；完成率 = 已完成 / 总数，放弃率 = 已放弃 / 总数，未关闭 = 待办 + 进行中。空看板只显示空态，不画 0 宽度条。
- `buildTrend(state, days = 30)` 与 `boardStats(state)` 是纯函数，`test/stats.test.mjs` 覆盖补零、7 日均值、计数与空看板。

## 配置

| 键 | 默认 | 说明 |
|---|---|---|
| `reportDir` | `~/.dsh/dsh-work-summary` | 数据目录：日报、看板、源数据、归档（不含代码）；设置页可改 |
| `workspace` | 空 | 额外固定扫描的工作区根；留空就只按 DSH 会话自动发现。想看某个不在会话里的目录时再填 |
| `scriptDir` | `<插件目录>\scripts` | 三个 PowerShell 脚本（单日 / 区间 / 推看板）的位置，随仓库走 |
| `promptPath` | `<插件目录>\PROMPT.md` | 日报正文规则，随仓库走 |
| `pwsh` | `pwsh` | PowerShell 可执行文件 |
| `timeoutMs` | `240000` | 单个脚本超时 |
| `pushOnSave` | `true` | `daily_report_save` 默认是否推看板 |
| `quality.minEvidence` | `3` | 日报软校验要求的最少路径/提交号引用数；嵌套或扁平点号键都可 |
| `mainline.stallDays` | `3` | 主线连续多少天没有产出算「受阻」；嵌套或扁平点号键都可 |
| `scheduleEnabled` | `true` | 是否托管计划任务 |
| `scheduleAdopt` | `true` | 是否认领旧日报任务 |
| `scheduleTitle` | `每日工作日报` | 日报任务标题，也是识别依据 |
| `scheduleTime` / `scheduleTimeZone` | `23:00` / `Asia/Shanghai` | 日报触发时间 / 时区；时区也用于判断「今天」 |
| `weekScheduleEnabled` / `weekScheduleTime` | `true` / `01:00` | 周报任务启停与触发时间（周一生成上一周） |
| `weekScheduleTitle` | `每周工作周报` | 周报任务标题，也是识别依据 |
| `monthScheduleEnabled` / `monthScheduleTime` | `true` / `01:00` | 月报任务启停与触发时间（1 号生成上月） |
| `monthScheduleTitle` | `每月工作月报` | 月报任务标题，也是识别依据 |
| `logDir` | `<reportDir>\_日志` | 运行日志目录；设置页改它，留空用默认 |
| `index.enabled` | `true` | 是否使用本地 SQLite 索引；改成 `false` 强制走逐文件读取，便于排障 |
| `index.retryMs` | `30000` | 索引打开/对账失败后的冷却时间；期间 `/state` 直接走文件读取 |

## 运行日志

每次调用脚本都往 `logDir` 里追加一行，文件按天切：`dsh-work-summary-YYYY-MM-DD.log`。

```
2026-11-23 14:31:42 [info] push-to-board.ps1 -Report ~\.dsh\dsh-work-summary\日报-2026-11-23.md -BoardPath ~\.dsh\dsh-work-summary\看板.md → exit 0，812ms
```

- 记的是：脚本名、参数、退出码、耗时；失败时再带 stderr 尾部（截 800 字符）。
- 计划任务同步/认领/创建、设置页改目录或周报 / 月报时间也会落一行。
- 日志目录不可写不会影响日报本身（写失败直接跳过）。
- 设置页的「日志 · 目录」改的就是它，空值表示回落到 `<reportDir>\_日志`；设置（日报目录 + 额外工作区根 + 日志目录 + 周报 / 月报的时间与启停）存在 `~/.dsh/dsh-work-summary\settings.json`。

## 使用示例

```
帮我补一下 2026-11-18 的日报
→ daily_report_collect { date: "2026-11-18" }
→ 读 sourcePath，写正文
→ daily_report_save { date: "2026-11-18", content: "…" }
```

日常只需说「写今天的日报」，模型会依次调用 collect → save。

```
帮我写上周的周报
→ work_summary_period { from: "2026-11-18", to: "2026-11-24", kind: "week" }
→ 工具跑 collect-range.ps1、拼四节草稿、写 周报-2026-11-18_2026-11-24.md、推看板
→ 回复里给：文件路径 + 本周主线 3 条以内
```

也支持 `{ "kind": "month" }` 不传日期（本月 1 号至今天）、`{ "kind": "week", "offset": 1 }` 取上一周，或传 `content` 自己写四节正文。

## 仓库文件与协作

| 文件 | 用途 |
|---|---|
| `AGENTS.md` | 给编码代理的项目约定：结构、命令、日期与时区、校验与发版流程 |
| `index-db.js` | 本地 SQLite 索引：schema、重建/对账、窗口查询、损坏隔离与降级；派生缓存，可删 |
| `test/index.test.mjs` | 本地索引：重建等价、新增/改写/删除增量对账、损坏三件套隔离、禁用回退、写后 upsert |
| `README.md` | GitHub 首页的简短版：功能、安装、工具、常用配置、数据布局 |
| `test/workspace.test.mjs` | 工作区发现：自动发现、`_工作区.md` 别名与忽略、父子去重、无会话回退 |
| `test/zstd-frames.test.mjs` | 会话解压：多帧不丢、截断 / 尾随垃圾报错、空文件与 CLI 原子输出 |
| `test/mainline.test.mjs` | 主线账本：落盘生成、旧 ID 复用不重复、未知旧 ID 拒绝、挂起提醒、采集第 7 节、缺状态行 / 否定状态 / 单数字 ID、补写不回拨、备注保留、已收口拒绝重开 |
| `docs/DETAIL.md` | 本文：机制、计划任务、设置路由、完整配置与限制 |
| `PROMPT.md` | 运行期正文规则，改完下一轮生成生效 |
| `test/route.test.mjs` | 假 ctx 驱动 Host：工具、路由、计划任务、参数校验、热力图统计、看板写回 |
| `test/period.test.mjs` | 周期聚合：四节、命名、offset、看板去重、非法区间 |
| `test/quality.test.mjs` | 质量软校验：空话/缺证据仍落盘、正常日报零提醒、两种阈值配置 |
| `test/archive.test.mjs` | 源数据归档：保留 60 个、季度包字节一致、重复采集不追加、失败不阻断 |
| `test/board-start.test.mjs` | 看板开工：提示词、当前工作区选择、建会话并发送、拒绝原因、无工作区 |
| `test/mainline-close.test.mjs` | 主线收口：list 排序、close 写状态与 `- 收口：`、幂等、未知 ID 候选、非法状态、force 重开、单行收口、完成→放弃、并发写、路由，保存与收口并发不互相覆盖 |
| `test/stats.test.mjs` | 统计页：趋势补零、7 日均值、默认 30 天窗口、看板交付计数、空看板、渲染冒烟 |
| `test/markdown.test.mjs` | 正文表格：表头合成、对齐、列裁剪补空、转义竖线、无分隔行回退纯文本 |

```powershell
npm run check   # node --check index.js / index-db.js / client.js
npm test        # 十五份测试串行跑
```

测试会启动 `pwsh`；受限沙箱可能因命名管道拒绝访问，需要完整权限。`test/markdown.test.mjs` 与 `test/stats.test.mjs` 是纯客户端，不启动 `pwsh`，可以单独跑；`test/mainline-close.test.mjs` 是纯 Host（假 ctx），也不启动 `pwsh`；`test/zstd-frames.test.mjs` 只用 Node 内置 zstd，不启动 `pwsh`；`test/index.test.mjs` 在 `node:sqlite` 不可用时自动 SKIP。测试只写 `test/.tmp-period`、`test/.tmp-quality`、`test/.tmp-archive`、`test/.tmp-workspace`、`test/.tmp-mainline`、`test/.tmp-mainline-close`、`test/.tmp-index`、`test/.tmp-usage`、`test/.tmp-push`、`test/.tmp-zstd-frames` 与 `_probe` 临时根，不碰真实数据目录。`mainline.test.mjs` 的 `pwsh` 子进程用 `stdio: 'inherit'`，在受限沙箱里也能跑（采集日志会直接打到终端）。

## 限制

- 代码（`scripts\` 与 `PROMPT.md`）随插件仓库走，`reportDir` 只放运行期数据；插件不改写它们，只调用。
- 会话采集依赖 Node 24 的 `node:zlib` zstd 与 `scripts/zstd-frames.mjs`（DSH 自带的 Node 24 即可，不需要安装 `zstd.exe`）；解码失败时源数据第 0 节会明确告警。
- 调用脚本走 `pwsh -Command`，命令开头固定把 `[Console]::OutputEncoding` 与 `$OutputEncoding` 设为 UTF-8。管道重定向下 pwsh 默认按系统 ANSI（936）写 stdout，Node 按 utf8 解码就会得到乱码，`已写入 N 条` 这类中文输出将解析失败；改动这行前请先跑一次 `daily_report_board show` 确认中文正常。
- 计划任务只在 Host 运行时投递；关闭插件前请先停掉或改回插件自建的任务，否则投递到的会话会调用不到工具。
- 日报只看文件与会话痕迹，线下工作仍需手动补一句。
- 本地索引只保证窗口内的读取加速，不是检索：关键词全文搜索与跨全量统计留给 R14；索引损坏时 `/state` 会回退文件读取，必要时直接删 `index.db` 即可。
