# 按动作扩展网站访问

客户端先考虑专用 MCP。已有集成明确拒绝的操作必须停止。独立 stdio 服务看不到其他服务的授权记录，跨工具选择由宿主和 Skill 负责。

| 维度 | 如何决定 |
| --- | --- |
| 策略 | 精确源与动作同时匹配时使用适配器。仅动作缺失时选择通用实现 |
| 身份 | 调用声明 anonymous 或 authenticated。首版无登录提供方，后者拒绝执行 |
| 引擎 | 内部计划选择 HTTP 或无头浏览器。通用读取得到成功但无正文的脚本页面时可在原授权内渲染 |
| 授权 | 宿主限定源、动作与引擎。网络层逐跳核验，所有步骤共用同一预算 |

## 添加一个动作

编辑 [适配器表](../plugins/cookie/src/adapters/index.ts)，为目标源添加需要的动作。已有示例只接管 Hacker News 的 next。其他动作继续使用通用策略。下面示例展示一个自定义 TypeScript 处理函数和一个声明式浏览器流程。

```ts
const books: Adapters = new Map([
  ['https://books.example', {
    search: ({ query }) => ({
      engine: 'http',
      url: '/find?q=' + encodeURIComponent(query!),
    }),
    next: {
      engine: 'browser',
      steps: [
        { op: 'next', selector: 'a.more' },
        { op: 'wait', selector: '.results' },
      ],
    },
  }],
]);
```

处理函数是随项目编译的可信代码，只应返回计划。不要在其中直接访问网络、文件或凭据。运行时不会从模型输入、网页或外部文件动态加载代码，TypeScript 扩展本身没有进程级隔离。审查扩展时按本机代码对待。

- 计划中的目标必须保持同源。浏览器交互步骤必须匹配请求动作，wait 只等待选择器。一次计划最多 8 步。
- 已命中适配器后，异常、拒绝、缺失控件和网络错误均为终态。不得以「通用重试」处理。
- 添加合成页面测试，覆盖成功、未覆盖动作和拒绝路径。用 `npm test` 验证。
