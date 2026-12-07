# 公考备考工作台（云南省考 / 云南事业单位联考版）

一个**零外部依赖、支持本地运行 + GitHub Pages 离线 PWA + 私有 Gist 自动云同步**的公务员考试与事业单位联考学习工作台。

## 核心特点

- **双模运行，电脑不用一直开着**：
  - **在线/离线 PWA 模式（推荐）**：打包到 `docs/` 托管在 GitHub Pages，公司电脑摸鱼、iPad 居家或外出均可秒开并离线刷题，通过 **GitHub Private Gist** 自动跨设备同步刷题记录、错题本、打卡与申论草稿。
  - **本地 Node 服务模式**：在 Mac 上运行 `npm start`（监听 `0.0.0.0:3456`），本机及同一 Wi-Fi 下的 iPad 均可直接访问并读写本地 JSON / Markdown 文件。
- **针对云南省考 + 云南事业单位联考定制**：
  - 内置云南省情金句素材（“三个定位”、“3815”战略、“旅居云南”等）与备考找资料指南（[05-云南省考与事业编备考指南与找资料清单.md](./notes/05-云南省考与事业编备考指南与找资料清单.md)）。
  - 适配 iPad 分屏（左侧工作台刷题，右侧 GoodNotes 手写打草稿/圈画真题 PDF）。

## 目录结构

```text
gongkao-study/
├── package.json
├── server.js              # 原生 Node.js HTTP 与持久化服务
├── scripts/
│   └── build-pages.js     # 生成 GitHub Pages 静态站点到 docs/
├── materials/             # 存放从夸克/百度云下载的真题 PDF、讲义或截图
├── data/                  # 题库、百化分与公式、申论素材、进度与错题 JSON
├── notes/                 # 本地 Markdown 备考笔记与微课
├── public/                # 前端应用（含 PWA manifest、sw.js 与 sync.js）
├── docs/                  # npm run build:pages 生成的 GitHub Pages 发布目录
└── test/
    └── server.test.js     # 数据完整性、API、云同步与静态构建测试
```

## 常用命令

```bash
cd /Users/oylzdmhka/.gemini/antigravity/scratch/gongkao-study

# 1. 启动本地服务（支持本机 + 同 Wi-Fi 的 iPad）
npm start

# 2. 运行全部自动化测试
npm test

# 3. 生成/更新 GitHub Pages 静态站点到 docs/
npm run build:pages
```

## 部署到 GitHub Pages 与开启云同步

1. 在 GitHub 新建仓库并将本项目推送上去（确保已运行 `npm run build:pages` 生成 `docs/`）。
2. 打开仓库 `Settings → Pages`，Source 选择 `Deploy from a branch`，Branch 选 `main`，Folder 选 `/docs`，保存后即可访问。
3. 在 GitHub `Settings → Developer settings → Personal access tokens (classic)` 生成一个仅勾选 **`gist`** 权限的 Token，在工作台右上角点击「云同步」粘贴连接，即可在公司电脑与 iPad 间自动同步全部学习数据。
