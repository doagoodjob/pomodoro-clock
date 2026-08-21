# 番茄时钟（Focusly）

轻量化专注学习工具 —— 集番茄计时、任务管理、每日打卡、数据可视化于一体的单页 Web 应用。

面向研究生、大学生自习人群，解决学习专注力不足、任务杂乱、无学习数据记录、无法复盘学习时长的问题。

## 技术栈

| 类别 | 技术 | 版本 |
|------|------|------|
| 框架 | Vue 3（Composition API） | ^3.5 |
| 构建工具 | Vite | ^5.4 |
| HTTP 请求 | Axios | ^1.7 |
| 数据可视化 | ECharts（按需引入） | ^5.5 |
| 本地存储 | LocalStorage | - |
| Mock 服务 | Apifox | - |

**约束**：不引入状态管理库（Pinia/Vuex），不引入 UI 组件库，不使用 TypeScript。

## 安装和运行

### 环境要求

- Node.js >= 18.0.0
- npm 或其他包管理器

### 步骤

```bash
# 1. 安装依赖
npm install

# 2. 复制环境变量配置
cp .env.example .env.development

# 3. 启动开发服务器
npm run dev

# 4. 生产构建
npm run build

# 5. 预览生产构建
npm run preview
```

开发服务器默认运行在 `http://localhost:5173`。

## 目录结构

```
番茄钟/
├── src/
│   ├── main.js                    # 应用入口
│   ├── App.vue                    # 根组件（布局 + 状态协调）
│   ├── components/
│   │   └── StatsChart.vue         # ECharts 统计图表组件
│   ├── composables/
│   │   ├── useTimer.js            # 计时器逻辑（绝对截止时间防漂移）
│   │   ├── useTask.js             # 任务 CRUD + 当前专注任务
│   │   ├── useClock.js            # 每日打卡 + 连续天数计算
│   │   └── useStats.js            # 统计数据聚合（优先 sessions 聚合）
│   ├── services/
│   │   ├── api.js                 # Axios 封装（远端优先 + 本地兜底）
│   │   └── storage.js             # LocalStorage 读写（JSON 损坏防御）
│   ├── utils/
│   │   ├── date.js                # 日期工具（本地时区，避免 UTC 错位）
│   │   └── validator.js           # 输入校验（时长/任务名/描述）
│   └── styles/
│       └── main.css               # 全局样式与 CSS 变量
├── public/
│   └── favicon.svg
├── docs/
│   └── apifox-api-setup.md        # Apifox 接口配置说明
├── .env.example                   # 环境变量模板
├── vite.config.js                 # Vite 配置（含分包策略）
└── package.json
```

## Apifox 环境变量

在项目根目录创建 `.env.development`（开发）或 `.env.production`（生产）：

```env
# 接口基础地址
# - Apifox 本地 Mock 服务通常设为 /api（配合 Vite proxy 或 Apifox 内置代理）
# - 注意：路径不要带 /api 前缀后又配 baseURL=/api，否则会变成 /api/api
VITE_API_BASE_URL=/api

# 请求超时（毫秒），超时后自动降级为 LocalStorage
VITE_API_TIMEOUT=10000
```

### Apifox Mock 配置要点

1. 所有接口统一返回 `{ "code": 200, "msg": "...", "data": ... }` 格式
2. `code` 必须是数字 `200`（拦截器用 `=== 200` 严格比较）
3. 列表接口的 `data` 必须是数组（空列表返回 `[]`）
4. `DELETE /task/delete` 的 `id` 在 **Query 参数**中，不是 Body
5. 静态 Mock **不持久化**写操作 —— 每次 GET 返回固定示例数据
6. 详细配置参见 [docs/apifox-api-setup.md](docs/apifox-api-setup.md)

### 静态 Mock 的数据兜底机制

由于 Apifox 静态 Mock 读操作不反映写操作，本项目采用四层防御：

| 机制 | 触发时机 | 作用 |
|------|----------|------|
| **cacheKey** | 远端 GET 成功 | 整份快照写入 LocalStorage |
| **mirror** | 远端写操作成功 | 增量同步变更到 LocalStorage |
| **fallback** | 远端请求失败 | 从 LocalStorage 读取快照兜底 |
| **queue** | 远端写操作失败 | 操作入 pending 队列，网络恢复后自动重放 |

此外，当 pending 队列非空时，getWithCache 不会用远端数据覆盖本地（防止静态 Mock 的固定示例冲掉离线写入的较新数据）。

## LocalStorage 数据项

所有键统一使用 `focusly:` 前缀：

| 键 | 类型 | 说明 |
|----|------|------|
| `focusly:config` | `{studyDuration, restDuration}` | 计时器配置（分钟） |
| `focusly:tasks` | `Task[]` | 学习任务列表 |
| `focusly:clocks` | `ClockRecord[]` | 每日打卡记录 |
| `focusly:sessions` | `Session[]` | 单次专注会话记录（统计原始数据） |
| `focusly:pending` | `PendingOp[]` | 离线待同步操作队列（FIFO，上限 100 条） |
| `focusly:chartType` | `'bar'\|'line'\|'area'\|'pie'` | 图表类型偏好 |

### 数据模型

```ts
// 任务
{ id: string, content: string, description: string, status: '0'|'1', createTime: string }

// 打卡记录
{ date: 'YYYY-MM-DD', studyTime: number, createTime: string }

// 专注会话
{ id: string, date: 'YYYY-MM-DD', minutes: number, taskId: string|null, createTime: string }

// 离线待同步操作
{ localId: string, type: string, payload: object, createTime: string }
```

## 构建命令

```bash
npm run build     # 生产构建，输出到 dist/
npm run preview   # 预览生产构建
npm run dev       # 开发服务器
```

### 分包策略

`vite.config.js` 中配置了 `manualChunks`，将第三方库拆分为独立 chunk：

| chunk | 内容 | 大小（gzip） |
|-------|------|-------------|
| `echarts-*.js` | ECharts 图表库 | ~175 KB |
| `vue-*.js` | Vue 运行时 | ~28 KB |
| `index-*.js` | 业务代码 | ~31 KB |

首屏关键路径（HTML + CSS + Vue + 业务 JS）约 63 KB（gzip），ECharts 通过 `<link rel="modulepreload">` 并行预加载，不阻塞首屏渲染。

## 已知限制

1. **Apifox 静态 Mock 不持久化**：写操作（POST/PUT/DELETE）不会反映到后续 GET 响应中。刷新页面后远端数据会"回退"为 Mock 示例。项目通过 pending 队列保护和 LocalStorage 兜底缓解此问题，但若 pending 为空且 Mock 返回固定示例，本地缓存会被覆盖。

2. **不支持多设备同步**：数据存储在浏览器 LocalStorage 中，不同设备/浏览器之间数据不互通。

3. **无用户认证**：单用户模式，无登录/注册功能。

4. **ECharts 包体积**：按需引入 7 个模块后仍为 ~519 KB（gzip 175 KB）。进一步压缩需要切换精简版或改用 SVG 渲染器，但会影响功能或移动端性能。

5. **跨零点使用**：页面保持打开跨过午夜时，`today` 变量不会自动更新（闭包固定）。需刷新页面或重新打开才能获取新日期。连续打卡天数和今日专注时长在跨零点后可能显示不准确。

6. **离线重放同名任务**：离线新增多个同名同描述任务时，重放使用 `__localId` 精确匹配本地临时任务，但若 LocalStorage 被外部篡改导致 `__localId` 丢失，会退回 content+description 模糊匹配，可能误覆盖同名任务。
