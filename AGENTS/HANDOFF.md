# HANDOFF.md — 交接记录

> 唯一目的：让工具之间不靠"口头转述"交接。**上游交契约，下游交证据。**
> 每完成一次跨工具交付，就在本文件追加一张交接卡。倒序排列，最新的在最上面。

---

## 交接卡模板

复制下面这段，填完贴到本文件顶部。

```
### [任务 ID] 一句话标题
- 状态：待接手 / 进行中 / 已交付 / 已验收
- 上游：工具名 → 下游：工具名
- 分支 / 工作区：
- 契约
  - 范围：必须做什么（3 条以内）
  - 边界：明确不做什么
  - 接口 / 数据口径：
  - 验收标准：可执行、可验证的判据
- 交付物
  - 改动文件：
  - 证据：测试输出 / 截图 / 压测数据 / 日志
- 备注（坑、待确认项）：
```

---

## 隔离约定（写每次交接前先看）

防止两个 AI 同时改同一个工作区导致互相覆盖。

| 工具 | 工作区 | 分支命名 | 写权限 |
|---|---|---|---|
| Trae | 主仓库目录 | `feat/<任务ID>-<简述>` | `src/` `tests/` |
| Qoder | 独立 git worktree | `refactor/<任务ID>-<简述>` | `src/` `tests/` |
| 豆包 | 不占用仓库 | 不产生分支 | `docs/` `deliverables/` |
| WorkBuddy | 不占用仓库 | 不产生分支 | `deliverables/` `scripts/` |

**Qoder 开 worktree 的命令**（避免和 Trae 抢同一个目录）：

```bash
git worktree add ../proj-qoder -b refactor/T-002-export-layer
```

**硬约束**：同一个分支不允许两个工具同时 checkout。交接时必须先 `git status` 干净、提交完成，下游再拉。

---

## 交接卡

### [R-003] 可选接入 lingua-ops 治理台模型池
- 状态：待验收
- 上游：用户 → 下游：Trae（已完成）
- 分支 / 工作区：`feat/R-003-pool-remote`（主仓库目录）
- 契约
  - 范围：
    1. 新增 `server/src/services/poolRemote.ts`：按项目令牌向治理台取有序候选线路（30s 缓存 / 30s 熔断）
    2. 调度线路改为「治理台池优先 + 本地资源池后备」，按 baseUrl+模型去重；本地其它平台线路全部保留
    3. 远端调用回传 usage / failure，治理台据此记账与冷却
  - 边界：不改本地资源池排序与记账；不做治理台反代；不在界面加开关（准入由治理台控制）
  - 接口 / 环境变量：`POOL_REMOTE_URL`（默认 `http://127.0.0.1:8787`）、`POOL_REMOTE_PROJECT`（默认 `languageTV`）、`POOL_REMOTE_TOKEN`、`POOL_REMOTE_ENABLED`
  - 验收标准：见 TASKS.md R-003
- 交付物
  - 改动文件：`server/src/services/poolRemote.ts`（新增）、`server/src/services/llm.ts`、`server/src/services/workflow.ts`、`server/src/config/env.ts`、`.env.example`、`server/src/resources/llmProviders.ts`（讯飞星辰预设，单独 commit）
  - 证据：`npm run typecheck` 通过；`requestLlmRoutes` 改为异步 `resolveLlmRoutes`，远程不可用时回退纯本地
- 上线执行（2026-12-04 12:37）
  - `.env` 已写入 `POOL_REMOTE_*`（0600，未入库），languageTV 由治理台重新拉起，:4577 `/api/health` 200
  - 线上实测 `resolveLlmRoutes()`：共 21 条，remote 19 条排最前、local 2 条保留为后备
- 备注：治理台「项目注册」新建 `languageTV` 并打开「允许调用」，把令牌写进本机 `.env`（不提交）；未配令牌时行为与现在完全一致。

<!-- 以下是完整示例，可保留作为写法参考。 -->

---

### [R-002] 修复生产模式白屏：CORS 白名单缺少自身 origin
- 状态：已交付（待验收）
- 上游：用户（报告 4577 白屏）→ 下游：Trae（已完成）
- 分支 / 工作区：`fix/R-002-cors-origin`

- **契约**
  - 范围：`server/src/app.ts` 的 CORS allowlist 增加生产模式自身 origin（`http://localhost:${port}` / `http://127.0.0.1:${port}`）
  - 根因：vite 构建的 `<script type="module" crossorigin>` 使浏览器以 CORS 模式请求静态资源并携带 Origin 头；白名单只有 dev 的 5277，生产 origin 被拒 → 资源 500 → 白屏。curl 不带 Origin 故一直 200，掩盖问题
  - 边界：不改 cors 依赖与中间件结构；跨机/局域网 IP 访问如遇拦截，用已有 `CORS_ALLOWED_ORIGINS` 环境变量配置
  - 验收标准：带 Origin 请求 200；浏览器实测页面渲染、无 CORS 错误
- **交付物**
  - 改动文件：`server/src/app.ts`（+3 行）、`AGENTS/TASKS.md`、`AGENTS/HANDOFF.md`
  - 证据：复现（带 Origin 500 / 不带 200）→ 修复后治理台 restart → 带 Origin js/css/home 全 200；浏览器 PASS（页面完整渲染 458 节点，JS bundle 200，控制台无错误）
- **备注**：宝典仓库无同款问题（生产 `origin: false` 同源天然放行）。languageTV 由治理台托管重启生效。

---

### [R-001] 手绘 favicon（浏览器标签页图标）
- 状态：已交付（待验收）
- 上游：用户 → 下游：Trae（已完成）
- 分支 / 工作区：`feat/R-001-favicon`

- **契约**
  - 范围：
    1. 手绘 `web/public/favicon.svg`：LibTV 调性（青蓝渐变圆角方块，同页头 `.brand-mark` 色系）+ 深色小电视（双天线圆点 + 播放三角）+ 顶部高光
    2. `web/index.html` 注入 `<link rel="icon" type="image/svg+xml" href="/favicon.svg">`
  - 边界：不生成 .ico / PNG 位图（同宝典口径）；不动工作区内已有的路径去硬化未提交改动
  - 验收标准：vite build 后 `dist/web/favicon.svg` 存在；线上 `GET /favicon.svg` 200 image/svg+xml；浏览器渲染验收通过
- **交付物**
  - 改动文件：`web/public/favicon.svg`（新增）、`web/index.html`、`AGENTS/TASKS.md`、`AGENTS/HANDOFF.md`
  - 证据：`npm run build` 成功（1.65s）；`curl -I /favicon.svg` → 200 image/svg+xml（4577）；浏览器渲染验收 PASS（青蓝渐变 + 深色电视 + 天线圆点 + 播放三角，无 XML 泄露）
- **备注**：工作区另有 4 个路径去硬化未提交文件（EDGE_TTS_PYTHON 相对化 + tts.ts），经确认保留不提交、不在本次范围；提交时只 stage favicon 相关文件。

---

### [T-001] 订单导出 CSV 接口
- 状态：已交付
- 上游：豆包 → 下游：Trae
- 分支 / 工作区：`feat/T-001-export`

- **契约**
  - 范围：
    1. 新增 `GET /api/orders/export`，支持 `status`、`from`、`to` 三个查询参数
    2. 流式输出 CSV，字段顺序固定为：订单号、下单时间、金额、状态、买家手机号（脱敏）
    3. 导出上限 10 万行，超过返回 400 并提示缩小时间范围
  - 边界：不改动 `src/billing/`；不新增第三方 CSV 库，用现有 `csv-writer`
  - 接口 / 数据口径：
    - 金额单位：分（整数），不带小数点
    - 时间为 ISO8601，时区 +08:00
    - 手机号脱敏规则：`138****1234`
  - 验收标准：
    - 单测覆盖：空结果、单行、10 万行、超限、字段含逗号与换行
    - 10 万行导出耗时 < 5s（附压测输出）
    - `npm test` 全绿

- **交付物**
  - 改动文件：`src/order/export.controller.ts`、`src/order/export.service.ts`、`tests/export.spec.ts`
  - 证据：`npm test` 输出 42 passed；压测脚本 `scripts/bench-export.ts` 结果 10 万行 3.8s

- **备注**：CSV 里的手机号脱敏放在了 service 层，下一阶段抽公共层时注意不要重复实现。

---

### [T-002] 导出逻辑跨模块抽公共层
- 状态：待接手
- 上游：豆包 → 下游：Qoder
- 分支 / 工作区：`refactor/T-002-export-layer`（独立 worktree）

- **契约**
  - 范围：
    1. 把 `export.service.ts` 里与业务无关的流式写 CSV 逻辑抽到 `src/common/csv/`
    2. 订单导出改为调用公共层，行为完全不变
  - 边界：不改接口签名、不改字段口径；不顺手改其他模块
  - 验收标准：
    - T-001 的测试一行不改仍然全绿（这是硬指标）
    - `src/common/csv/` 有独立单测
    - 订单模块代码行数下降

- **交付物**：（待填）

- **备注**：这是"行为不变"的重构，最容易出错的地方是偷偷改了字段顺序。
