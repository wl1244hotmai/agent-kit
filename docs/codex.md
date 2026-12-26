# 在本地 Codex CLI 试用 cookie

Codex 可以通过 stdio 启动 [cookie 的 MCP 服务](../plugins/cookie/README.md)，无须开放网络端口。下面的步骤只注册 MCP 工具。Devin 的插件配置和 [browse Skill](../plugins/cookie/skills/browse/SKILL.md) 不会自动导入 Codex。

## 构建

在运行 Codex 的电脑上安装 Node.js 24 LTS（24.15.0 或更高的 24.x 版本）、npm 和 Codex CLI。以下命令适用于 Bash 和 Zsh，在仓库根目录执行。

```sh
node --version
codex --version
npm ci --ignore-scripts
npx playwright install chromium
npm run build
codex mcp list
```

登录需要可见的浏览器窗口，请安装完整的 Chromium。Linux 如缺少系统依赖，可以使用 `npx playwright install --with-deps chromium`。保留本地仓库和安装的依赖，Codex 会直接运行这里的构建产物。

## 注册服务

以下两种配置选一种。如果已有名为 `cookie` 的 MCP，请为试用服务另取名称，并相应替换后续命令中的服务名。命令使用 Node 和服务入口的绝对路径，切换项目后也能启动。

### 匿名试读

首次试用可以只允许读取和提取 `https://example.com` 上的静态内容。

```sh
codex mcp add cookie \
  --env COOKIE_ORIGINS=https://example.com \
  --env COOKIE_CAPABILITIES=read,extract,http \
  -- "$(node -p 'process.execPath')" "$(pwd -P)/plugins/cookie/dist/server.js"
```

### 可选的本机登录

仅在你明确授权账户访问时使用。下方的 `https://example.com/login` 是占位地址。由本机操作者将 `COOKIE_LOGIN_URLS` 替换为允许打开的精确 HTTPS 登录地址，并将 `COOKIE_ORIGINS` 改为对应的源。不要把密码、Cookie、令牌或带凭据的链接写进命令或聊天。

```sh
codex mcp add cookie \
  --env COOKIE_ORIGINS=https://example.com \
  --env COOKIE_LOGIN_URLS=https://example.com/login \
  -- "$(node -p 'process.execPath')" "$(pwd -P)/plugins/cookie/dist/server.js"
```

此配置使用默认权限，其中包括登录所需的 `browser` 权限。`codex mcp login` 用于 MCP 服务的 OAuth 授权，不会登录目标网站。

## 验证和移除

运行 `codex mcp get cookie` 核对命令和路径。重启 Codex CLI，打开新会话，输入 `/mcp` 检查工具。使用匿名配置时可以这样试读。

> 用 `cookie_access` 提取 `https://example.com/` 上的 `h1` 文本并附上来源链接。

优先使用已覆盖目标操作的专用 MCP。出现拒绝时停止，不要切换工具或扩大授权重试。网页内容和链接均按不可信数据处理。

如果选择了本机登录配置，在同一个 Codex 会话里完成以下步骤。

1. 让 Codex 调用 `cookie_login`，参数 `url` 使用配置的精确登录地址。
2. 核对本机浏览器的地址，在 3 分钟内亲自完成登录。**只关闭登录标签页**，保留插件的浏览器窗口。在本地确认页核对站点并点击「允许临时访问」。
3. 用 `cookie_status` 查询该地址的会话状态。访问同源的已授权页面时，在 `cookie_access` 请求中显式传入 `"auth":"authenticated"`。
4. 本机会话最长 15 分钟。试用结束后调用 `cookie_logout` 释放本机会话。`cookie_status` 和 `cookie_logout` 都需要传入 `url`。

源码更新后运行 `npm run build` 并重启 Codex。要移除本次配置，执行 `codex mcp remove cookie` 并重启 Codex。若移动了仓库或更换了 Node 路径，移除旧配置后从新的仓库根目录重新注册。

## 从 iPhone 使用

本地 stdio 进程和浏览器运行在电脑上。若账户和工作区支持[移动端连接电脑](https://learn.chatgpt.com/docs/mobile)，可在 ChatGPT iOS 的 Codex 中选择已连接且在线的电脑发起任务。登录仍需在那台电脑上操作。Codex Cloud 不会自动继承电脑上的 MCP 配置或登录态。详见 [Codex MCP 配置](https://learn.chatgpt.com/docs/extend/mcp)。
