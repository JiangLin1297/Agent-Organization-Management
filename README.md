# AOM Studio

**在一个项目对话里提出目标，组建 AI 团队，收到经过审核的交付。**

AOM（Agent Organizational Management，智能体组织管理学）包含桌面应用 **AOM Studio** 和 [V5.5 研究归档](research/README.md)。Studio 让不同的 AI 客户端共同工作，用户可以查看分工、批准阵容与运行预算，并检查任务、审核和成果记录。

[English](README_EN.md) · [文档导航](docs/README.md) · [路线图](ROADMAP.md) · [变更记录](CHANGELOG.md)

## 试用 0.3 预览版

[Windows x64 安装包](https://github.com/JiangLin1297/Agent-Organization-Management/actions/runs/46246835117/artifacts/15304841152) · [源码与草稿 PR #5](https://github.com/JiangLin1297/Agent-Organization-Management/pull/5) · [测试截图和验收记录](https://github.com/JiangLin1297/Agent-Organization-Management/blob/9b78820a45bfafc4247843a3e4bf6be3e18bb800/docs/development/v0.3-project-workflow.md)

**当前可安装的构建为 `0.3.0-alpha.1`。** 实现随草稿 PR #3–#5 审查，本文档所在的 `main` 尚不含 Studio 运行源码。Windows 安装包来自通过 CI 的预览提交，为未签名的构建。下载后解压并运行安装程序。CI 附件到期后可按[开发指南](studio/README.md)从对应源码构建。

1. 创建项目，勾选 **Use a simulated team** 和 **Start with an empty roster**。
2. 在项目对话里输入一个目标，点 **Plan project**，生成初始组织和任务计划。
3. 查看汇报关系、模型分配、任务依赖与验收标准，点 **Approve team and budget**。系统按依赖执行，按需要独立审核并允许一次返工，最后在原对话中交付可下载的 Markdown 成果。

![AOM Studio 模拟项目的组织方案、任务依赖和预算确认界面](https://raw.githubusercontent.com/JiangLin1297/Agent-Organization-Management/9b78820a45bfafc4247843a3e4bf6be3e18bb800/docs/development/project-workflow-evidence/project-plan.png)

*图为实际运行的桌面界面，使用可离线体验的模拟团队。*

## 当前能力

| 能力 | 0.3 预览 |
| --- | --- |
| 项目工作台 | 多项目、持久化对话、角色阵容、总助理简报、组织图和验收记录 |
| Agent 连接 | Codex 原生 ChatGPT 授权、Claude Code 原生运行，可选 DeepSeek 或 GLM 后端，以及 DeepSeek、GLM、千问和豆包模型 API |
| 项目执行 | 确认后按任务依赖排程，支持独立审核、一次返工、主动停止和中断记录 |
| 预算与产物 | Agent 运行次数上限、部分适配器上报的 Token、Markdown 产物下载 |

**验收状态。** 34 项自动化测试通过，Linux 和 Windows CI 通过，Windows 安装后启动与桌面闭环完成验证。桌面闭环使用模拟团队。真实 Codex 与 DeepSeek 的跨账号项目联调仍待验收。金额上限、Token 节省比例、办公平台和媒体工作流仍在后续范围。[CI](https://github.com/JiangLin1297/Agent-Organization-Management/actions/runs/46246835117) · [验收边界](docs/README.md#验收证据)

## 仓库导航

| 路径 | 用途 |
| --- | --- |
| [`studio/`](studio/README.md) | 开发、测试和打包入口。可运行代码位于 Studio 预览分支 |
| [`docs/`](docs/README.md) | 产品、架构、集成、版本和验收索引 |
| [`research/`](research/README.md) | 论文、算法、原型和历史实验。V5.5 按冻结快照保存 |
| [`.github/`](.github/) | 贡献模板和审查入口。Studio CI 随实现分支维护 |

欢迎阅读 [贡献指南](CONTRIBUTING.md) 与 [安全说明](SECURITY.md)，或在 [Issues](https://github.com/JiangLin1297/Agent-Organization-Management/issues) 反馈。

## 许可证

根目录保留历史 [CC BY 4.0 声明](LICENSE)。历史文档提到 MIT，独立 MIT 授权文本和 Studio 代码授权范围仍待维护者确认。
