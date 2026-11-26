# Antigravity 上下文占用指示器

把 Antigravity（Google 的 agent IDE）**内置但被隐藏**的上下文占用面板，重新注入回输入框。

![胶囊](assets/pill.png)

![展开](assets/popover.png)

数字全部来自官方接口，不做任何 token 估算。

---

## 这个面板本来就有，只是看不到

翻 Antigravity 的 hub 前端 bundle 可以找到完整的实现：会话占用百分比 + 按 `System Prompt / Mcp Tools / Subagents / Skills / Plugins / Tools / Chat Messages` 分组的堆叠条。但它挂在两道门后面：

| 门 | 实际值 |
| --- | --- |
| Mendel 自定义开关 | `enable-context-usage-indicator` |
| 会话类型 | 必须同时是 `cli-hosted-session` |
| 设置项 `contextUsageIndicatorEnabled` | 在客户端 bundle 里写死 `visible: !1` |

所以在正常 GUI 会话里，这个开关既不可见也打不开，面板永远不会渲染。

本仓库不去改 bundle、也不去伪造 flag，而是**用 Electron 的 DevTools 协议往页面里注入一块等价 UI**，数据仍然走 Antigravity 自己的 ConnectRPC 接口。

---

## 数据来源

服务端在轨迹里带着每一步的上下文窗口指标：

```json
{
  "estimatedTokensUsed": 465492,
  "maxContextTokens": 512000,
  "tokenBreakdown": {
    "totalTokens": 465492,
    "groups": [
      { "name": "系统提示词", "numTokens": 5066, "children": [ "..." ] },
      { "name": "子智能体",   "numTokens": 2840 },
      { "name": "技能库",     "numTokens": 4910 },
      { "name": "插件",       "numTokens": 1635 },
      { "name": "规则库",     "numTokens": 941 },
      { "name": "Tools",      "numTokens": 8104 },
      { "name": "Chat Messages", "numTokens": 441996 }
    ]
  }
}
```

几个实测结论，能省掉别人重新挖一遍的功夫：

* **分母是 512000，不是模型目录里的 `maxTokens`。** `GetAvailableModels` 返回的是能力上限（Gemini 4 家族 1,048,576，Claude 5.5 1,000,000），拿它当窗口会算出 3.3% 这种假数字。真正的窗口在 `contextWindowMetadata.maxContextTokens`，同时 `checkpointConfig.maxTokenLimit` 也是 512000。
* **`chatModel` 只挂在 `generatorMetadata` 里，不在 steps 里。** 要取窗口指标必须读 `trajectory.generatorMetadata[last].chatModel.chatStartMetadata.contextWindowMetadata`，翻 steps 是找不到的。
* **`Chat Messages` 会吃掉绝大部分。** 上面例子里 441,996 / 465,492 ≈ 95%，这也是长会话很快撞到 compaction 的原因。
* `Mcp Tools` 这一组只在真的配了 MCP server 时才出现；没配就没有。
* `Tools` 和 `Chat Messages` 在中文词条里没有对应翻译，所以永远显示英文，不是 bug。

---

## 安装

需要 **Node 22+**（用到全局 `fetch` 和全局 `WebSocket`）。

```powershell
git clone <this repo> antigravity-context-indicator
cd antigravity-context-indicator
node agent.js
```

同时让 Antigravity 带上调试端口启动：

```powershell
# Windows 默认安装路径
"%LOCALAPPDATA%\Programs\antigravity\Antigravity.exe" --remote-debugging-port=9333
```

macOS：

```bash
/Applications/Antigravity.app/Contents/MacOS/Antigravity --remote-debugging-port=9333
```

Windows 用户也可以直接用附带的 `launch.cmd`（后台拉起 agent，可选代理）：

```cmd
set AGY_PROXY=http://127.0.0.1:7890
launch.cmd
```

启动顺序无所谓：agent 每 3 秒轮询一次，Antigravity 后启动也能挂上；Antigravity 重启后 agent 会自动重新 attach。

然后打开任意一个会话（URL 形如 `https://127.0.0.1:<端口>/c/<会话id>`），胶囊会出现在模型选择器左侧。

---

## 交互

| 行为 | 说明 |
| --- | --- |
| 胶囊 | 一个状态点 + `已用 / 上限 · 百分比`，无背景色，跟随主题的 `currentColor`，悬停时给 10% 底色 |
| 颜色 | < 70% 绿、≥ 70% 橙、≥ 90% 红 |
| 点胶囊 | 展开分层明细，点分组可下钻到子项（最多 12 条） |
| 生成中 | 胶囊淡到 55% 不透明，提示当前数字来自上一轮 |

---

## 刷新策略：每轮结束只拉一次

整条轨迹的响应有 **36~38 MB**（里面塞了全部 diff 和对话正文），所以不能轮询它。

```text
每 4s --> GetCascadeTrajectorySteps { stepOffset: N }   只回新增的步，几 KB
            |
            +-- 没有新步 --> 什么也不做
            |
            +-- 有新步   --> 标记 dirty，胶囊变淡
                             |
                             +-- 步数静止 10s（这一轮结束）
                                  --> GetCascadeTrajectory 全量拉一次，取最新 contextWindowMetadata
```

实测开销：

| 场景 | 全量请求 |
| --- | --- |
| 一轮生成中 | 0 次 |
| 一轮结束 | 1 次 |
| 静置 4 分钟 | 0 次 |
| 切到另一个会话 | 1 次 |

拿到 36 MB 文本后**不做整体 JSON.parse**：用 `lastIndexOf('"contextWindowMetadata"')` 定位，再用大括号配对截出那一个对象单独 parse，随即把大文本引用置 null 交给 GC。页面 JS 堆稳定在 ~71 MB / 4096 MB；DOM 只多 1 个节点、1 个 4s 定时器、1 个 MutationObserver。注入器是独立 node 进程，RSS ≈ 57 MB（node 空载约 45 MB）。

---

## 工作原理

```text
agent.js --CDP 9333--> Antigravity hub 页面 (Electron)
   |
   | Page.addScriptToEvaluateOnNewDocument(panel.js)   刷新也不丢
   | Runtime.evaluate(panel.js)                        当前页立即生效
   |
   +-- panel.js:
         location.pathname.match(/\/c\/([0-9a-f-]{20,})/)     取会话 id
         POST /exa.language_server_pb.LanguageServerService/GetCascadeTrajectorySteps
         header x-codeium-csrf-token: window.__APP_CONFIG__.csrfToken
         header Connect-Protocol-Version: 1
```

锚点定位：找文本恰为 `极速` 的叶子节点 → `.closest('button')` → 取它的父分组 → `insertBefore(pill, firstChild)`。找不到锚点（换了语言或改了 UI）就退化成右下角浮动胶囊，功能不受影响。

需要换锚点文字时：

```js
window.__AGY_CTX_ANCHOR__ = 'Fast';
```

---

## 文件结构

```text
panel.js        注入到页面里的 UI + 数据抓取（无依赖，纯 IIFE）
agent.js        CDP 注入器（单实例、热重载、自动重连）
launch.cmd      Windows 启动脚本
dev/cdp.js      调试小工具：inject / eval / shot / reload
assets/         README 截图
```

`dev/cdp.js` 用法：

```powershell
node dev/cdp.js eval "document.querySelectorAll('.agy-ctx-pill').length"
node dev/cdp.js eval "JSON.stringify(window.__AGY_CTX_STATE__())"
node dev/cdp.js inject panel.js
node dev/cdp.js shot shot.png
```

---

## 排错

**页面里没有胶囊**

```js
window.__AGY_CTX_STATE__()   // { total, cap, steps, fetches, lastFullAgo, dirty }
```

返回 `null` 说明 panel.js 没注入成功，看 agent 日志里有没有 `attached`。

**`Test-NetConnection 127.0.0.1 -Port 9333` 通，但请求一直不返回**

Windows 上 Antigravity 异常退出后，监听 socket 可能还挂在已经死掉的进程名下，内核照样完成 TCP 握手，于是新实例绑不上、请求永远挂着。表现就是面板突然消失、注入器卡死。处理：

```powershell
Get-NetTCPConnection -LocalPort 9333 -State Listen | Select OwningProcess
Get-Process -Id <上一步的 pid>        # 报「找不到进程」就是幽灵句柄
Stop-Process -Name Antigravity -Force
Stop-Process -Name language_server -Force
# 等端口真正释放后再启动
```

`agent.js` 里所有 `fetch` 都带 4 秒超时，遇到这种情况只会每 3 秒失败重试，不会卡死。

**数字一直不变**

正常。只在每轮结束后刷新；正在生成时胶囊是淡的，表示显示的还是上一轮。

**胶囊跑到右下角去了**

锚点没找到（界面语言不是中文）。设置 `window.__AGY_CTX_ANCHOR__` 或改 `panel.js` 里的默认值。

---

## 卸载

停掉 agent 进程、删掉目录即可。想不重启就移除 UI：

```js
window.__AGY_CTX_INSTANCES__.forEach(function (stop) { stop(); });
```

---

## 说明

依赖 Antigravity 未公开的内部 RPC 与 DOM 结构，版本升级后可能需要跟进修改；调试端口只监听 127.0.0.1，数据不出本机。

验证环境：Antigravity 2.33.0（Electron 44.9.1 + 本地 Go language_server），Windows 11，Node 24。

MIT License.

---

## English TL;DR

Antigravity ships a context-usage panel (percentage plus a breakdown by System Prompt / Mcp Tools / Subagents / Skills / Plugins / Tools / Chat Messages) but gates it behind a Mendel flag combined with `cli-hosted-session`, and the settings toggle is hard-coded to `visible: false`. This repo re-injects an equivalent UI over the Electron DevTools protocol and reads the numbers from the official `contextWindowMetadata` field, with no estimation involved.

Node 22+ required. Launch Antigravity with `--remote-debugging-port=9333`, run `node agent.js`, then open any `/c/<id>` conversation. The pill refreshes once per finished turn; an in-progress turn keeps the previous numbers dimmed.
