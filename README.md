# AuraHome · 智能家居数字孪生系统

> 基于严格单向五层架构的全栈智能家居数字孪生系统：融合 **Three.js 拟光追 PBR + GTAO 3D 微缩建筑沙盘**、**Konva 2D 户型编辑器**与**日光液态玻璃（Liquid Glass）UI**，支持设备零代码能力扩展、动态舒适温控与环境策略仲裁，以及基于牛耕式覆盖与 A* 算法的扫地机器人路径规划。

![AuraHome 3D PBR + GTAO 与日光液态玻璃界面总览](docs/assets/preview-3d-overview.png)

---

## 核心特性

### 1. 3D 拟光追建筑沙盘 & 2D 户型双视图协同
- **Three.js 拟光追微缩屋（`3D 沙盘`）**：程序化 512×512 橡木木纹 / 亚麻织物绒光（`sheen`）/ 石灰内墙 / 拉丝黄铜 / 釉面陶瓷 PBR 材质，配合定制建筑日光 HDRI、4096² 穿窗软阴影与体积日光束、地面缎面反光，以及基于共享深度纹理的 `GTAOPass` 屏幕空间环境光遮蔽。
- **自适应建筑剖切与物理交互**：正面视角自动剖切南/东外墙避免遮挡家具，旋转至背面平滑恢复满高；支持鼠标拖拽旋转/缩放、`全景 / 客厅 / 主卧 / 书房 / 顶视` 平滑飞镜预设、点击选中、双击灯/空调快捷开关、3D 铰链门点击开合与褶皱窗帘随开合度实时伸缩。
- **精准 2D 户型编辑（`2D 平面` / `户型编辑`）**：Konva.js 5 图层渲染（复用 12 张预烘焙 PBR 贴图与精灵图），支持 20cm 网格吸附拖拽、90° 旋转、碰撞重叠红框校验、`Ctrl+Z` 撤销、门洞通断切换与 `3D 沙盘 / 2D 平面` 一键切换。
- **日光液态玻璃 UI（Liquid Glass）**：多层光学磨砂面板与菲涅尔高光描边、琥珀/深青双色琉璃设备徽章、凹陷玻璃分段胶囊与高光滑块，兼容 `1440×900` / `1280×800` 及窄屏自适应。

| 客厅近景 · 缎面橡木、穿窗光斑与 GTAO 接触阴影 | 零代码新增设备类型 · 液态玻璃配置弹窗 |
| :---: | :---: |
| ![客厅近景 PBR 与光影](docs/assets/preview-3d-living.png) | ![零代码新增设备类型液态玻璃弹窗](docs/assets/preview-liquid-glass-modal.png) |

### 2. 全栈智能家居核心业务能力
- **家居与配置驱动扩展（F1–F3）**：支持家庭户型 JSON 导出/导入、完整 110㎡ 演示数据与空白环境一键切换；管理员可通过「新增设备类型」弹窗动态注册新设备及其布尔/整数/数值/枚举能力，无需修改前后端代码即可自动生成对应控制控件与 3D/2D 呈现。
- **三处状态实时同步与历史曲线（F4）**：WebSocket 事件流实时驱动 3D/2D 沙盘、左侧设备目录与右侧属性面板三处状态同步，并记录设备数值变化历史趋势曲线。
- **动态舒适温控与环境策略仲裁（F5 & E1）**：结合季节、室内外温湿度与 1℃ 双向滞回带自动计算舒适目标温度并输出可读调节依据；支持单房间四类传感器（温度/湿度/光照/人体存在）实时模拟、断线降级、阈值热更新、四级优先级仲裁及手动接管冷却期让位。
- **扫地机器人路径规划（E2）**：与户型同源的厘米级栅格化建模，实时响应门洞开关与障碍物布局变化（含 `blockedEdges` 穿墙防护），支持全屋/指定房间牛耕式全覆盖清扫、A* 绕障回充、实时 3D/2D 清扫覆盖面与轨迹渲染及清扫期间自动锁定户型编辑。
- **三角色权限隔离**：支持演示角色一键切换（`家庭管理员` / `普通成员` / `访客`），访客仅可见公共区域（客厅）与照明控制。

---

## 系统架构

系统后端严格遵守单向五层架构与仓储解耦约束：

```mermaid
flowchart LR
    UI["展示层 Frontend<br/>React 19 · Three.js 3D · Konva 2D · Zustand"] --> API["表现层 presentation<br/>FastAPI REST + WebSocket"]
    API --> STR["策略层 strategy<br/>场景温控 · 环境仲裁 · 牛耕/A*规划 · 权限"]
    STR --> CTL["控制层 control<br/>指令分发 · 遥测聚合 · 状态广播"]
    CTL --> DEV["设备层 device<br/>空调/灯光/窗帘/机器人仿真器"]
    STR -. 仓储接口 .-> DATA["数据层 data<br/>SQLAlchemy ORM (SQLite / MySQL 8)"]
    CTL -. 仓储接口 .-> DATA
```

### 目录结构

```text
aurahome/
├── frontend/                   # React 19 + TypeScript + Vite 8 + Tailwind CSS 4
│   ├── public/assets/          # 12 张预烘焙 2.5D PBR 材质与家具精灵贴图
│   └── src/
│       ├── features/floorplan3d/ # Three.js PBR + GTAO 3D 微缩建筑沙盘
│       ├── features/floorplan/   # Konva 2D 平面图与户型编辑器、快捷 Dock
│       ├── features/devices/     # 左侧设备目录、右侧属性控制与零代码扩展弹窗
│       ├── features/scenes/      # 场景、环境传感器模拟与扫地机器人面板
│       └── stores/               # Zustand 统一状态管理与 WebSocket 同步
├── backend/                    # Python FastAPI 严格五层架构后端
│   ├── app/
│   │   ├── presentation/       # REST API 与 WebSocket 路由
│   │   ├── strategy/           # 动态舒适算温、环境仲裁、导航规划、权限策略
│   │   ├── control/            # 设备指令控制、事件流广播与遥测
│   │   ├── device/             # 设备仿真与机器人运动仿真
│   │   └── data/               # 数据模型、仓储实现与演示数据初始化
│   └── tests/test_demo_e2e.py  # 15 项端到端自动化验收测试
├── sql/schema.sql              # MySQL 8 兼容建表脚本
├── docs/                       # 工程文档（Markdown + Word 版 + 4 份 JSON 契约 + 架构评审 PPT）
├── docker-compose.yml          # Docker Compose 一键编排
├── start.ps1 / start.sh        # Windows / Linux & macOS 一键启动脚本
└── README.md
```

---

## 快速启动

### 环境要求
- **Python 3.11+**（后端 FastAPI + SQLAlchemy）
- **Node.js 20+**（前端 Vite 8 + React 19 + Three.js）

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
# 1. 启动后端（默认 http://127.0.0.1:8000，首次运行自动初始化演示数据）
cd backend
pip install -r requirements.txt
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000

# 2. 启动前端（默认 http://127.0.0.1:5173）
cd frontend
npm install
npm run dev
```

启动完成后，浏览器访问 `http://127.0.0.1:5173` 即可进入完整演示环境。右上角可一键切换 `家庭管理员 / 普通成员 / 访客` 角色，以及 `完整数据 / 空白环境 / 导出 JSON / 导入 JSON`。

---

## 构建与测试

```bash
# 前端类型检查与生产构建
cd frontend
npm run build

# 后端端到端自动化测试（15 项用例）
python -m pytest backend/tests/test_demo_e2e.py -v
```

---

## 项目成员与文档

- **小组成员**：`lx`（组长 / 架构与控制层）、`zlx`（前端与 3D/2D 可视化）、`tyh`（数据层与设备仿真）、`cjy`（策略层与路径规划算法）
- **工程交付文档**：见 [`docs/`](docs/) 目录（含可行性分析报告、需求规格说明书、概要设计说明书、4 份前后端共签 JSON 契约、`docs/word/` 正式 Word 版与检查一架构评审 PPT）。

## 开源组件致谢
本项目基于 [React](https://react.dev/)、[Three.js](https://threejs.org/)、[Konva.js](https://konvajs.org/)、[Tailwind CSS](https://tailwindcss.com/)、[Zustand](https://zustand-demo.pmnd.rs/)、[Recharts](https://recharts.org/)、[Lucide](https://lucide.dev/)、[Vite](https://vite.dev/)、[FastAPI](https://fastapi.tiangolo.com/)、[SQLAlchemy](https://www.sqlalchemy.org/) 等开源项目构建。
