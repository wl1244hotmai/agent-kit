# cookie

用于 Devin Desktop 的 Devin Local 插件。包含一个 [browse Skill](skills/browse/SKILL.md) 和本机 stdio MCP 服务。使用 [Agent Plugins 1.0](https://github.com/agentplugins/agent-plugins-spec/blob/main/spec/1.0.0.md) 的目录结构。按[仓库说明](../../README.md)构建并[本地安装](https://docs.devin.ai/cli/extensibility/plugins/overview)。源码改动后执行 `npm run build`，重启插件的 MCP 进程。

其他支持 stdio 的本地客户端也可将 command 设为 `node`，args 设为包含 `plugins/cookie/dist/server.js` 绝对路径的数组。无须启动监听端口。

## 工具

`cookie_access` 每次执行一个动作。返回 JSON 文本，包括最终 URL、标题、正文、链接、字段数组、实际策略和引擎。以下为四次独立调用的参数示例，示例搜索站点为虚构域名。

```json
{"url":"https://example.com/","action":"read"}
```
```json
{"url":"https://example.com/","action":"extract","fields":{"heading":"h1","intro":"p"}}
```
```json
{"url":"https://books.example/","action":"search","query":"agent kit","selector":"input[type=search]"}
```
```json
{"url":"https://books.example/results?q=agent+kit","action":"next","selector":"a[rel=next]"}
```

- `search` 在目标页查找搜索框、输入并按回车。仅支持 GET 或页内变化。`next` 前进一页。两者可省略 selector 以使用常见控件。给了 selector 却找不到时会停止。
- 任一动作可附带 fields（1–12 个字段，CSS 选择器最长 200 字符）。每字段最多 10 段，每段 300 字符。正文最多 12,000 字符，最多 30 个链接。页面数据和链接都不可信。
- `auth` 默认 anonymous，登录后仍需显式传入 `"auth":"authenticated"`。未授权或访问被拒绝时停止，不会自动切换身份。
- 每次请求从指定 URL 开始。翻多页时传入上次结果 URL，遇到重复内容或耗尽页数就停止。仅靠内存维护页码的站点不能跨调用连续翻页。

## 取消单次调用

客户端通过 MCP 发出取消通知后，服务会中止这次访问的网络请求，关闭本次操作的无头浏览器，并停止后续重定向和适配器步骤。已经送达站点的请求无法撤回。取消不会触发通用访问重试，不影响并发调用或已授权的临时会话。

取消正在启动的 `cookie_login` 只会清理该调用新开的登录窗口。工具返回 pending 后，登录窗口由用户管理，可关闭专用浏览器或调用 `cookie_logout` 退出。客户端的停止按钮是否发送 MCP 通知取决于客户端实现。

## 临时登录

登录默认关闭。需要桌面上的完整 Chromium（`npx playwright install chromium`）。参考 [Codex CLI 安装步骤](../../docs/codex.md)。以下为虚构站点示例。

1. 由本机操作者设置 `COOKIE_LOGIN_URLS=https://books.example/login`，保留 browser 权限。如设置了 COOKIE_ORIGINS，须包含 `https://books.example`。重启 MCP。
2. 经用户明确要求，调用 `cookie_login` 并传入 `{"url":"https://books.example/login"}`。返回 pending 后，在专用窗口核对域名，亲自登录，关闭网站标签页，再在确认页点击「允许临时访问」。整个流程限时 3 分钟。不要把凭据发给 Agent。
3. 使用同一进程的 `cookie_status` 传入同一 URL。状态包括 none、pending 和 ready。ready 只表示用户已确认且存在临时 Cookie，无法证明账号身份或服务端仍接受该会话。
4. 调用 `cookie_access` 并传入 `{"url":"https://books.example/library","action":"read","auth":"authenticated"}`。会话只用于同源授权 GET。网页提取结果仍会交给 Agent，可能包含个人信息。请只授权可信站点，避免访问会回显请求凭据或秘密的页面。
5. 使用 `cookie_logout` 传入同一 URL，或关闭专用浏览器。已确认的会话在 15 分钟后过期，重复调用不会续期。退出销毁本地会话，不撤销服务端令牌。退出 MCP 后不会恢复会话。

只支持同源 HTTPS 和基于 Cookie 的登录。跨站 SSO、依赖第三方登录资源、仅依赖 localStorage 或必须持续轮换 Cookie 的站点可能不可用。插件不读系统浏览器资料，不导出 Cookie 文件或保存浏览器状态。登录使用非持久化上下文，Chromium 进程本身仍会创建临时工作目录。手动登录页允许同源表单 POST，Agent 的访问权限仍限 GET。只在受信任的独立客户端进程里启用登录，同一进程中不同任务可共享会话。

## 本机授权

在启动 MCP 进程的宿主环境中设置以下变量，修改后重启服务。不要让模型或网页设置这些值。

| 变量 | 默认值与示例 |
| --- | --- |
| COOKIE_ORIGINS | 缺省允许公共 HTTP(S) 源。可收紧为 `https://example.com,https://news.ycombinator.com`，不含尾斜线或路径 |
| COOKIE_CAPABILITIES | 缺省 `read,extract,search,next,http,browser`。只需静态阅读时设为 `read,http` |
| COOKIE_LOGIN_URLS | 缺省禁用。逗号分隔的精确 HTTPS 地址，每个源只允许一个，不含用户信息、查询串或片段 |
| COOKIE_CHROMIUM_PATH | 缺省为 Playwright 安装的 Chromium，只有宿主能指定自定义路径 |

授权列表设为空字符串表示全部拒绝。引擎权限独立，例如 browser 允许浏览器经受控传输加载页面，http 允许直接执行 HTTP 动作。携带 fields 还要求 extract。授权范围为源、动作和引擎，不含 URL 路径级隔离。只向可信任务授予所需权限。GET 也可能触发副作用。

## 限制与排错

- 仅允许标准端口、公开单播地址、同源 GET。每次调用最多 40 次网络请求、单响应 2 MiB、合计 8 MiB，网络预算 20 秒。HTTP 最多跟随 5 次同源重定向。仅处理未压缩的 UTF-8 HTML、纯文本或 JSON。
- 自动化浏览器仅加载同源主页面、脚本、样式、XHR 和 fetch。阻止浏览器重定向、跨源资源、WebSocket、服务工作线程及非 GET 操作。依赖 CDN、验证码、POST 搜索或复杂登录流程的网站可能不可用。
- `CAPABILITY_DENIED`、`DESTINATION_DENIED`、`SITE_DENIED` 等拒绝必须停止。不要切换引擎、改 URL 或扩大授权重试。遇到 `BROWSER_UNAVAILABLE` 或 `ACCESS_FAILED` 也应停止并报告，检查是否安装 Chromium、能否启用其沙箱及网络是否允许直连。传输层不使用系统 HTTP 代理。
- 项目内不记录会话。客户端仍可能保存工具参数和返回的页面内容，请勿用于敏感数据。

指定 selector 会授权操作所选的文本框、链接或按钮。插件检查控件类型，无法保证网页将该控件用于搜索或翻页。只指定自己核实过的控件。适配器无法同时满足指定选择器时返回 `SELECTOR_CONFLICT`，不会改点其他控件。浏览器在提取前等待已发出的请求及其渲染，长轮询可能触发超时。依靠定时器延迟启动的操作可通过适配器的 wait 步骤等待具体结果。
