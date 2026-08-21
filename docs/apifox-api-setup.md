# 番茄时钟 Apifox Mock 接口配置说明

> 对应前端代码：`src/services/api.js`
> 文档版本：2026-08-21
> 适用：Apifox 2.x +「在线 Mock / 本地 Mock」

---

## 一、全局约定

### 1.1 统一响应结构（所有接口必须遵守）

```jsonc
{
  "code": 200,       // 数字类型，200=成功，非 200=失败
  "msg": "操作成功",  // 提示信息（中文，可给用户直接展示；最多 20 字）
  "data": {}         // 业务数据，对象/数组/任意，失败可返回 null
}
```

**关键口径（必须严格遵守）**：
- `code` 必须为 **数字 200**，不是字符串 `"200"`；`HTTP 2xx + code !== 200` 也视为失败（见 [api.js 响应拦截器](../src/services/api.js#L91-L112)）
- `msg` 建议中文短文案，避免 `HTTP 500` / `Request failed` 等技术词汇
- `data` 中列表字段必须是 **数组**；空数据返回 `[]`，不是 `null` 或 `{}`
- 失败示例：`{"code": 500, "msg": "服务繁忙，请稍后重试", "data": null}`

### 1.2 时间格式

| 字段 | 格式 | 说明 |
|---|---|---|
| `createTime` | ISO 8601 字符串，带 T 和 Z | `2026-08-21T03:02:11.000Z`（`new Date().toISOString()`）|
| `date` | 本地时区 `YYYY-MM-DD` | `2026-08-21`，**不使用 UTC** |

---

## 二、核心数据模型

### 2.1 TimerConfig（计时器配置）

对应接口：`GET/PUT /timer/config`

| 字段 | 类型 | 必填 | 范围 | 默认 | 说明 |
|---|---|---|---|---|---|
| `studyDuration` | `number`（整数）| ✅ | 1 ~ 180 | 25 | 专注时长，单位**分钟** |
| `restDuration`  | `number`（整数）| ✅ | 1 ~ 60  | 5  | 休息时长，单位**分钟** |

示例：
```json
{ "studyDuration": 45, "restDuration": 10 }
```

---

### 2.2 Task（学习任务）

对应接口：任务 CRUD

| 字段 | 类型 | 必填 | 约束/枚举 | 说明 |
|---|---|---|---|---|
| `id`          | `string` | ✅ | 唯一，建议时间戳字符串 `String(Date.now())` | 主键 |
| `content`     | `string` | ✅ | 长度 1~100 | 任务名称（非空、去前后空格）|
| `description` | `string` | ❌ | 长度 0~500，默认 `""` | 任务描述 |
| `status`      | `string` | ✅ | 枚举：`"0"` / `"1"` | `"0"`=未完成, `"1"`=已完成（**必须字符串**,不是数字 0/1）|
| `createTime`  | `string` | ✅ | ISO 8601 | 创建时间 |

示例：
```jsonc
{
  "id": "1787234914000",
  "content": "复习高数第 3 章",
  "description": "重点是极限和连续性",
  "status": "0",
  "createTime": "2026-08-21T03:02:11.000Z"
}
```

---

### 2.3 ClockRecord（打卡记录）

对应接口：打卡 CRUD；每日一条（date 唯一）

| 字段 | 类型 | 必填 | 约束 | 说明 |
|---|---|---|---|---|
| `date`       | `string` | ✅ | `YYYY-MM-DD`，唯一 | 打卡日期（本地时区） |
| `studyTime`  | `number` | ✅ | ≥ 0，整数 | 当日累计专注分钟数（可 0） |
| `createTime` | `string` | ✅ | ISO 8601 | 实际打卡时间 |

示例：
```json
{
  "date": "2026-08-21",
  "studyTime": 150,
  "createTime": "2026-08-21T14:30:00.000Z"
}
```

---

### 2.4 StatisticItem（统计项）

对应接口：`GET /stat/week` & `GET /stat/month`

| 字段 | 类型 | 必填 | 约束 | 说明 |
|---|---|---|---|---|
| `date`      | `string` | ✅ | `YYYY-MM-DD` | 日期（本地时区） |
| `studyTime` | `number` | ✅ | ≥ 0，整数 | 当天专注分钟数（无数据填 `0`） |

示例：
```json
{ "date": "2026-08-15", "studyTime": 90 }
```

---

## 三、统一响应包装（泛型）

以下"Response"全部表示"把 `data` 放到统一响应的 data 字段中"。

| 响应名（约定） | `data` 类型 |
|---|---|
| `TimerConfigResponse`   | `TimerConfig` |
| `TaskResponse`          | `Task`（单条，新增/更新后返回） |
| `TaskListResponse`      | `Task[]`（数组；空返回 `[]`） |
| `ClockResponse`         | `ClockRecord`（单条） |
| `ClockListResponse`     | `ClockRecord[]`（数组；空返回 `[]`） |
| `StatisticListResponse` | `StatisticItem[]`（7 或 30 条，**日期补 0**）|
| `EmptyResponse`         | `{}` 或空对象（删除/清空后返回） |

---

## 四、10 个接口详细定义

> 所有路径的**统一前缀**：`VITE_API_BASE_URL` 指向 Apifox Mock 域名，**前端 axios 配置 baseURL 后，实际请求 URL = `baseURL` + 下列 Path**。Path 自身**不带 `/api` 前缀**（否则会形成 `/api/api` 重复前缀，见§9 的检查）。

---

### 4.1 GET /timer/config — 获取默认计时配置

- 说明：首次打开页面调用，返回当前（或 Mock 设定的）专注/休息分钟数
- **Method**：`GET`
- **Path**：`/timer/config`（注意：路径里不写 `/api`）
- Query 参数：无
- JSON Body：无

成功响应（200）：
```jsonc
{
  "code": 200,
  "msg": "获取成功",
  "data": {
    "studyDuration": 25,
    "restDuration": 5
  }
}
```

---

### 4.2 PUT /timer/config — 保存自定义计时配置

- **Method**：`PUT`
- **Path**：`/timer/config`
- Query 参数：无
- **JSON Body**：`TimerConfig`

```json
{
  "studyDuration": 45,
  "restDuration": 10
}
```

成功响应（200）：
```jsonc
{
  "code": 200,
  "msg": "保存成功",
  "data": {
    "studyDuration": 45,
    "restDuration": 10
  }
}
```

Mock 建议：把 Body 原样返回为 `data`，并保留状态。

---

### 4.3 GET /task/list — 获取任务列表

- **Method**：`GET`
- **Path**：`/task/list`
- Query：无
- Body：无

成功响应（200）：
```jsonc
{
  "code": 200,
  "msg": "获取成功",
  "data": [
    {
      "id": "1787234914000",
      "content": "复习高数第 3 章",
      "description": "重点是极限和连续性",
      "status": "0",
      "createTime": "2026-08-21T03:02:11.000Z"
    },
    {
      "id": "1787234915000",
      "content": "背单词 100 个",
      "description": "",
      "status": "1",
      "createTime": "2026-08-20T09:00:00.000Z"
    }
  ]
}
```

**校验点**：`data` 必须是数组，空数据返回 `[]`。

---

### 4.4 POST /task/add — 新增学习任务

- **Method**：`POST`
- **Path**：`/task/add`
- Query：无
- **JSON Body**：

| 字段 | 类型 | 必填 | 约束 |
|---|---|---|---|
| `content`     | `string` | ✅ | 1~100 字，去前后空格 |
| `description` | `string` | ❌ | ≤500 字 |

请求示例：
```json
{
  "content": "做一套英语阅读真题",
  "description": "2025 年 Text 1-4"
}
```

成功响应（200）：
```jsonc
{
  "code": 200,
  "msg": "新增成功",
  "data": {
    "id": "1787234999999",
    "content": "做一套英语阅读真题",
    "description": "2025 年 Text 1-4",
    "status": "0",
    "createTime": "2026-08-21T05:00:00.000Z"
  }
}
```

Mock 建议：为新任务生成唯一 `id`，`status="0"`，`createTime=nowISO()`。

---

### 4.5 PUT /task/update — 更新任务状态或内容

- **Method**：`PUT`
- **Path**：`/task/update`
- Query：无
- **JSON Body**：整个 Task 对象（含 `id`；至少包含 `id + 要改的字段`）

```jsonc
{
  "id": "1787234914000",              // 必填，主键
  "status": "1"                       // 只改状态
  // 或 "content":"...", "description":"..."
}
```

成功响应（200）：返回更新后的完整 Task
```jsonc
{
  "code": 200,
  "msg": "更新成功",
  "data": {
    "id": "1787234914000",
    "content": "复习高数第 3 章",
    "description": "重点是极限和连续性",
    "status": "1",
    "createTime": "2026-08-21T03:02:11.000Z"
  }
}
```

---

### 4.6 DELETE /task/delete — 删除单条任务

- **Method**：`DELETE`
- **Path**：`/task/delete`
- **参数位置**：Query（不是 Body；必须显式校验）

| Query 名 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | `string` | ✅ | 任务 ID |

请求示例：`DELETE /task/delete?id=1787234914000`

> ⚠️ **特别检查**：前端代码 `http.delete('/task/delete', { params: { id } })`（见 [api.js deleteTask 封装](../src/services/api.js#L440-L454)），如果 Apifox 把 `id` 放在 Body，则匹配失败 → 触发 fallback → 永远走本地。**必须把 `id` 配置在 Query 参数 tab**。

成功响应（200）：
```json
{
  "code": 200,
  "msg": "删除成功",
  "data": { "id": "1787234914000" }
}
```

---

### 4.7 DELETE /task/clear — 清空全部任务（接口清单未列，项目约定）

- **Method**：`DELETE`
- **Path**：`/task/clear`
- Query：无
- Body：无

成功响应（200）：
```json
{
  "code": 200,
  "msg": "清空成功",
  "data": {}
}
```

> 若 Apifox 静态 Mock 不自动"清空"列表数据，只要返回成功即可（前端已在本地同步清空，再 GET /task/list 由 Mock 保持独立数据——见§11 的持久化说明）。

---

### 4.8 GET /clock/list — 获取全部打卡记录

- **Method**：`GET`
- **Path**：`/clock/list`
- Query：无

成功响应（200）：
```jsonc
{
  "code": 200,
  "msg": "获取成功",
  "data": [
    { "date": "2026-08-19", "studyTime": 180, "createTime": "2026-08-19T23:30:00.000Z" },
    { "date": "2026-08-20", "studyTime": 120, "createTime": "2026-08-20T22:15:00.000Z" }
  ]
}
```

---

### 4.9 POST /clock/add — 提交当日学习打卡

- **Method**：`POST`
- **Path**：`/clock/add`
- **JSON Body**：

| 字段 | 类型 | 必填 | 约束 |
|---|---|---|---|
| `date`      | `string` | ✅ | `YYYY-MM-DD`，当天日期（本地时区）|
| `studyTime` | `number` | ✅ | ≥0 整数，当日累计分钟 |

请求示例：
```json
{ "date": "2026-08-21", "studyTime": 75 }
```

**约束**：同一 `date` 只能打卡一次；重复提交建议返回 `code=500, msg="今日已打卡"`。

成功响应（200）：
```json
{
  "code": 200,
  "msg": "打卡成功",
  "data": {
    "date": "2026-08-21",
    "studyTime": 75,
    "createTime": "2026-08-21T13:00:00.000Z"
  }
}
```

---

### 4.10 GET /stat/week — 近 7 天学习统计

- **Method**：`GET`
- **Path**：`/stat/week`
- Query：无
- 返回：**固定 7 条**，按日期升序（最早一天在前），`studyTime` 无数据补 0

成功响应示例（假设今天 2026-08-21）：
```jsonc
{
  "code": 200,
  "msg": "获取成功",
  "data": [
    { "date": "2026-08-15", "studyTime": 60 },
    { "date": "2026-08-16", "studyTime": 0  },
    { "date": "2026-08-17", "studyTime": 90 },
    { "date": "2026-08-18", "studyTime": 180 },
    { "date": "2026-08-19", "studyTime": 45 },
    { "date": "2026-08-20", "studyTime": 120 },
    { "date": "2026-08-21", "studyTime": 75 }
  ]
}
```

**规则（§7 要求）**：7 条连续，从 `今天 - 6 天` 到 `今天`；每天都要有条目；缺失日期的 studyTime=0。

---

### 4.11 GET /stat/month — 近 30 天学习统计

- **Method**：`GET`
- **Path**：`/stat/month`
- Query：无
- 返回：**固定 30 条**，升序（最早在前），补 0

成功响应结构：
```jsonc
{
  "code": 200,
  "msg": "获取成功",
  "data": [
    { "date": "2026-07-23", "studyTime": 60 },
    { "date": "2026-07-24", "studyTime": 30 },
    // ... 30 条
    { "date": "2026-08-21", "studyTime": 75 }
  ]
}
```

**月统计 30 条生成规则（§8）**：
1. 以**调用当天（本地时区 YYYY-MM-DD）**为 endDay。
2. 从 `endDay - 29 天` 开始，逐条递增到 `endDay`，生成 30 个日期；排序升序。
3. 对每一天，从「ClockRecord 的 studyTime」或「sessions 聚合」取分钟数；若无 → `studyTime=0`。
4. 不允许跳过日期；不允许 date 有断档；否则前端 `normalizeData` 会重新补 0（影响渲染精度，但不崩溃）。

---

## 五、.env 配置（§9 要求）

### 5.1 `VITE_API_BASE_URL`

**关键校验：前端 [api.js](../src/services/api.js#L46) 中**
```js
const baseURL = import.meta.env.VITE_API_BASE_URL || '/api'
```

前端实际请求 URL = `baseURL + /timer/config`。**如果你的 Apifox 项目"接口路径"自己带了 `/api`（即 `/api/timer/config`），再把 `VITE_API_BASE_URL` 也设成 `/api`，就会拼成 `/api/api/timer/config`（§10 的第 4 条检查）**。正确做法二选一：

| Apifox 接口的 Path | VITE_API_BASE_URL | 结果 | 推荐 |
|---|---|---|---|
| `/timer/config`（**不带 `/api` 前缀**，建议） | 例：`https://mock.apifox.com/m1-abc123` | `https://mock.apifox.com/m1-abc123/timer/config` ✅ | **方案 A（推荐）** |
| `/api/timer/config`（Apifox 里自己加了 `/api`） | `https://mock.apifox.com/m1-abc123` | `https://mock.apifox.com/m1-abc123/api/timer/config` ✅ | 方案 B |
| 任意 | `/api`（默认） | `/api/timer/config` → Vite 代理转发 ✅ | 方案 C（有代理）|

### 5.2 `VITE_API_TIMEOUT`

```bash
# 请求超时，单位 ms；默认 10000（10s）
VITE_API_TIMEOUT=10000
```

### 5.3 `.env.example` 参考

```dotenv
# ===========================================================================
# 番茄时钟 Apifox Mock 配置（复制为 .env 后生效）
# ===========================================================================

# 方案 A（推荐）：使用 Apifox「在线 Mock」或「本地 Mock」地址 + 接口路径不带 /api
#   - 在 Apifox → 项目设置 → Mock 服务，复制"在线 Mock 链接"或"本地 Mock 地址"
#   - 例：
VITE_API_BASE_URL=https://mock.apifox.com/m1-abcdef123456
# VITE_API_BASE_URL=http://127.0.0.1:4523/m1-abcdef123456

# 方案 B：如果你在 Apifox 把每个接口路径都写成了 /api/xxx（即 /api/timer/config），
#        则 VITE_API_BASE_URL 只写域名部分，不写 /api：
# VITE_API_BASE_URL=https://mock.apifox.com/m1-abcdef123456

# 方案 C：开发阶段用 Vite 代理 + 同源 /api，可在 vite.config.js 配置 proxy：
# VITE_API_BASE_URL=/api

# 请求超时(ms)，默认 10000
VITE_API_TIMEOUT=10000
```

---

## 六、浏览器 Network 面板验证（§10）

`npm run dev` 启动后打开 `http://localhost:5173/`，F12 → Network，按下列步骤逐条验证。

### 6.1 初始化（打开页面即验证）

刷新页面，**检查请求顺序与 URL**：

| # | 预期请求 | Method | Query | 成功检查 |
|---|----------|--------|-------|---------|
| ① | `{VITE_API_BASE_URL}/task/list`        | GET  | —  | code=200；`data` 是数组 |
| ② | `{VITE_API_BASE_URL}/clock/list`       | GET  | —  | code=200；`data` 是数组 |
| ③ | `{VITE_API_BASE_URL}/stat/week`        | GET  | —  | code=200；`data.length == 7` |
| ④ | `{VITE_API_BASE_URL}/timer/config`     | GET  | —  | code=200；`data.studyDuration` 是数字 |

**常见错误排查**：
- 如果 URL 出现 `/api/api/task/list` → 立即回 §5，方案 A/B/C 选错
- 如果 code 是 `"200"`（字符串）→ 响应拦截器判定失败 → 回退本地数据；必须改成数字 200
- 如果 stat/week 返回 5 条 → 前端 normalizeData 会补 0 兜底，显示可能和 Mock 对不上 → 建议 Mock 补全 7 条

### 6.2 新增任务

在输入框填"任务A"+"描述B"→点击添加。预期：

```
POST {VITE_API_BASE_URL}/task/add
Content-Type: application/json
Body: {"content":"任务A","description":"描述B"}
→ Response.code === 200
→ Response.data.id 存在
→ 刷新页面后 GET /task/list 仍包含此任务（见§11 持久化说明）
```

### 6.3 更新任务状态

勾选任务 checkbox → 预期：
```
PUT {VITE_API_BASE_URL}/task/update
Body: {"id":"xxx","status":"1"}
→ Response.data.status == "1"（注意字符串）
```

### 6.4 删除任务（DELETE Query 检查！）

点击某任务"删除"按钮 → 预期：
```
DELETE {VITE_API_BASE_URL}/task/delete?id=xxxxxxxxxxxx
（注意 Query tab 里有 id，**不是 Body**）
→ Response.code === 200
```

**如果看到 404 或 提示"缺少参数 id"**：Apifox 接口把 id 配成了 Body 位置，把它改到 Query 即可。

### 6.5 打卡

点击"打卡"按钮 → 预期：
```
POST /clock/add
Body: {"date":"2026-08-21","studyTime":75}
→ code=200
再次点击：前端按钮已禁用（todayClocked=true）→ 不会发送请求。若强制绕过，Mock 应返回 code!==200, msg="今日已打卡"。
```

### 6.6 切换近 30 天

点"近 30 天"按钮 → 预期：
```
GET {VITE_API_BASE_URL}/stat/month
→ Response.data.length === 30；日期连续，无跳天。
```

---

## 七、§10 的 5 项"特别检查"结论表

| # | 检查项 | 结论 | 校验位置 |
|---|--------|------|----------|
| 1 | DELETE /task/delete 的 id 在 Query？ | ✅ 是 | `api.js` 第 443 行 `http.delete('/task/delete', { params: { id } })`；**Apifox 必须配在 Query Tab** |
| 2 | code 是数字 200？ | ✅ 是 | `api.js` 响应拦截器 `body.code === 200`（严格等于）；**Apifox Mock 返回必须是数字**，不能是 `"200"` 字符串 |
| 3 | 列表 data 是数组？ | ✅ 是 | 所有 xxxList 接口：`getTaskList`/`getClockList`/`getStatWeek`/`getStatMonth` 下游都 `Array.isArray(res.data)` 校验；**Apifox 返回必须是数组，空用 `[]`** |
| 4 | VITE_API_BASE_URL 不形成 /api/api？ | ✅ 默认安全 | 默认 `baseURL=/api` + 接口 path 不重复 `/api`；若 Apifox path 自带 `/api`，`VITE_API_BASE_URL` 只写域名（§5） |
| 5 | 普通 Apifox Mock 是否真的能持久化 CRUD？ | ❌ **静态 Mock 不能持久化** → 见 §11 |

---

## 八、§10 特别检查 5：Apifox Mock 的持久化 CRUD 限制与解决

### 8.1 结论先给

**普通 Apifox「在线/本地 Mock」默认是"静态 Mock"—— 你在「示例响应」里写什么它就每次原样返回什么，不会保存你 POST/PUT/DELETE 的变更**。所以 CRUD 后再 GET，**不是**你"以为的那个动态列表"。

### 8.2 对本项目的影响 & 为什么仍可用

本项目的架构设计是 **"API 优先 + LocalStorage 镜像 + 离线兜底"**（见 [api.js 四核心概念注释](../src/services/api.js#L2-L36)）：

```
写操作 POST/PUT/DELETE
    → ① 远端 Mock（无论成功/失败）
    → ② storage.write(...) 本地镜像（mirror）—— 立即让 UI 看到变化
    → ③ 如果远端失败，storage.enqueue(pending) —— 离线重放
读操作 GET
    → ① 远端 Mock 成功 → 整份 data 覆盖到 storage（cacheKey）
    → ② 失败 → 直接读 storage（fallback）→ UI 正常显示
```

所以，**即使 Apifox Mock 不持久化，只要它：
- 对写操作返回成功 `{code:200}`
- 对读操作返回结构正确（空数组也行）

前端功能 100% 正常**。你添加任务后刷新仍看到它，是因为数据读的是 LocalStorage 镜像，不是 Mock。

### 8.3 若要真·动态持久化（可选）

Apifox 提供三种方案，按需启用：

1. **Apifox「Mock 规则」+ 自定义脚本（推荐）**
   - 每个写接口（POST/PUT/DELETE）在「后置操作 → 自定义脚本」把请求体写进 Apifox 的"环境变量"（JSON 格式）；
   - GET 接口在「前置操作」读环境变量 → 动态生成 Mock 响应。
   - 优点：在 Apifox 生态内完成，体验好；缺点：需要写少量 JS。

2. **Apifox Cloud / 数据库 Mock（企业版）**
   - 支持真正的数据源绑定，CRUD 自动持久化。

3. **前端降级方案（默认已支持，不需要额外操作）**
   - 保持 Apifox 静态 Mock 返回 `{code:200, data: [...示例]}`，前端依赖 LocalStorage 镜像；
   - 缺点：多人/多设备/多标签页之间不共享数据。

---

## 九、Apifox 新建接口的快速配置步骤（UI 参考）

1. 新建项目 "番茄时钟"
2. 项目设置 → 基础信息 → 复制"在线 Mock 链接"→ 填入 `VITE_API_BASE_URL`（方案 A）
3. 项目设置 → Mock 服务 → 「响应 code 字段」默认即可，不要改动
4. 接口管理 → 批量新建 11 个接口（含 4.7 clearAllTasks）
5. 对每个接口：
   - 选择"示例响应"→ 粘贴§四中对应 JSON 示例
   - 响应 Content-Type：application/json
   - 所有接口把"默认响应"设置为 code:200 的成功示例；额外可以加一个"失败示例" code:500
6. DELETE `/task/delete`：**专门去「Query 参数」Tab 添加 `id: string`，必填**，不要放在 Body
7. 保存 → 开启 Mock → 浏览器 Network 按§六验证
