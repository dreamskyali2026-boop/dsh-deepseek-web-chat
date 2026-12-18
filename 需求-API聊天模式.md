# API 聊天模式 · 需求对齐（以官方 chat-demo 为基准）

> 第 16 版　·　2026-12-08　·　基线 V3.4.0　·　状态：P0 已交付；A3 图片附件已交付（V3.12.0），P1/P2 其余项待排期
> 参考实现：<https://github.com/deepseek-ai/chat-demo>（MIT，v0.1.4）
> 在线 demo：<https://cdn.deepseek.com/chat-demo>
> 关联：`待开发需求.md` §4「明确不做」第 85 / 88 条

## 0. 结论

1. 插件现在没有任何 API 配置项：面板是加载 `chat.deepseek.com` 的 `<webview>`，消息靠 DOM 抓取，设置全在 localStorage。**改配置做不到，必须改代码。**
2. 官方 `chat-demo` 就是"API 聊天"的标准答案：**一句 system + thinking 开关 + 两个服务端工具 + 服务端标题**，请求本身 0.4–0.7 秒出字。它把"API 聊天"做成了一个静态前端，可当作本插件的实现范本（MIT，可借鉴代码）。
3. 你在 DSH 主对话觉得 API 比网页慢，**不是 API 慢，是 agent 外壳**：6.4 KB 系统提示 + 35 个工具（34 KB schema）+ `max` 思考预算 + 首轮额外的标题请求 + 工具循环。裸 API 与网页是一个速度量级。
4. 因此插件要做的 API 模式，应当**直连官方协议**（Host 代理、浏览器只拿 SSE），而不是套用 DSH 的 agent 提示词或 `ctx.llm`；否则只能拿到官方 demo 的一小部分能力（没有搜索、引用、阅读链接、服务端标题）。

## 1. 现状：为什么"只改配置"不行

| 环节 | 现状 | 证据 |
| --- | --- | --- |
| 面板内容 | `<webview>` 加载 `https://chat.deepseek.com/` | `client.js:9`、`client.js:9112–9119`、`client.js:9610` |
| 消息来源 | 网页 DOM，虚拟列表滚动抓取 | `selectors.json`、抓取与 12 秒分段逻辑 |
| 发送方式 | 插件只"填入"网页输入框，用户手动发送 | `client.js` 的 composer 填充函数 |
| 设置项 | localStorage `dsh-deepseek-web-chat.settings.v1` | `client.js:15`、`client.js:91–108` |
| Host 半 | 只有一条读消息正文的认证路由 | `index.js:12` |
| 出站请求 | 只有远程选择器与版本检查（GET） | `client.js` 的 `SELECTORS_URL` / `REPO_URL` |
| API Key / Base URL / 模型 | **不存在任何字段** | 全文件无 `api.deepseek.com`、无鉴权头、无 key 输入 |

## 2. 官方参考实现说明了什么

### 2.1 请求契约

`src/services/chat/store.ts:43–64` 定下全部默认值，`src/services/api/client.ts` 负责发送：

```http
POST https://api.deepseek.com/anthropic/v1/messages
x-api-key: <API Key>
content-type: application/json
accept: text/event-stream
```

```json
{
  "model": "deepseek-flash",
  "stream": true,
  "system": "该助手为DeepSeek，由深度求索公司创造。",
  "messages": [
    { "role": "latest_reminder", "content": "2026-12-06,星期日,广东,Web,中文" },
    { "role": "user", "content": [{ "type": "text", "text": "……" }] }
  ],
  "thinking": { "type": "disabled" },
  "safety_check": { "level": "high" },
  "tools": [{ "type": "deepseek_read_url", "name": "deepseek_read_url" }],
  "title": { "enabled": true }
}
```

要点：

- **system 只有一句话**（`store.ts:45`）。这是与网页版同速的关键，也是与 Harness agent 提示词的根本差别。
- `thinking` 默认 `disabled`；打开后，本轮思考块和 `signature` 必须在本轮续写时原样回传（`reply.ts` 的 `toAssistantParam`），历史轮次的思考不回传。
- `latest_reminder` 是扩展角色：日期、星期、地区、`Web`、语言，用逗号拼接，插在每次提问前（`latestReminder.ts`）；内容不变不重复插入。
- `tools`：`deepseek_read_url` 常开；`deepseek_web_search` 由 Search 开关追加。声明这两个工具或 `safety_check.level=high` 即进入**扩展模式**（`types.ts` 注释）。
- `title` 只在需要补标题的那次请求携带；标题从 `message_delta.delta.title` 返回，**不额外发请求**。
- 历史上下文只保留"提问 + 有效回答"成对的轮次；失败、被拒、空回答不进上下文（`reply.ts` 的 `getContextRounds`）。

### 2.2 流式事件

以 `message_stop` 结束，不发送 `[DONE]`：

| 事件 | 内容 |
| --- | --- |
| `message_start` | `message.id`、`model`、初始 `usage` |
| `content_block_start` | `text` / `thinking` / `server_tool_use` / `web_search_tool_result` / `web_fetch_tool_result` |
| `content_block_delta` | `text_delta` / `thinking_delta` / `signature_delta` / `citations_delta` |
| `content_block_stop` | 块结束（思考块据此记结束时间） |
| `message_delta` | `stop_reason`（`end_turn` / `max_tokens` / `tool_use` / `refusal`）、累计 `usage`、`title` |
| `message_stop` | 结束 |
| `ping` / 注释行 | 保活，忽略 |

引用挂在文本块上（`citations`，`web_search_result_location`），搜索与读链接以 `server_tool_use` + 结果块出现，带 `kind`（`search` / `read_link` / `deep_search` / `image_search`）。安全拒绝时客户端要丢弃已下发的思考与正文，只保留工具块。

### 2.3 错误与重试

`src/services/api/errors.ts`：

| HTTP | 归类 | 是否重试 |
| --- | --- | --- |
| 401 | `unauthorized` | 否 |
| 402 | `insufficientBalance`（跳 `platform.deepseek.com/top_up`） | 否 |
| 413 | `tooLarge` | 否 |
| 429 | `rateLimited` | 是 |
| ≥500 | `serverBusy` | 是 |
| 无状态码 | `network` | 是 |

流中 `event: error` → `ApiError('stream')`；`message_stop` 前断流 → `interrupted`；非 `text/event-stream` 响应 → `protocol`。Key 校验用 `GET https://api.deepseek.com/models`（Bearer，不产生费用）。

### 2.4 附件

`POST https://api.deepseek.com/anthropic/v1/files`（multipart，`x-api-key` + `anthropic-beta: files-api-2025-04-14`），消息里用 `{type:"image"|"document", source:{type:"file", file_id}}` 引用。`document` 在扩展模式不支持（返回 400）。文件数量/容量超限、解析失败按 400 文案识别。

**已交付（V3.12.0）**：只做图片（JPEG / PNG / GIF / WebP，源文件 ≤ 20 MB，单条消息 ≤ 8 张）。官方端点由 Host 的 `POST /api/deepseek-web-chat.file` 转成 Files API 上传，消息用 `image` + `source.type:"file"`；自定义端点没有文件接口，改为内联 base64（Anthropic `image` / OpenAI `image_url` / Responses `input_image`），Host 按协议转换。官方文档称 Files API 与图片输入配合 `deepseek-flash` 使用，其他模型以服务端为准。文档（PDF/Word/PPT）仍未支持，留作 A3 的下一步。

### 2.5 本地数据与 API Key（demo 做法，插件不能照搬）

- demo：API Key 存 localStorage（`chat-demo:api-key`），会话与附件存 IndexedDB；支持 ZIP 导入导出。
- 插件：**Key 只能在 Host 读**（`ctx.credentials.resolve('DEEPSEEK_API_KEY')`，且只用于出站请求），客户端只拿"已配置/未配置"；会话存客户端本地（P0 localStorage 限量，P1 IndexedDB）。
- demo 是纯前端演示，跨域直连 API；插件走 Host 代理，既避开 CORS，也不把 Key 交给渲染进程。

## 3. 为什么"API 聊天比网页慢"——实测与归因

### 3.1 API 本身并不慢

2026-12-06 22:20，用你已保存的 `DEEPSEEK_API_KEY` 直连 `api.deepseek.com/anthropic/v1/messages`，单轮短问：

| 请求 | 首个可见 token | 首事件 | 总耗时 |
| --- | --- | --- | --- |
| `deepseek-flash`，thinking off | **0.40 s** | 0.33 s | 0.55 s |
| `deepseek-flash`，effort low | 0.69 s | 0.26 s | 0.79 s |
| `deepseek-flash`，effort high | 0.65 s | 0.24 s | 0.77 s |
| 同上 + 20k 字 system | 1.20 s | 0.62 s | 1.40 s |
| `deepseek-v4-pro`，effort low | 2.27 s | 0.31 s | 2.60 s |

按官方 demo 的完整扩展请求（短 system + `safety_check` + `read_url` + `title` + `latest_reminder`）重放：thinking off 首个正文 0.41 s，`message_delta.title` 正常返回"二分查找定义"；thinking on 首字 0.66 s，`signature_delta` 正常下发。**契约可用，速度与网页同量级。**

### 3.2 DSH 主对话多出来的开销

本会话的 `request/header` / `system/message` 实测：

- 系统提示约 **6.4 KB**（含技能目录、运行环境、工具说明）；
- **35 个工具**，schema 约 **34 KB** JSON；
- profile 默认 `reasoningEffort: max`（`agent-default-model`），每轮先思考再出正文；
- 首轮额外一次标题 LLM 请求（`session/title-llm-request`），与主请求并发；
- agent 可能在一轮里多次调用工具，用户看到的是"步骤 + 等待"。

这些是 agent 的设计，不是 API 的问题。即使调优（`off` + `deepseek-flash`），主对话也不会变成裸聊天。

### 3.3 想让主对话快一点

1. 模型选择器 → **推理等级 → 关闭 / off**（默认是 max）。
2. 用 `deepseek-flash`，不要 `deepseek-v4-pro`。
3. 设置 → 通用设置 → **性能与用量 → 详细**，输入框下方会显示每轮的 **TTFT / LLM 耗时**，可自行对比。
4. 首轮最慢（无前缀缓存、且要补标题），后续同会话会快；但仍受 35 个工具与长提示词约束。

### 3.4 对插件 API 模式的意义

官方 demo 的请求就是"裸聊天"：一句 system、最多两个服务端工具、思考默认关。插件 API 模式照这个契约实现，TTFT 应与网页版同一量级（实测 0.4–0.7 s），而不是主对话那种 agent 节奏。

## 4. 冲突：新需求撞上反路标

`待开发需求.md` §4：

- 第 85 行：把网页版包装成 API / 模型供给 Harness
- 第 86 行：多账号轮询刷额度
- 第 88 行：**内置第二个通用聊天客户端**

"插件里加 API 聊天界面"正是第 88 条。必须同时修订边界，否则做出来自己犯规。

建议改为：
> ~~内置第二个通用聊天客户端~~ → 不做通用多模型聊天客户端；仅保留 DeepSeek 官方 API 的「API 聊天模式」，用于网页额度不可用时的第二意见与复核。不读取网页 Cookie，不调用网页内部接口，不做任何绕过额度的自动化。

## 5. 三种方案

### 方案 A：不改插件，Harness 主对话走 API（零代码，今天可用）

配置见 §12。优点：0 代码、按 token 计费、工具链完整。缺点：没有第二面板，接力/复核/桌宠用不上；agent 节奏比网页慢（§3.2）。适合"只想继续聊"。

### 方案 B：插件新增「API 聊天模式」（V3.0）

面板增加"聊天来源"开关：`网页`（现状）/ `API`（新）。API 模式下面板渲染本地会话界面，Host 直连官方协议并转发 SSE；接力/复核/增量改读结构化消息，不再抓 DOM。**按官方 demo 的契约实现**。

优点：保住插件全部价值；不消耗网页额度；接力保真度更高（无选择器改版、无 12 秒分段）；速度与网页同量级。缺点：约 1500–2000 行客户端代码 + 约 300 行 Host；要修订反路标；多一套存储与费用提示。

### 方案 C：只把"复核 / 提问"搬上 API（V2.5）

网页聊天保持原样，只把复核与 Quick Ask 的请求改走 API，回复以卡片嵌在面板。改动小，但主聊天仍受额度限制。**不建议单独做**。

## 6. 方案 B 的实现基准：Host 直连，而不是 `ctx.llm`

| 能力 | DSH `ctx.llm`（deepseek-official） | Host 直连官方协议 |
| --- | --- | --- |
| 流式文本 / 思考 | ✅ | ✅ |
| 模型目录 | ✅ `listModels` | ✅ `GET /models` |
| 思考开关 | 只能经由 `effort=off` 间接表达 | ✅ `thinking.type` 直接控制 |
| `safety_check` | ❌ | ✅ |
| `deepseek_read_url` / `deepseek_web_search` | ❌（只支持客户端工具） | ✅ |
| 服务端标题 | ❌ | ✅ `title.enabled` |
| `latest_reminder` 扩展角色 | ❌ | ✅ |
| Files API | 部分（attachments） | ✅ |
| 重试 / 错误码 | ✅ 现成 | 自写，规则见 §2.3 |
| 凭据 | ✅ 复用 `DEEPSEEK_API_KEY` | ✅ `credentials.resolve` 同一引用 |
| 与官方 demo 一致性 | 低 | **高** |
| 与 DSH 内部 API 的升级耦合 | 高 | 低（公开协议） |

结论：直连。多写约 300 行传输代码，换来官方 demo 的全部能力与更低的升级耦合；`chat-demo` 是 MIT，SSE 解析、事件合并、错误分类可以直接借鉴（保留 LICENSE 归属）。

Key 来源：Host 每次请求前 `ctx.get('credentials')` → `resolve('DEEPSEEK_API_KEY')`（运行时引用即字符串），失败返回 `401 / key-missing`。与 Harness 的 DeepSeek 卡片共用同一个 Key；插件设置只显示"已配置 / 未配置"，不接收明文。P2 再考虑插件独立 Key（`credentialKey` 记录）。

## 7. 分阶段

| 阶段 | 内容 | 估算 |
| --- | --- | --- |
| P0 可聊 | 模式开关、API 会话界面、SSE 流式、停止/重试、thinking 开关、模型选择、服务端标题、错误映射、本地历史（localStorage 限量）、纯文本 + 代码块渲染 | 1.5–2 人日 |
| P1 接回插件 | 接力/复核/增量改读结构化消息、Quick Ask 支持 API、Markdown 子集（标题/列表/表格/链接）、搜索开关与引用渲染、`read_url`、字符与 token 统计 | 1.5 人日 |
| P2 对齐 demo | 图片附件上传（Files API + 自定义内联，V3.12.0 ✅）、文档解析、`max_tokens` 续写、历史导出/导入、KaTeX/Mermaid（视构建能力）、费用预算与提示 | 1.5–2 人日 |

总计约 4.5–5.5 人日（不含 UI 打磨与上架）。

## 8. 配置项（插件设置新增一组）

| 字段 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `chatSource` | `'web' \| 'api'` | `'web'` | 聊天来源；`api` 时面板切到本地会话界面 |
| `apiModel` | string | `'deepseek-flash'` | 官方模式来自模型目录；自定义模式为手填模型 id |
| `apiEndpoint` | `'official' \| 'custom'` | `'official'` | 官方地址或自定义服务地址 |
| `apiBaseUrl` | string | `''` | 自定义 Base URL（http/https，≤500） |
| `apiProtocol` | `'openai' \| 'anthropic'` | `'openai'` | 自定义端点的协议 |
| `apiCustomModels` | string | `''` | 自定义模式的可选模型列表（逗号/换行分隔） |
| `apiEffort` | `'off' \| 'low' \| 'high' \| 'max'` | `'off'` | 推理等级；V3.17.0 起取代 `apiThinking`（旧布尔仅用于迁移：true → high，false → off） |
| `apiSearch` | boolean | `false` | 智能搜索；对应是否声明 `deepseek_web_search` |
| `apiShowReasoning` | boolean | `true` | 是否展开思考内容（不影响请求） |
| `apiHistoryTurns` | number | `20` | 随请求发送的完整轮次上限（上下文预算） |
| `apiMaxTokens` | number \| null | `null` | 不传则用服务端默认 |
| `apiAutoTitle` | boolean | `true` | 是否带 `title.enabled` 自动补标题 |
| `apiNoticeCost` | boolean | `true` | 首次进入 API 模式提示按 token 计费 |
| `apiSourceUrl`（只读） | — | — | 当前 API 地址 `https://api.deepseek.com`，P2 再开放自定义 |

说明：demo 的 `temperature`、`max_tokens` 都不暴露；`safety_check` 固定 `high`、`latest_reminder` 默认开启，放"高级"里可关。

## 9. 技术方案

### Host（`index.js`）

- `inject: ['connection']`；`credentials` 可选（缺失时 API 模式置灰）。
- `POST /api/deepseek-web-chat.chat`（`requestBody: 'streaming'`）：校验小 JSON（模型、消息、开关），解析 Key，`fetch` 上游 `…/anthropic/v1/messages`，把 SSE 原样（或按需改写）转发给浏览器；`request.signal` 直接传给上游，浏览器断开即停止生成。
- `GET /api/deepseek-web-chat.models`：`GET /models`（Bearer），返回 id 与元数据；同时用于 Key 校验；结果缓存 10 分钟。
- `GET /api/deepseek-web-chat.key`：返回 `{ configured, masked? }`（`credentials.describe`），绝不返回明文。
- 错误映射按 §2.3；上游响应头、Key、请求体不写日志；响应加 `cache-control: no-store`。

### Client（`client.js`）

- 新增"API 会话视图"一套组件，复用现有面板外壳、顶栏、设置弹层、桌宠、`shell.overlay`。
- SSE 解析：按行累积、忽略 `ping`/注释、`data:` 多行拼接；事件合并照 `reply.ts` 的 `applyEvent`（文本块、思考块 + 签名、引用、工具块、`message_delta`）。
- 停止：`AbortController` → 路由 signal → 上游 abort；已生成内容保留。
- 标题：`message_delta.title` 写入会话；用户重命名后不再自动覆盖。
- 上下文：只把"提问 + 有效回答"成对轮次发给上游；思考块历史不回传；`latest_reminder` 变化才插入。
- 渲染：P0 纯文本 + 围栏代码块；P1 安全子集 Markdown（标题、列表、引用、表格、链接、行内代码），全部先转义、禁止原始 HTML、链接加 `rel="noopener noreferrer"`。KaTeX/Mermaid 需要额外依赖，P2 再评估。
- 存储：P0 localStorage（50 会话 / 单会话 200k 字符 / 2000 条），P1 改 IndexedDB；切换模式不丢；网页模式的历史不受影响。
- 切换模式时 **webview 保持挂载**（`display: none`），因为 DSH 的浏览器分区不持久，销毁后切回要重新登录。
- 兼容：老版本 DSH 无 `credentials` 或路由不可用时，API 选项置灰并说明原因；其余功能不受影响。

### 测试（`tests/*.test.mjs`）

SSE 解析（多行 data、ping、error 帧、无 `[DONE]`）、事件合并（thinking 签名、引用、工具块）、错误分类与重试判定、标题提取、上下文裁剪、Key 不出现在任何返回值。

## 10. 验收标准

1. thinking off、`deepseek-flash`、短 system：**首个正文 token ≤ 1.2 s（p50），≤ 2 s（p90）**（本机实测 0.4–0.7 s）。
2. thinking on：思考内容 ≤ 1 s 开始出现；正文随后流式输出；刷新后思考与签名仍在，可用于续写。
3. 停止：1 s 内中断，已输出内容保留，不产生后续请求。
4. 401 → "API Key 未配置或无效" + 去设置指引；402 → 余额不足 + 充值链接；413 / 429 / 5xx 按 §2.3 提示；只有 network / 429 / 5xx 自动重试。
5. 首条回复后标题自动出现，且**没有额外标题请求**。
6. Search 开启时出现 `web_search_tool_result` 与正文引用角标；关闭时不声明该工具。
7. 客户端 DevTools 搜不到明文 `sk-`；localStorage 里没有 Key；日志无 Key。
8. 切回网页模式后，网页登录态与网页会话仍在，无需重新登录。
9. 现有网页模式功能（接力、复核、增量、桌宠、防投屏）行为不变，测试全绿。
10. 未配置 Key 时 API 模式给出明确指引，且不产生任何出站请求。

## 11. 风险与合规

- **条款**：只用官方 API；不读取网页 Cookie、不调用网页内部接口、不做绕过额度的自动化。§4 的边界必须写进 README。
- **扩展字段**：`safety_check` / `title` / `deepseek_*` 工具 / `latest_reminder` 属官方"扩展模式"，随 API 演进；以 `chat-demo` v0.1.4 为基准，加能力探测与降级（缺字段时退回基础模式）。
- **费用**：按 token 计费，搜索与文件另计；首次提示，P2 加预算上限；复核仍默认不自动发送。
- **隐私**：正文发往官方 API（与网页版同性质）；敏感信息体检与打码在 API 模式继续生效；不新增上报。
- **维护**：`client.js` 已约 500 KB 单文件，再 +1500–2000 行会逼近维护上限；建议 P0 前先抽纯函数到 `lib/`（对应 D3）。
- **渲染能力**：客户端插件只能拿到 React/ctx/host/styles/console，没有 Markdown/KaTeX 依赖；P0 必须接受纯文本降级，否则要自写解析器或把解析逻辑打进 bundle。
- **平台**：依赖 `credentials` 与流式 `connection.fetch`；DSH 升级需回归。

## 12. 现在就能做的配置（方案 A，零代码）

当前 profile 已挂载 `deepseek-official`（API Key）与 `deepseek-account`（账号）两条路由，无需改 `cordis.patch.yml`：

1. **设置 → 模型 → DeepSeek 卡片 → API 密钥**，填入 `sk-…` 保存（只写不读；明文在 `~/.dsh/.credentials.yaml` 的 `DEEPSEEK_API_KEY`）。也可用同名环境变量启动。
2. 模型选择器选 `deepseek-flash`（或 `deepseek-v4-pro`），即设为新会话默认值。
3. 想快：同一菜单把**推理等级**调到 `off`；想看数据：设置 → 通用设置 → 性能与用量 → **详细**，输入框下方有 TTFT。

边界：只改变 Harness 主对话；插件面板不受影响，仍走网页额度。

## 13. 需要拍板

1. 是否按本文契约做方案 B？建议先做 P0（能聊、能停、能重试、标题、thinking），确认手感后再接接力。
2. Key：复用 DSH 的 `DEEPSEEK_API_KEY`（推荐，零额外配置），还是插件独立 Key？
3. 默认 `chatSource`：网页优先（手动切 API），还是 API 优先？
4. Search / 附件是否必须进 P1？还是先只做纯文本？
5. 历史存客户端本地（demo 同款）还是写进 Host/Session 日志？

## 14. 决策记录

- 结论：按方案 B 落地 P0；Host 直连官方 Messages 协议，Key 复用 `DEEPSEEK_API_KEY`，默认 `chatSource = web`，设置里手动切换。
- 版本：V2.5.0 官方 API 聊天 → V2.6.0 插件自己的 Key → V2.7.0 自定义服务地址 → V2.8.0 OpenAI Responses 协议与自定义思考/搜索 → V2.9.0 自定义供应商注册表（多供应商、独立 Key、面板切换，旧配置自动迁移）→ V3.12.0 图片附件（官方 Files API、自定义内联 base64、粘贴/拖拽、看大图）→ V3.13.0 聊天搜索（侧栏放大镜、本地标题 + 正文检索、命中高亮与跳转定位）。
- 已交付：`chat|file|models|key|providers|info|title` 七组路由；API 会话界面、流式、停止/重试、DeepThink/搜索、模型选择、自动标题、错误映射、本地会话；安全 Markdown 渲染；图片附件（V3.12.0，官方 Files API / 自定义内联）；会话搜索（V3.13.0，仅本地）；官方/自定义端点与三种协议。
- 待排期：A1 接力/复核接回、A2 搜索来源与引用、A3 的文档解析（图片已交付）、A4 续写/导出、A5 费用、A6 富文本、A7 搜索筛选与快捷键（见 `待开发需求.md` §4.5）。
- 反路标修订：第 88 条收窄为「不做通用多模型客户端或模型市场；允许用户填写自己的服务地址、Key 与模型，不预置第三方提供商目录、不做多账号与额度轮询」。
- 备注：Host 半新增路由，升级后需重启 Harness 一次；客户端刷新页面即可。
