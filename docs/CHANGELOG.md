# CHANGELOG

## v0.4.3 — 2026-12-13（适配 DSH 0.3.0-rc.1）

- `engines.dsh` 由 `>=0.2.2-rc.5 <0.3.0` 放宽到 `>=0.2.2-rc.5 <0.4.0`：0.3.0-rc.1 安装不再被版本门禁挡下
- 对照 0.3.0-rc.1 的包清单与源码复核，接口全部沿用，代码无需改动：Host 侧 `tools.register`（`output.schema` + `render`）、`webServer.register`（`kind`/`path`/`handler`|`resource`）、`schedule.create|list|edit`（`rrule` + `new_once`）、`ctx.logger`；客户端侧 `__ModuleLoader__.load` + `slots.inject`/`slots.register`（`sidebar.panellist` 的 `id`/`order`/`label`、`main` 的 `key`）、`sessions.create|prompt(content, mode)|using`、`workspaces.list`
- 修 `test/push.test.mjs` 在中文代码页（936）下假失败：改用 `-Command` 先把 `[Console]::OutputEncoding`/`$OutputEncoding` 设成 UTF-8 再调脚本（与 Host `runScript` 同一做法），不再依赖父进程控制台代码页

## v0.4.2 — 2026-12-12（修复主线收口后被日报重开：已收口主线拒绝续写进行中，采集第 7 节列出最近已收口）

- 修复主线收口后被日报重开：已收口主线拒绝续写进行中，采集第 7 节列出最近已收口
