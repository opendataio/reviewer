# Reviewer

[English](README.md) · **简体中文**

管理 GitHub PR 审查、CI 跟进和自己提交的 PR。把 **worker（执行器）** 部署在具备工具和账号的机器上，通过电脑或手机上的 **administrator（管理员端）** 管理它。

![Reviewer 桌面工作台：展示分配给自己的 PR](docs/images/workspace-desktop.png)

*以下截图均由真实界面和隔离的演示数据生成，不包含生产账号或数据库信息。两份 README 共用英文架构图和英文界面截图。*

[架构与角色](#架构与角色) · [开始使用](#开始使用) · [日常操作](#日常操作) · [故障恢复](#断网与故障恢复) · [详细功能指南（英文）](docs/user-guide.md)

## 能做什么

- 从 GitHub 和可选的 Slack 桥接收集审查请求，按仓库规则、优先级、配额和暂停设置调度。
- 按配置生成草稿或自动发布审查，避免在同一个对话里连续回复自己。
- required CI 未通过时静默等待，通过后恢复符合条件的审查；有瞬时故障证据时才重跑失败检查。
- 分开展示审查结论、当前 commit 的 required CI 和 auto-merge，避免把“已批准”误认为“可以合并”。
- 跟进自己提交的 PR；启用作者自动维护后，在执行器的临时 checkout 中准备和验证改动。
- 在浏览器里管理共享设置、审查画像、请求队列和部署实例。

## 架构与角色

![英文架构图：浏览器、管理员端、MongoDB、执行器与外部服务的关系](docs/images/architecture.svg)

### Worker 与 administrator 的职责

界面中的 **Worker** 对应环境变量 `REVIEWER_MODE=reviewer`，管理员端对应 `REVIEWER_MODE=admin`。

| 职责或依赖 | Worker（执行器） | Administrator（管理员端） |
| --- | --- | --- |
| 发现 PR、读取 GitHub、发布审查 | 使用执行器自己的 GitHub 账号执行 | 不执行 |
| 调用模型、Git checkout、本地验证、作者维护 | 按配置执行 | 不执行 |
| `gh` 和 GitHub 凭据 | 执行 GitHub 操作时需要 | **不需要** |
| Codex CLI 和登录 | 选择 Codex provider 时需要 | **不需要** |
| Claude Code / 豆包 CLI / WorkBuddy Code | 可选的 AI 工具 | **不需要** |
| MongoDB | 共享部署需要；独立使用也可选 SQLite | 必须使用 |
| 读取共享结果、提交受支持的管理请求 | 支持 | 支持，通过 MongoDB |
| 浏览器登录、HTTPS 网关 | 默认提供本机 loopback 工作台 | 托管入口提供登录，可置于 HTTPS 后面 |
| 本地文件 | 配置、凭据、日志、验证工作目录 | 自身配置与运行文件；托管模式还保存登录密钥和加密连接配置 |

**管理员端不执行 GitHub 或模型任务。** 它把受支持的执行请求写入 MongoDB，由 worker 领取并把结果写回数据库。两端不需要直接 HTTP 通信、SSH 连接或共享文件系统，只需访问同一个数据库；外部 GitHub、模型等服务由 worker 访问。

“管理员只读写数据库”是对其**执行能力边界**的概括，不代表它完全不操作本地文件。托管管理员还要提供静态页面、验证登录，并保存自身的密钥和配置。管理员端可以在 worker 离线时清理实例记录，每次最多清理 200 条。删除每条记录前，管理员端会在 MongoDB 中复查该实例的心跳。清理仅移除记录，服务继续运行。配置导出、导入预览在管理员端处理；浏览器偏好、登录、数据库连接配置也不是发给 worker 的命令。不受支持的执行请求会被拒绝，不会退回管理员本地执行。

PR 审查支持 **Codex、Claude Code、豆包火山方舟和 WorkBuddy Code**。AI 任务支持 **Codex、Claude Code、豆包 CLI、WorkBuddy Code 和可配置的其它 CLI 工具**。管理员端不依赖其中任何一种。

### 一条指令如何执行

![英文指令流程图：管理员写入队列、worker 领取、执行结果经数据库返回](docs/images/command-flow.svg)

| MongoDB 集合 | 保存的内容 |
| --- | --- |
| `reviewer.records` | PR、草稿、设置、画像、历史、发布回执和重试记录 |
| `reviewer.admin_commands` | 允许的管理请求及 pending/running/done/failed 状态 |
| `reviewer.runtime` | worker 心跳和共享运行状态快照 |
| `reviewer.instances` | 各部署实例的角色、版本与心跳 |

每个数据库只运行 **一个 worker**，可以连接多个管理员端。worker 离线时，只要 MongoDB 可达，管理员仍可读取已有记录、提交受支持的请求。待处理请求会等待 worker 恢复；已中断或结果不确定的操作不会盲目重放。

## 开始使用

### 1. 先运行独立 worker

安装 **Node.js 24+**、Git 和 GitHub CLI，登录 Reviewer 要使用的 GitHub 账号。如果选择 Codex provider，还需安装 Codex CLI 并登录。其它审查工具可在连接与设置中选择。

```sh
git clone https://github.com/opendataio/reviewer.git
cd reviewer
npm ci
gh auth login
# 已安装 Codex CLI 时：
codex login
npm run setup
npm start
```

打开 **http://127.0.0.1:4317/**。先在 **项目** 中添加仓库，再到 **连接与设置** 选择模型和发布模式。

新安装默认使用 **SQLite、草稿模式**，后台扫描和作者自动维护关闭。需要哪些自动化功能，再明确开启。自动发布还要求启用扫描且自动审查处于运行状态；只把发布模式改成自动，并不会自动启动队列。

使用 `npm run setup -- /absolute/path/to/worker-state` 和 `npm start -- /absolute/path/to/worker-state` 可以指定独立状态目录。SQLite 模式也可以不安装 npm 依赖运行；MongoDB 模式需要先安装驱动。

### 2. 把 worker 连接到 MongoDB

需要远程管理时，先把 worker 的存储切换到 MongoDB。在它的状态目录创建 `connections.env`，权限设为 `600`：

```dotenv
REVIEWER_MODE=reviewer
REVIEWER_STORAGE=mongodb
REVIEWER_MONGODB_URI="mongodb+srv://<user>:<percent-encoded-password>@<cluster-host>/?retryWrites=true&w=majority"
```

必要时先执行 `npm ci`，再通过 `npm start` 重启。检查 `/health` 返回 `"storage":"mongodb"` 和 `"mode":"reviewer"`。使用数据库服务提供的连接串，允许 worker 和管理员部署机器访问数据库。Atlas 的 `reviewer` 数据库 `readWrite` 权限即可；保留 TLS 证书验证。

切换存储会打开另一套记录，**不会自动把 SQLite 数据迁移到 MongoDB**。GitHub 和模型凭据继续保留在 worker 机器上。

### 3. 部署支持网页登录的管理员端

托管入口是 **`cloud-admin.mjs`**，使用 `npm run start:cloud` 或仓库提供的 Docker 镜像运行。它需要 Node、MongoDB 访问和管理员登录密钥，**不需要 `gh`、Codex、Claude Code，也不需要 GitHub 或模型凭据**。部署时可以用 Git 获取源码，但 Git 不是管理员运行时的执行依赖。

准备支持 Docker Compose 的服务器、指向服务器的域名，以及开放的 80/443 入站端口：

```sh
# 在本仓库目录中执行：
docker run --rm -it -v "$PWD:/app" -w /app node:24-bookworm-slim node cloud-init.mjs
mkdir -p data
```

初始化命令会提示输入密码，在 `cloud-secrets/` 中创建密码哈希和独立加密密钥。创建 `cloud.env`：

```dotenv
REVIEWER_DOMAIN=reviewer.example.com
REVIEWER_ADMIN_USERNAME=admin
```

在 Linux Docker 主机上设置挂载目录权限，然后启动 HTTPS 代理和管理员服务：

```sh
sudo chown -R 1000:1000 cloud-secrets data
sudo chmod 700 cloud-secrets data
sudo chmod 600 cloud-secrets/encryption-key cloud-secrets/password-hash
docker compose --env-file cloud.env -f compose.cloud.yml up -d --build
```

打开 `https://reviewer.example.com/admin/` → 登录 → 输入与 worker **相同的 MongoDB 连接** → **测试并保存连接** → **打开工作台**。Caddy 负责 HTTPS。手机不在 worker 所在局域网时，也可以访问这个 HTTPS 地址；worker 无需开放公网入站端口。这些配置不会自动提供免费的服务器、域名或数据库。

![管理员网页登录界面，英文 UI](docs/images/admin-login.png)

![管理员 MongoDB 连接配置界面，英文 UI](docs/images/admin-database.png)

MongoDB 凭据使用 AES-256-GCM 加密保存，加密密钥与密文配置分开存放。升级时保留它们，不要提交状态或密钥文件。网关使用部署时配置的单一管理员账号，不是多用户账号系统。

反向代理、原生 Node 预览、TLS 要求、环境变量、备份与密码恢复见 [云端管理员部署指南（英文）](docs/cloud-admin.md)。

### 4. 可选：不带网页登录的本机管理员端

在另一台可信电脑上，使用独立 checkout 和状态目录：

```sh
npm ci
npm run setup -- "$PWD/../admin-state"
```

创建 `../admin-state/connections.env`，使用同一个数据库连接：

```dotenv
REVIEWER_MODE=admin
REVIEWER_STORAGE=mongodb
REVIEWER_MONGODB_URI="mongodb+srv://<user>:<percent-encoded-password>@<cluster-host>/?retryWrites=true&w=majority"
REVIEWER_PORT=4318
```

将文件权限设为 `600`，执行 `npm start -- "$PWD/../admin-state"`，打开 `http://127.0.0.1:4318/`。这个 loopback 工作台**不提供托管网关的网页登录能力**。需要远程网页登录时，使用上一节的托管入口。

## 日常操作

| 页面或控制项 | 用途 |
| --- | --- |
| **项目** | 配置仓库范围、审查与作者维护选项、活动时间窗口 |
| **PR 队列 / 分配给我** | 跟踪请求、查看证据、发起优先审查 |
| **连接与设置** | 选择 provider、模型、配额、并发数、发布模式和暂停选项 |
| **批准总结 / 已自动审查** | 结合 required CI 和 auto-merge 查看审查结果 |
| **失败的 CI** | 聚合失败并查看重跑和诊断证据 |
| **我的 PR** | 跟进自己提交的 PR，按需开启作者自动维护 |
| **审查画像** | 管理后续审查使用的规则与反馈 |
| **部署实例** | 查看 worker 在线状态、角色、版本及在线/离线实例 |

建议先使用草稿模式，按 URL 或 `owner/repo#123` 添加 PR，再点击 **立即审查**。查看生成的草稿后，再决定是否启用自动发布。在管理员端点击该操作只会提交请求，不会在管理员机器上调用模型。worker 的 CLI 连接和相关凭据仍需在 worker 主机上配置。

Reviewer 会避免同一个 PR 对话或行内线程中连续两个自己的回复。机器人消息、新 commit 和 CI 变化不会让它再次抢话。required CI 失败时静默等待，通过后恢复符合条件的审查；有证据的瞬时故障重跑按 head/check 限制次数，并保留结果不确定的重试记录。

![部署实例页面：在线和离线分栏，明确区分管理员与 worker 角色](docs/images/deployments-desktop.png)

实例每 5 秒上报心跳，超过 20 秒没有心跳后显示离线。读取实例列表时，会清理离线超过 48 小时的记录。勾选清理每次最多可提交 200 条离线实例记录。删除每条实例记录前，管理员端都会在 MongoDB 中重新检查该实例的心跳。清理只删除记录，不停止服务，worker 离线时也可以操作。

### 手机访问

打开管理员端的 HTTPS 地址并登录。窄屏下，PR 和实例行会转换为卡片。Android Chrome 可以把管理员页面安装到主屏幕。手机和 worker 不需要处于同一个局域网，但管理员到 MongoDB、worker 到所需外部服务的网络都必须可用。

<img src="docs/images/workspace-mobile.png" alt="手机宽度下的英文管理员工作台" width="320">

### 先复查，再请求人工介入

作者自动维护模式下，可恢复的操作失败、以及“现有上下文不足以生成修复”的结果会退避复查，不直接认定只能人工处理。执行器可以在自己的隔离环境里补齐缺失的 pre-commit 和 pytest 工具，刷新过期分支，并补查有限范围的仓库代码与关联 PR 后继续尝试。页面展示等待自动复查的原因和下次时间。审查发布遇到瞬时故障也会继续重试，仍核对发布回执和对话轮次。

恢复过程保存有界的完整本地校验日志，并记录来源、候选和基线 commit。失败摘要提取失败 hook 或超时原因，不再截取一串通过项。执行器检查验证 Python 的兼容性，可以通过私有 shim 复用已安装的解释器，不修改系统 Python。DCO 检查排除 merge commit。Reviewer 可以在临时候选 checkout 中为 GitHub 归属当前登录账号的普通提交补签，之后仍执行正常验证并按原 head 校验推送租约。对于启用了 Rust hook 的仓库，无关改动只跳过 `rust-fmt` 和 `rust-clippy`。涉及 Rust 时使用兼容工具链，必要时由 rustup 安装到执行器状态目录。

恢复策略只有在候选通过验证且发布得到确认后，才会写入 `reviewer.records` 的 `recoveryLesson` 记录，供后续尝试参考已验证的动作。失败尝试和计划不算成功经验；经验记录不能执行任意命令，也不会自行重写 Reviewer 源码。

这不会取消你的暂停、改变发布模式、绕过验证、突破推送上限、重放结果不确定的写入或自行获取缺失凭据。已确认的授权失败和受保护改动仍需要你决策。

缺少 pytest 时会先自动安装，再执行验证；已准备好的候选提交也会自动重新验证。测试环境独立创建，继承所选 Python 的已有依赖，不向原环境安装包。安装失败会退避重试，安装成功不代表测试通过。

LMCache 在 macOS 上的临时测试 checkout 会将未改动的基线 build/common/test 依赖装入私有测试 Python，并以单个构建任务编译本 checkout 的 CPU 原生扩展；还会核对原生模块实际导入路径。部署配置中的 `SSL_CERT_FILE` 会传给 pip 作为可信 CA。缺少原生模块导致的跳过保持未验证，不算测试通过。

## 断网与故障恢复

![英文恢复原理图：发现故障、隔离旧任务、退避重试、重新读库并恢复](docs/images/recovery.svg)

- 通过 **`npm start`** 启动的 MongoDB 服务有常驻监管进程。状态写入失败或无法确认时，隔离的服务子进程及工具子进程会退出；监管进程以 2～60 秒退避重连。MongoDB 恢复后，新子进程重新读取持久状态，再继续符合条件的工作。
- **托管管理员网关**有独立的重连控制器。网关 `/health` 正常只表示网关仍在运行；数据库是否就绪需要登录后查看。
- 待处理命令可以跨越断网继续等待。已中断的命令或结果不确定的 GitHub 写入需要核对结果，不能无条件重试。恢复过程保留发布回执和不确定的 CI 重试意图。
- 自动恢复和管理员角色都不能替代 worker 所需的有效 GitHub/模型凭据，以及持续可用的执行机器。

## 配置、更新与验证

配置导出使用 v2，包含自动化开关、发布方式、模型、界面偏好、项目策略、身份映射、关注的 CI、Jira 目标、审查日和保留策略；仍兼容 v1 导入。预览中勾选后应用，所选自动化开关将生效。主机运行配置、凭据与 CLI 适配环境不导出。

`config.json` 提供运行配置和初始默认值。界面设置保存在所选数据库里，并覆盖文件中的默认值。`connections.env` 保存本机相关凭据，权限应设为 `600`。更改文件中的运行或连接配置后需要重启。同机部署不同角色时，分别使用独立状态目录和端口。 MongoDB 模式会一次性迁移旧的相对默认值配置，随后保存完整的共享配置快照；修改本机默认值再重启不会覆盖数据库中的发布和自动化选项，仓库策略也只初始化一次。端口、角色、主机路径和凭据仍由本机管理。

更新时保留状态与密钥，安装选定版本，运行 `npm ci`，再重启原角色的启动入口。worker/本机管理员使用 `npm start`，托管网关使用 `npm run start:cloud`。不要为了测试新版，再启动一个连接生产 MongoDB 的 worker。在干净源码 checkout 中运行 `node version.mjs` 可以生成可校验的版本戳；复制部署文件后，也可以在重启前运行 `node version.mjs /path/to/deployment`。

```sh
npm test
# 可选集成验证，只使用可丢弃的测试数据库：
REVIEWER_TEST_MONGOD=/path/to/mongod npm run test:mongodb
REVIEWER_TEST_CHROME=/path/to/chrome npm run test:browser
REVIEWER_TEST_CHROME=/path/to/chrome npm run test:cloud:browser
```

更多资料：[详细功能指南（英文）](docs/user-guide.md) · [云端部署（英文）](docs/cloud-admin.md) · [架构审计（英文）](docs/reviewer-audit.md) · [图片来源与复现方法（英文）](docs/images/README.md)

### PR 详情与指定 CI 跟进

各 PR 列表均可打开详情，查看分页活动历史和当前提交的失败 CI。Required CI 默认持续跟进；额外勾选失败检查并保存后，会在这个 PR 后续提交中继续跟进相同检查，也可勾选检查发起一次 AI 修复。执行前会重新核对提交与 CI 运行，重跑和修复沿用已有证据、权限和验证要求。不会修改其他作者的分支；已在目标分支独立复现的公共故障，可在配置的可写 fork 中创建独立修复 PR。

“我的 PR”提供 **Review now**，结果仅保存在 Reviewer，不自我批准、不向 GitHub 发布审查评论。管理员端从 MongoDB 读取历史，并通过 MongoDB 把操作交给执行器，无需安装 GitHub 或模型 CLI。旧版本已删除的活动无法恢复，新活动会独立于全局最近事件保存。

### 应用连接

在 **连接与设置 → 应用连接** 查看执行器的工具。在 Worker 安装按钮使用执行器上的 npm，将 Codex、Claude Code、豆包 CLI 或 WorkBuddy Code 的官方软件包安装到执行器自己的状态目录。Worker 已有 Homebrew 时，也可一键安装 GitHub CLI。支持状态探测的工具会自动验证登录，可在指南中手工复查。本地 macOS Worker 还可从指南打开终端登录。管理员端通过 MongoDB 读取执行器状态并下发安装请求。

界面文案维护在 `public/locale-zh.js` 和 `public/locale-en.js`。新增文案请使用共享消息键，并维护两种语言。历史状态消息仍使用兼容翻译表。

### 选择 PR 审查工具

在 **连接与设置** 的 **模型提供方** 选择 Codex、Claude Code、豆包火山方舟或 WorkBuddy Code，为 PR 审查和修复建议提供模型。Claude Code 和 WorkBuddy Code 使用各自配置的模型，审查时禁用内置工具与 MCP。请先在 worker 安装对应 CLI 并登录。豆包的 PR 审查沿用火山方舟连接，AI 任务使用豆包 CLI。

### 通过 Worker 执行 AI 任务

打开 **AI 任务**，选择 Codex、Claude Code、豆包 CLI、WorkBuddy Code 或其它已配置工具，提交需要在 worker 上实际执行的指令。管理员端只向 MongoDB 写入任务和取消请求、读取进度与结果；worker 原子领取任务，调用所选且已登录的 AI CLI，以 worker 当前 Unix 用户的权限运行命令、读写文件、联网。任务使用独立执行器；普通 PR 审查继续使用原来的只读模型调用。

最近 20 条任务和结果在各管理员设备间共享，重启后保留。可以指定 worker 上的绝对工作目录，留空则使用此任务的独立目录。页面显示执行的命令、输出、退出码与最终总结，可选择携带最近已完成任务作为上下文。支持设置 1–1440 分钟超时（默认 60 分钟），并取消排队或运行中的任务。

任务通过独立串行队列执行，长任务不会堵住 PR 管理指令。同一请求编号防止重复提交；worker 中断后保留中断状态，不会自动重放可能已产生副作用的命令。每个任务拥有独立、绑定 IPC 的进程组，worker 丢失、取消或超时时终止该任务的 AI 工具和前台工具，不向其他 Reviewer 进程发送信号。完成后的任务目录继续保留，历史数量限制不会删除任务创建的文件。

工具和登录凭据只放在 worker；“可用”表示找到可执行文件，不代表登录已验证。工具失败时不会悄悄切换到另一种。Codex 默认沿用 Reviewer 模型，其它工具默认沿用各自配置，模型覆盖可留空。Claude Code 使用非交互 stream-JSON 接口，豆包 CLI 使用 `doubao -p`。命令证据取决于工具输出，纯文本适配器展示标准输出与进程退出码；PR 审查模型配置不受影响。

Worker 在服务 PATH 中寻找 `codex`、`claude`、`doubao`、`codebuddy`；可以用 `REVIEWER_CODEX_BIN`、`REVIEWER_CLAUDE_BIN`、`REVIEWER_DOUBAO_BIN`、`REVIEWER_WORKBUDDY_BIN` 指定路径。其它工具通过 worker 环境中的 `REVIEWER_TASK_AGENTS` JSON 配置：

```json
{"other":{"label":"Other agent","bin":"/absolute/path/to/agent","format":"text","args":["-p","{prompt}"]}}
```

参数直接传给进程，不经过 shell；支持 `{prompt}`、`{workspace}`、`{model}` 占位符。没有 `{prompt}` 时通过 stdin 发送指令，覆盖模型需配置 `{model}` 参数。请按工具文档配置无人值守权限，修改环境后重启 worker。管理员不会探测或启动本地工具。旧任务历史和已排队的 Codex 任务保持兼容。

### Failed CI 创建 Good second 子 Issue

在 **Failed CI** 点击 **提交 Good second 子 Issue**，发布失败证据并关联父任务。LMCache 默认使用 [Good second issues #5751](https://github.com/LMCache/LMCache/issues/5751)，其它仓库或目标可通过 **配置 Good second 父 Issue** 设置。管理员只经 MongoDB 下发请求，由 worker 使用 GitHub 凭据执行；私有 CI 不发布。创建成功但关联失败时，重试只关联已有 issue，不重复创建。

### 数据库容量与有界保留

侧栏 **数据管理** 和每页的 **清理数据** 入口显示 Atlas 整个集群的数据及索引用量，以 500 MB 为保守预算。无法读取集群统计时会明确标注“仅当前数据库”，避免高估剩余空间。后台每分钟监控一次，95% 起限制新增数据；清理操作仍可使用。统计口径参见 [MongoDB 的 atlasSize 文档](https://www.mongodb.com/docs/atlas/free-tier-commands/)。

所有数据类型（包括未知的新类型）都有条数上限。普通缓存默认 500 条 / 30 天；全局 activity 最多 150 条 / 14 天；每个 PR 活动最多 100 条、合计 3000 条 / 30 天；Codex 任务最多 20 条。配置及去重保护记录采用有限条数与手工删除，进行中的任务不会被自动遗忘。记录存储还有 96 种类型、10000 条总数、64 MiB 总量及单条值 512 KiB 的限制，编号和任务输出也有限制。普通管理员指令保留最近 100 条完成记录，等待队列及有效期有界；实例最多 100 条，离线两天后清理。

各类记录均可分页勾选手工删除，记录类型可以修改条数与 TTL。TTL 使用实际存储时间，不使用 PR 的旧活动时间，由 worker 定期统一清理 MongoDB 和 SQLite。删除 PR 数据会留下有界的暂停标记，避免重新发现后擅自恢复；删除配置会暂停自动跟进。运行中的指令需先取消或完成后再删除。这里清理数据库记录，不删除 worker 本机文件。

相同 PR 的同类 GitHub 暂时性错误在 30 分钟内合并，保留累计次数和最后发生时间；升级时也会合并已堆积的同类记录，避免网络故障刷满 activity。


### 自进化、自排障与更新

在 **自进化** 提交产品反馈、立即检查，或查看报告和排障记录。默认每天检查一次。每轮检查的结论和来源同时提供中英文。提交产品反馈后可用编号查看关联计划或发布结果。在 **连接与设置** 可调整周期和发布模式。小范围并通过验证的文档、CSS 和 PR 人员筛选建议排序修复可直接提交主干。其他受支持的代码改动在验证后创建 Draft PR。涉及未确定产品方向的计划会等你勾选。Reviewer 会跟进已有 PR 的冲突、维护者反馈与失败检查，直到合并或关闭。排障记录与改进检查共用一条时间线。

在 **更新日志** 配置当前实例的自动更新和延迟，默认开启，延迟两分钟。切换前可在弹窗里取消该版本。使用 `start.mjs` 且配置 launchd 启动项的 macOS 部署会下载并验证主干的精确提交，等待运行中的任务结束再切换。健康检查失败会恢复上一版。带版本戳的容器管理员端会显示版本提示，通过原有镜像部署流程安装。
