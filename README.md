# agent-kit

一个用于开发本地 AI Agent 工具的 npm workspace。每个项目有独立的说明和测试。首个项目 [cookie](plugins/cookie/) 为 Devin Local 和 Codex 提供匿名网页访问及可选的本机临时登录。

| 目录 | 放什么 |
| --- | --- |
| [plugins/](plugins/) | 自包含插件。专用 Skill、MCP 和站点适配器与插件一起维护 |
| [skills/](skills/) | 可单独安装的 Skill |
| [mcp/](mcp/) | 独立发布的 MCP 服务 |
| [acp/](acp/) | ACP 客户端、Agent 和桥接工具 |
| [docs/](docs/) | 设计决策和扩展说明 |

## 本地开发

推荐 Node.js 24 LTS（24.15+）和 npm。在仓库根目录运行以下命令。

```sh
npm ci --ignore-scripts
npx playwright install chromium
npm test
```

`npm test` 先编译插件，再运行测试，包括无头 Chromium 和 MCP stdio 集成测试。测试不使用真实账号或公网网站。Linux 如缺少浏览器系统依赖，可以改用 `npx playwright install --with-deps chromium`。已有兼容的 Chromium 时可以设置 `COOKIE_CHROMIUM_PATH` 为可执行文件的绝对路径。

## 安装首个插件

Codex 用户可按[本地 MCP 注册指南](docs/codex.md)操作。临时登录默认关闭，需在本机配置 HTTPS 登录地址并在专用浏览器内确认。

在要运行 Devin Desktop 的电脑上完成上述构建。使用已登录的 Devin CLI 执行以下命令，并保留本地目录。

```sh
devin plugins install --local ./plugins/cookie
devin plugins info cookie
```

在 Devin Local 新会话中试用「用 cookie 读取 https://example.com/ 并提取 h1」。如有覆盖所需操作的专用 MCP，优先使用它。详见 [插件说明](plugins/cookie/README.md) 和 [动作适配器设计](docs/website-access.md)。

## 协作

- 新增 Node.js 项目时，把 package.json 放在对应分类的下一层，并更新根目录 package-lock.json。
- 提交前执行 `npm test`。CI 在 main 推送和 PR 上以只读权限安装锁定依赖、编译并测试，无发布步骤。
- 不要提交 Cookie、令牌、浏览器资料、运行轨迹或真实用户页面。测试使用合成页面和虚构域名。

## 授权

仅限明确获授权的内部成员使用、修改和构建。未经书面许可不得对外发布或分发。保留所有权利，详见 [LICENSE](LICENSE)。第三方组件沿用各自的许可。
