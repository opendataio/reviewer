# Reviewer

Reviewer 在本机回环地址运行。通过已登录的 GitHub CLI 读取 PR，使用本机设置选择模型、审查范围和发布方式。

## Quick start

Install Node.js 24+, Git and the GitHub CLI. Run `gh auth login` for the account you want Reviewer to use. To generate reviews with Codex, install the Codex CLI and run `codex login` with your own account.

```sh
git clone https://github.com/opendataio/reviewer.git
cd reviewer
npm run setup
npm start
```

Open [Reviewer](http://127.0.0.1:4317/). Add a GitHub repository under **Projects**, then enable GitHub scanning in **Connections & settings**. The initial installation keeps scanning and author maintenance off and saves reviews as drafts. Enable automatic publishing from **Connections & settings** when ready.

The app has no npm dependencies. For a state directory outside the checkout, pass the same path to both commands, for example `npm run setup -- "$PWD/../reviewer-data"` and `npm start -- "$PWD/../reviewer-data"`. Run `npm test` to check the installation without posting to GitHub.

## 本机配置

`npm run setup` 从 `config.example.json` 初始化本机配置，已有配置会保留。默认状态目录是检出目录的 `.reviewer`，可以通过启动参数或 `REVIEWER_STATE` 指定其他目录。服务默认从状态目录读取 `config.json`，也可用 `REVIEWER_CONFIG` 改用其他文件。只连接本机服务的客户端可直接设置 `REVIEWER_CONFIG`。

| 配置字段 | 用途 |
| --- | --- |
| `runtime` | 端口、额度时区、本机启动项、界面标题、模型目录索引文件、模型 API 地址、Python 路径和后台轮询间隔。`reviewDay` 可设置收录天数、改动行数上限和刷新间隔 |
| `defaults` | 初始仓库、模型、并发、配额、发布模式、项目规则和界面偏好 |
| `models` | 模型目录中缺失时补充的可选模型及其思考深度 |
| `profile` | 新数据库的初始审查画像 |
| `repositoryPolicies` | 以 `owner/repo` 为键配置标签、完整构建及作者验证。可选的 `focusedPathPattern` 应用于所有变更路径均符合规则的 PR，聚焦具体回归及跨组件风险 |
| `slackAccounts` | 已连接的 Slack 工作区、目标用户和连接标识 |

凭证和可执行文件覆盖项通过环境变量提供，可放在状态目录中的权限受限文件 `connections.env`。工作台保存的设置覆盖文件中的初始值，保存在本地 SQLite 中，与审查历史分开记录。修改文件后重启服务。工作台里保存的设置即时生效。既有画像和历史不会在重启时重新初始化。

## 日常使用

- 在 **PR 队列** 查看轮到你还是作者处理，手动跟进 PR，或暂停和恢复单个 PR。打开「查看草稿」即可编辑总评和行内评论。
- 在 **审查画像** 增删改规则。给草稿点「语气合适」「记住改法」或「略过草稿」。替身会主动整理反馈，定期回看 GitHub 历史评论。建议采纳后进入画像，已保存的规则可随时修改。
- 在 **连接与设置** 中编辑仓库范围和 GitHub 忽略名单。仓库范围填 `*` 可查找账号可见仓库中的触发。忽略名单匹配 PR 作者和可识别的消息发起人。切换发布方式可以授权替身自动发英文 COMMENT。自动发布仅处理授权之后发现且发生的新触发。提交变动时，草稿随旧提交失效。
- **活动记录** 汇总生成、发布和学习事件。新草稿批量发送 macOS 提示，画像建议也会提示。macOS 通知显示取决于系统设置。

GitHub 评论和 PR 正文中的明确 @ 提及可以入队。已入队的 PR 会跟进作者回复、新提交和个人复审请求。PR 代码只作为阅读材料，模型无终端工具。大 diff 页面会标注覆盖范围。开启私有仓库会把审查所需的 diff 和上下文发送给工作台中选用的模型。

自动审查默认最多 500 行，按 GitHub 的新增行和删除行合计。超出范围的 PR 仍出现在跟进列表，可手动发起审查。合并冲突和失败的必需检查会阻止自动批准。只在有暂时性故障证据、原 job 可重跑且凭证有权限时重跑。

「Review Day」点「手动收录 PR」才会从 GitHub 添加最近 14 天创建、改动不超过 100 行的开放 PR，以及不限创建时间的已批准未合并 PR。已收录条目会自动更新状态。Slack 来源默认关闭，启用后可从配置的工作区和频道收录所跟进项目中的 PR。同一 PR 会合并来源。可以按合入程度、来源、大小、冲突、CI 失败和更新时间排序，也可以批量移除和恢复。转入审查队列会以手动优先方式处理，不使用每日额度。冲突或 CI 提醒会先核对当前提交和状态。合并请在 GitHub 操作。

Review Day 的「分析 CI 范围」会根据完整的当前 PR 文件列表给出建议。「保留 smoke」表示保留仓库普通 PR 的验证规则。使用跳过标签前，确认目标仓库的工作流是否仍会运行 smoke。仓库可以用 `repositoryPolicies.<repo>.skip.smokePattern` 和 `smokeBlockPattern` 配置轻量范围和完整验证边界。

## Slack

通过 [Slack Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode/) 接入。需要一个安装到目标 workspace 的 Slack App，以及带 `connections:write` 的 App-Level Token。订阅所需消息事件并给 App 对应的历史读取权限。公共或私有频道可用的事件取决于 App 的权限和频道可见性。普通打给个人的私信需要该用户授权的 `message.im` 订阅，Bot 的 `message.im` 只能接收发送给 Bot 的私信。

也可以复用 ChatGPT 里已连接的 Slack 账号。通过本地 Codex 定时任务读取 `slackAccounts`，搜索明确的 @ 提及，将消息 ID、发送者和 GitHub PR 链接交给工作台。项目范围、白名单和暂停设置继续生效。

把配置放在本机状态目录的 `connections.env`，文件权限建议为 `600`。可以按实际授权填写多个目标成员 ID。Slack 消息需要带名单内的 GitHub PR 链接才进入队列。没有链接的消息会出现在活动记录中。使用可选的 Slack 与 GitHub 用户映射可以让 Slack 发起人也适用 GitHub 忽略名单。生成的评论发送到 GitHub。

```dotenv
SLACK_APP_TOKEN=
SLACK_USER_IDS=
SLACK_GITHUB_MAP=
```

`SLACK_GITHUB_MAP` 的格式为 `U012345=github-login,U678901=another-login`。示例 ID 需替换成实际用户 ID。

## 豆包

在 `runtime.doubaoEndpoint` 填写方舟兼容 API 的完整 Chat Completions 地址，配置 API Key 和已开通的豆包模型或推理接入点，然后在工作台切换模型。[火山方舟 OpenAI 兼容接口](https://console.volcengine.com/ark/region%3Acn-beijing/docs/compatible-with-openai-sdk)

```dotenv
ARK_API_KEY=
ARK_MODEL=
```

## WorkBuddy

自定义 MCP 连接器使用 Node.js 启动 `mcp.mjs`，并通过 `REVIEWER_CONFIG` 读取本机配置。它提供公开 PR 队列、画像和反馈工具。

## 本机维护

macOS 部署可给 `runtime.launchJob` 配置本机 LaunchAgent 标签，以便重连和恢复服务。共享源码时仅打包源码目录，状态目录保留在本机。

手机可通过 Tailscale Serve 访问工作台。在本机配置的 `runtime.mobileServe` 中填写私有 HTTPS `origin`、允许访问的 Tailscale `login` 和独立的本机代理 `port`。用 Serve 指向这个代理端口。两个 Reviewer 监听端口均仅绑定回环地址。手机写入请求还须来自配置中的 HTTPS 地址。不要把主服务端口暴露给代理或使用公网 Funnel。

GitHub 身份由 `gh` 提供。使用 Codex 模型时需要已登录的 `codex`。模型列表可用 `runtime.codexCatalogPath` 或 `models` 指定，初始配置使用 Codex CLI 默认模型。

在「连接与设置」可以选择 Codex 模型和思考深度，改动自动保存。豆包使用连接中配置的模型。可用 `REVIEWER_CODEX_BIN` 指定本地 Codex CLI。

## 自动审查与跟进范围

「自动审查队列」使用与后台相同的筛选和排序。暂停时，明确的 @ 提及仍入队。自动发布模式直接发送有价值的审查意见。如果审查覆盖完整 diff 并明确判断可以合入，会直接在 GitHub Approve，审查依据保留在工作台。暂无法判断且没有需要发给作者的反馈时，在工作台标记为「已审查，无评论」。每日额度按配置时区重置。白名单里的 PR 作者明确 @ 你时优先审查，免额度。

已跟进 PR 的作者回复审查意见后，GitHub 同步一发现回复就把它放到优先队列，有并发空位立即复审，不占每日额度。工作台会显示「作者回复优先 · 免额度」。

`runtime.groupMentionReviewDays` 配置 GitHub 多人 @ 的暂缓窗口。首次自动收到与你一起 @ 其他人的消息且近期已有其他人提交审查时，进入「未入队触发」。新的独立 @ 消息可以继续入队。手动指定 PR 可直接介入。

Reviewer 通过 GitHub 留言的隐藏标记识别自己的发布。旧的行内留言还会查它所属的 review。来自同一账号但没有发布证据的内容保留为未标记来源。学习画像时排除已识别的自动留言。

复审会检查确认由 Reviewer 发起的行内讨论。如果当前 diff 能直接确认问题已解决，自动模式会在 GitHub 标记为 Resolved，并在工作台记录依据和链接。账号有未标记留言的讨论保留给本人。草稿模式会显示建议，可在工作台确认。

使用「指定 PR」输入 GitHub PR 链接或 `owner/repo#123`。选定单个项目时也可只填编号。普通入队使用每日额度。「立即审查 · 免额度」把该 PR 放到队首，有并发空位即开始。已审条目可以从详情或历史发起立即复审。项目范围、暂停和发布方式继续生效。

设置中的人物白名单限制自动触发。自动触发被过滤时可在「活动记录」查看。「项目」可以为每个 GitHub 仓库独立保存 reviewer 开关、作者跟进开关和时间范围。

在「人物与身份」可给同一个人绑定多个 GitHub 和 Slack ID。Slack 可用 `workspace:member` 区分工作区。配置有 `users:read` 的 `SLACK_BOT_TOKEN` 后，系统会尝试读取资料链接。取得 `users:read.email` 后，唯一的公开 GitHub 邮箱匹配可直接使用，单方面资料链接显示为待确认。手动映射优先。

语言、主题、当前页面、筛选和搜索词都会保存。评论编辑可用「保存草稿」单独存档。

## 我的 PR

「我的 PR」跟踪本人提交的 PR。默认观察模式展示 reviewer 反馈、失败的 CI、落后或冲突状态、标签建议及 Full Build。每个 PR 可以独立暂停或恢复。候选补丁在独立本机 checkout 中验证，并核对完整 diff 和每个提交的 DCO。发布只针对当前 GitHub 用户的独立 fork 分支，使用带原 SHA 的 lease，并在确认推送后发简短英文回复。首次选择自动维护时，允许自动应用这些操作。连续自动推送在同一修复链上最多 4 次，仍可手动处理。

仓库标签和完整构建规则由 `repositoryPolicies` 提供。完整构建按当前提交检查配置的构建组，跳过的构建组不计为通过。CI 和本机 UT 状态会单独显示。作者自动维护目前要求候选提交符合 DCO 且 `pre-commit run --all-files` 通过。涉及 Python 测试时还需要仓库的 pytest 环境。

自动维护会读取已失败的 GitHub Actions job 日志，即使同一 workflow 还在运行。Buildkite 通过「连接与设置」保存只读构建凭证，也可以在本机 `connections.env` 设置 `BUILDKITE_API_TOKEN`。PR 详情显示日志读取结果、诊断和已识别的冲突文件。冲突优先处理，rebase 使用目标分支当前提交，发布前再核对目标分支和作者分支。旧提交上的 CI 日志仍可用于诊断，rebase 发布后会等待新提交的 CI 再决定是否修复。

在使用 TLS 代理的 macOS 环境，Buildkite 请求会同时使用 Node 默认 CA 和系统信任库。若日志请求失败，可检查代理证书是否已加入系统信任库。

每个失败检查独立归因。Reviewer 对比同一 job 在目标分支和其他 PR 的记录，详情会显示对比链接、归因和处理动作。明确的暂时性错误在原 job 可重跑时，每个 PR 提交和检查自动尝试一次。Buildkite 重跑还需要目标组织的构建写权限。仅有目标分支通过且错误指向当前 PR 改动的证据时，才尝试在原 PR 修 CI。公共问题只在目标分支本机复现相同失败、小范围修改后同一测试通过且本机验证通过时，才另开独立草稿 PR。

## 本机自维护

可选的本机 watchdog 可定期检查 `/health`。如自行部署 watchdog，维护脚本支持候选补丁语法检查、烟测及部署失败回滚。基础安装只启动 Reviewer 服务。

## 连接指南与批准总结

「连接与设置」提供各应用的连接指南。Slack 与豆包可在本机表单保存凭证，保存后服务会重连。Slack 消息须明确 @ 你且带 PR 链接。

「批准总结」为已跟进及自己提交的 PR 保存双语背景、改动和验证情况。摘要分开标明作者报告和 GitHub 检查证据。

「PR 队列 → 已自动审查」保存已审 PR、当前状态和发布结果。可筛选已发评论、上移下移和移除条目。移除后可在「已移除」恢复。

「进行中」列出正在审查或发布的 PR。并发度可在设置中调整。
