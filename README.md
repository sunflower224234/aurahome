# AuraHome · 智能家居数字孪生系统

在 **2D 蓝图**里划分房间，在 **3D 沙盘**中摆放家具、控制设备，再用环境联动和扫地机器人验证布局。系统提供 68 ㎡ 演示户型，也支持从空白户型开始搭建。

[快速启动](#快速启动) · [演示账号](#默认演示账号) · [从空白户型开始](#从空白户型开始) · [构建与测试](#构建与测试)

![AuraHome 3D 智能家居数字孪生主界面（午后主题）](docs/assets/preview-3d-overview.png)

---

## 界面实拍预览

| 账号登录与四时段主题切换 | 登录实录 · 开门进入控制台，蓝图展开成沙盘 |
| :---: | :---: |
| ![海岸住宅登录页](docs/assets/preview-login.png) | ![从登录到 3D 户型展开的实际操作录屏](docs/assets/preview-entry.webp) |

| 2D 蓝图 · 编辑墙体与门位 | 3D 布置房间 · 晨光主题与家具托盘 |
| :---: | :---: |
| ![2D 户型编辑界面](docs/assets/preview-2d.png) | ![3D 布置房间与晨光主题](docs/assets/preview-furnish-morning.png) |

| 落日主题 · 傍晚光影 | 夜晚主题 · 室内照明 |
| :---: | :---: |
| ![落日主题 3D 沙盘与全页换肤](docs/assets/preview-3d-sunset.png) | ![夜晚主题 3D 沙盘与室内照明](docs/assets/preview-3d-night.png) |

| 统一系统审计日志抽屉（分类筛选、关键词检索与 JSON 导出） |
| :---: |
| ![统一系统审计日志抽屉](docs/assets/preview-logs.png) |

---

## 核心特性

### 1. 3D 互动沙盘 & 2D 户型双视图协同
- **Three.js 微缩建筑沙盘**。木纹、织物、墙面和金属使用 PBR 材质。沙盘采用 2048 × 2048 阴影贴图和 GTAO 环境光遮蔽，靠近镜头的外墙会自动降低，方便查看室内。
- **首次展开前预热**。系统先加载地板贴图和自定义模型，预编译着色器，并试绘透明地板、家具、阴影和后处理效果。资源等候上限为 4 秒，超时可用内置外观继续展开，迟到的资源等动画结束后再应用。这个上限不包含着色器编译时间。
- **三级 3D 模型解析兜底**：优先加载设备类型的自定义 GLTF/GLB（`model_url`，带引用计数缓存与自动归一化），缺失时自动按品类生成北欧风程序化模型，常用核心家具采用专属精模呈现。
- **直接可玩的 3D 交互体验**：
  - **布置与保存**。从底部托盘点击或拖入家具，可按 90° 旋转。普通家具还能修改尺寸。按 `Ctrl+Z` 撤销、`Ctrl+Y` 重做、`Ctrl+S` 保存。未保存的改动可在同一标签页刷新后按版本恢复。
  - **全屋物理互动**：3D 铰链房门单击开合（实时联动扫地机通行路径）、客厅电视点击开关、地面灰尘粒子随扫地机清扫实时消失、扫地机跟随视角、选中设备弹出悬空快捷操作条。
  - **切换视角**。在全景、各房间和顶视之间切换。沙盘左上角的 `2D` 和 `3D` 可以来回切换，旁边的“重播展开”可重看蓝图变为立体户型的过程。

### 2. 四时段全页面动态光影主题与动效界面
- **四时段全页面联动换肤**：支持 `晨光`、`午后`、`落日`、`夜晚` 实时切换；3D 房屋光影与整页 Canvas 动态水面波纹背景、漂浮几何碎晶、侧栏面板、浮标控件及原生弹窗同步切换完整配色方案。
- **从登录到入户**。认证成功后，镜头移向住宅一楼，门锁解开，玻璃门向内打开。控制台在门后加载，进门结束后才开始播放户型展开。点击“跳过”或按 `Esc` 可以略过进门动画。登录失败会保留表单，刷新恢复有效会话时不会重复开门。
- **操作反馈**
  - 切换时段与工作模式时有水波转场，启动场景时有碎晶效果，打开日志与保存布局时有斜切动效。
  - 选中设备行高亮弹出斜切卡片，开关采用机械斜体 `ON / OFF` 拨片，右侧面板切换同步触发底层水印视差与卡片错峰入场。
  - 可在顶部切换音效。开启系统的“减少动态效果”后，页面会跳过进门和户型折叠动画。

### 3. 账号认证、RBAC 权限隔离与全链路审计日志
- **真实登录与会话安全**：采用 `scrypt` 密码哈希、24 小时持久化会话 Token（`HttpOnly Cookie` / `Bearer`）、多次失败自动锁定与 `GET /api/auth/me` 会话恢复，支持 WebSocket 鉴权。
- **三角色权限**。新房间默认私密。管理员可按房间公开，访客仅可查看公开区域并控制照明，不能查看机器人轨迹和系统日志。家庭成员可查看非认证日志。
- **统一系统审计日志**：自动记录认证、设备控制、场景执行、环境调节、户型布置、扫地机与系统重置等全链路操作；支持分类筛选、级别过滤、关键词搜索与管理员 JSON 导出。

### 4. 智能家居核心业务能力（F1–F5 & E1–E2）
- **户型与物品管理（F1–F3）**。预置户型与自建户型并存。2D 蓝图负责分房、调墙和门位，3D 沙盘可布放家具。家具配置支持 JSON 导入预览、跳过重复项和同名更新。管理员可登记新设备类型和能力，保存后生成控制组件。
- **三处状态实时同步与趋势曲线（F4）**：WebSocket 事件流实时驱动 3D/2D 沙盘、左侧设备列表与右侧控制面板同步，并展示设备数值变化曲线。
- **场景与联动（F5、E1）**。回家模式按季节、室内外温度和室内湿度计算目标温度。管理员还可自定义多动作场景，按房间配置触发条件与延迟。手动控制成功后默认接管 30 分钟。
- **清扫与回充（E2）**。墙体、门洞和家具生成导航栅格，牛耕式覆盖与 A* 连接和回充。清扫、暂停、回充和充电期间锁图。低电回充后自动续扫，提前召回或停止会取消未完成的任务。中途停止后可在同版本下从原位置返回充电。

---

## 默认演示账号

在登录页点击“一键演示”旁的角色即可登录。手动输入时，在表单中按 `↑` / `↓` 切换项目，按 `Enter` 确认。要重新体验进门动画，请先在右上角账号菜单退出，再登录。

| 角色 | 用户名 | 密码 | 权限范围 |
| :--- | :--- | :--- | :--- |
| 户主管理员 | `admin` | `admin123` | 全功能：设备控制、场景/环境/扫地机、布置房间、新增设备类型、导入导出、系统日志查看与导出 |
| 家庭成员 | `member` | `member123` | 切换户型、控制设备、查看状态及非认证日志、执行场景、调度清扫 |
| 访客 | `guest` | `guest123` | 查看管理员公开的房间和环境读数，仅控制其中的照明 |

---

## 系统架构

前端界面和 FastAPI 路由共同构成展示层。策略层与控制层通过仓储接口访问数据层，模拟设备不反向调用展示层。

```mermaid
flowchart LR
    UI["展示层 Frontend<br/>React 19 · Three.js 3D · Konva 2D · 动态主题引擎 · Zustand"] --> API["展示层接入 presentation<br/>FastAPI REST + WebSocket + Auth"]
    API --> STR["策略层 strategy<br/>认证/RBAC · 审计日志 · 温控仲裁 · 牛耕/A*规划"]
    STR --> CTL["控制层 control<br/>指令分发 · 遥测聚合 · 状态广播"]
    CTL --> DEV["设备层 device<br/>空调/灯光/窗帘/机器人仿真器"]
    STR -. 仓储接口 .-> DATA["数据层 data<br/>SQLAlchemy ORM (SQLite / MySQL 8+)"]
    CTL -. 仓储接口 .-> DATA
```

### 目录结构

```text
aurahome/
├── frontend/                     # React 19 + TypeScript + Vite 8 + Tailwind CSS 4
│   ├── public/assets/            # 预烘焙 2.5D PBR 材质与家具精灵贴图
│   └── src/
│       ├── components/           # 动态水面背景画布与非阻塞转场动效层
│       ├── features/auth/        # 账号登录、入户镜头与门锁动画
│       ├── features/floorplan3d/ # Three.js 沙盘、资源预热、户型展开与家具交互
│       ├── features/floorplan/   # Konva 2D 编辑器、智能布置、家具托盘与场景快捷坞
│       ├── features/devices/     # 设备目录、属性控制与零代码设备类型弹窗
│       ├── features/scenes/      # 场景与联动编辑、环境模拟与扫地机器人控制面板
│       ├── features/logs/        # 统一系统日志抽屉与导出
│       ├── stores/               # Zustand 统一状态管理、认证与 WebSocket 同步
│       └── utils/                # 转场事件总线、Web Audio 音效合成与中文标签映射
├── backend/                      # Python FastAPI 严格五层架构后端
│   ├── app/
│   │   ├── presentation/         # REST API、会话鉴权与 WebSocket 路由
│   │   ├── strategy/             # 权限/认证、统一审计、温控仲裁、户型与路径规划
│   │   ├── control/              # 设备指令控制、事件流广播与遥测
│   │   ├── device/               # 设备仿真与扫地机器人运动仿真
│   │   └── data/                 # 数据模型、仓储实现与演示数据初始化
│   └── tests/test_demo_e2e.py    # 后端端到端测试与回归用例
├── sql/schema.sql                # MySQL 8 兼容建表脚本（含用户、会话与审计日志表）
├── docs/                         # 工程文档（可行性/需求/概要设计、JSON 契约、Word、演示截图与评审 PPT）
├── docker-compose.yml            # Docker Compose 一键编排
├── start.ps1 / start.sh          # Windows / Linux & macOS 一键启动脚本
└── README.md
```

---

## 快速启动

### 环境要求
- **Python 3.11+**（后端 FastAPI + SQLAlchemy）
- **Node.js 20.19+（20.x）或 22.12+**（前端 Vite 8 + React 19 + Three.js）

首次使用本机启动脚本前，先在仓库根目录安装依赖。建议使用独立 Python 虚拟环境。

```bash
python -m pip install -r backend/requirements.txt
npm ci --prefix frontend
```

### 数据库选择

本地直接启动即可。首次使用 MySQL 时，先准备一个空的项目专用库，为应用账号授予该库的建表和读写权限。复制 [backend/.env.example](backend/.env.example) 为 `backend/.env`，填入自己的连接地址，再重启后端。环境变量优先于同名文件配置。请勿提交密码。

| DB_MODE | 启动行为 |
|---|---|
| auto（默认） | 配置了 MYSQL_URL 时连接目标库并检查服务器版本。支持 MySQL 8.0 及以上版本。连接或认证失败、版本不符时提示并使用 SQLite。未配置时直接用 SQLite。 |
| mysql | 要求 MYSQL_URL 可用且为 MySQL 8.0 及以上版本，失败则停止启动。 |
| sqlite | 只用 SQLite，跳过 MySQL 检查。 |

登录后打开右上角账号菜单查看数据库，或请求 `GET /api/health?details=true`。启动时自动建表和初始化空库。连接地址格式错误或建表、初始化失败会报错。启动完成后不会切库。MySQL 与 SQLite 各自保存数据，不会自动复制或合并；需要固定使用同一份数据时请选择固定模式。

本地默认保留 `backend/demo.sqlite3`，Docker Compose 沿用 `backend/smarthome.db`。容器连接宿主机 MySQL 时请使用容器可达的主机名。未指定 DB_MODE 时，原有的 DATABASE_URL 仍固定直连原库；要启用自动选择，请使用 DB_MODE=auto 和 MYSQL_URL，并移除旧 DATABASE_URL。

### 方式一：Windows 一键启动
```powershell
.\start.ps1
```

### 方式二：Linux / macOS 一键启动
```bash
chmod +x start.sh && ./start.sh
```

### 方式三：手动分别启动
```bash
# 1. 启动后端（默认 http://127.0.0.1:8000，首次运行自动初始化演示数据与默认账号）
cd backend
pip install -r requirements.txt
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000

# 2. 在另一个终端从仓库根目录启动前端（默认 http://127.0.0.1:5173）
cd frontend
npm ci
npm run dev
```

### 方式四：Docker Compose

在仓库根目录执行 `docker compose up -d --wait`。首次启动需要下载依赖。前端通过 `AURAHOME_BACKEND=backend:8000` 代理 HTTP 和 WebSocket，本机运行默认连接 `127.0.0.1:8000`。停止服务使用 `docker compose down`。

启动完成后，浏览器访问 `http://127.0.0.1:5173`，使用演示账号（或登录页下方快捷按钮）即可进入系统。

### 从空白户型开始

1. 选择管理员，在左上角户型下拉框选择“新建空白户型”。输入名称和尺寸。新建不会清空旧户型。
2. 在 2D 蓝图添加竖隔墙或横隔墙，点击确定门位。用“房间设置”改名、调整墙门位置和访客权限。
3. 选房间、放家具，再打开“智能布置”。选择当前房间或全部房间，勾选需要的设备和全屋感知联动，先应用到草稿，再保存。
4. 进入“居家控制”查看设备、趋势和场景。打开“环境”选择房间，创建温度高于 27℃ 时将窗帘调至 45% 的联动。手动接管期间先检查剩余时间与跳过原因。
5. 在“清扫”中选择范围并预览路线，启动后锁图。若中途停止，保持户型版本不变即可召回。桌面演示不需要重置数据库。

---

## 数据与升级说明

- 迁移设备前须解除跨户型的规则引用。启动时会停用旧数据中跨户型或设备缺失的规则，保留原配置并写入告警日志。可修正目标后重新启用。
- 智能布置只更新有 `scene_preset` 标记的系统规则。升级时自动建表，原库中无标记的同名规则按自定义规则保留。默认保留已有规则，只有明确选择重新生成预设时才会重建系统预设的动作和条件。
- 后端可选环境变量 `DEMO_SAMPLE_RETENTION_DAYS` 指定传感器原始记录的保留天数。默认 0 关闭清理。设为正整数后会分批删除到期记录，始终保留每个传感器的最后一次读数。启用前请备份需要归档的数据。

## 构建与测试

```bash
# 前端回归测试、类型检查、生产构建与 Lint
cd frontend
npm test
npm run build
npm run lint

# 回到仓库根目录运行后端测试
cd ..
python -m pytest backend/tests -v
docker compose config -q
```

### 登录与沙盘验收

1. 在支持 WebGL 2 的浏览器里登录演示账号。检查进门期间能看到控制台，户型从蓝图开始展开。首次进入时的等待时间取决于资源和显卡。
2. 展开结束后依次点击 `2D`、`3D` 和“重播展开”，检查墙体、地板和家具是否完整。没有 WebGL 2 时可切换到 2D 平面。
3. 刷新页面确认有效会话直接恢复。退出后再次登录，点击“跳过”，确认可以操作控制台。

`frontend/tests/sceneAssets.test.mjs` 覆盖资源等待、加载失败和超时后的延迟应用。浏览器动画和显卡表现需按上面的步骤单独检查。

### MySQL 8 集成测试

默认测试使用临时 SQLite 文件。若要验证 MySQL，请在独立测试实例上使用具备建库、删库权限的测试账号，并设置环境变量 `HOMEWRIGHT_TEST_MYSQL_URL`，格式为 `mysql+pymysql://user:password@127.0.0.1:3306/`。密码中的特殊字符需要做 URL 编码。请将数据库名留空。

在仓库根目录运行 `python -m pytest backend/tests -q`。每个通用用例创建独立的 `homewright_test_<随机标识>` 库，执行 `sql/schema.sql`，结束后删除该库。SQLite 旧表升级用例始终使用临时 SQLite 文件。测试不使用应用的 `DATABASE_URL` 作为测试库地址。

本机运行应用时，另行创建空库并将后端的 `DATABASE_URL` 设为带库名的连接地址，例如 `mysql+pymysql://user:password@127.0.0.1:3306/aurahome?charset=utf8mb4`。后端启动时会自动建表并初始化演示数据。

---

## 项目成员与文档

- **小组成员**：`lx`（组长 / 架构与控制层）、`zlx`（前端与 3D/2D 可视化）、`tyh`（数据层与设备仿真）、`cjy`（策略层与路径规划算法）
- **工程交付文档**：见 [`docs/`](docs/) 目录（含可行性分析报告、需求规格说明书、概要设计说明书、4 份前后端共签 JSON 契约、`docs/word/` 正式 Word 版与检查一架构评审 PPT）。

## 开源组件致谢
本项目基于 [React](https://react.dev/)、[Three.js](https://threejs.org/)、[Konva.js](https://konvajs.org/)、[Tailwind CSS](https://tailwindcss.com/)、[Zustand](https://zustand-demo.pmnd.rs/)、[Recharts](https://recharts.org/)、[Lucide](https://lucide.dev/)、[Vite](https://vite.dev/)、[FastAPI](https://fastapi.tiangolo.com/)、[SQLAlchemy](https://www.sqlalchemy.org/) 等开源项目构建。
