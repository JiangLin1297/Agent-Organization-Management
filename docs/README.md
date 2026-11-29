# AOM 文档导航

| 如果你要 | 从这里开始 |
| --- | --- |
| 安装或试用 | [Windows x64 预览构建](https://github.com/JiangLin1297/Agent-Organization-Management/actions/runs/46246835117/artifacts/15304841152) · [从源码启动](../studio/README.md) |
| 了解产品 | [产品愿景](product/vision.md) · [路线图](../ROADMAP.md) |
| 开发与定位代码 | [架构概览](architecture/overview.md) · [源码目录](../studio/README.md) · [贡献指南](../CONTRIBUTING.md) |
| 了解早期规格 | [V0.1 MVP 规范](product/mvp-v0.1.md) · [早期开发交接](development/v0.1-agent-brief.md) |
| 复现研究 | [V5.5 归档索引](../research/README.md) |

## 版本与分支

Studio 产品版本与 V5.5 研究版本独立。下列实现按顺序叠在草稿 PR 上，验收记录固定到对应的源码提交。

| 预览 | 核心变更 | 实现与记录 |
| --- | --- | --- |
| 0.1 | 桌面工作台、Agent 间委派、持久化与停止 | [PR #3](https://github.com/JiangLin1297/Agent-Organization-Management/pull/3) · [验收](https://github.com/JiangLin1297/Agent-Organization-Management/blob/16af2fe7ec26f160fbb8d9166be726bab3106dac/docs/development/v0.1-verification.md) |
| 0.2 | 国内模型、Claude Code 后端、总助理简报 | [PR #4](https://github.com/JiangLin1297/Agent-Organization-Management/pull/4) · [验收](https://github.com/JiangLin1297/Agent-Organization-Management/blob/bc40e90031e7b8a4e4921f271e72f5e28564ec8e/docs/development/v0.2-connections.md) |
| 0.3 | 按目标组队、预算审批、依赖调度、审核返工和交付 | [PR #5](https://github.com/JiangLin1297/Agent-Organization-Management/pull/5) · [验收](https://github.com/JiangLin1297/Agent-Organization-Management/blob/9b78820a45bfafc4247843a3e4bf6be3e18bb800/docs/development/v0.3-project-workflow.md) |

## 验收证据

| 检查项 | 结果 |
| --- | --- |
| 0.3 CI | 34 项自动化测试通过。Linux 和 Windows 桌面检查通过，Windows 安装包通过安装后启动与流程复验。[工作流](https://github.com/JiangLin1297/Agent-Organization-Management/actions/runs/46246835117) |
| 桌面交付闭环 | 模拟团队从空阵容开始，执行提案、一次审批、独立审核退回、返工、下游调度和 Markdown 交付。[提案截图](https://github.com/JiangLin1297/Agent-Organization-Management/blob/9b78820a45bfafc4247843a3e4bf6be3e18bb800/docs/development/project-workflow-evidence/project-plan.png) · [交付截图](https://github.com/JiangLin1297/Agent-Organization-Management/blob/9b78820a45bfafc4247843a3e4bf6be3e18bb800/docs/development/project-workflow-evidence/project-delivery.png) |
| 真实客户端 | Codex 原生授权地址和 Claude Code 本地测试端点协议已验证。真实 Codex 与 DeepSeek 项目在验收环境因 Codex app-server 启动和 DeepSeek 凭据条件受阻。[连接验收](https://github.com/JiangLin1297/Agent-Organization-Management/blob/bc40e90031e7b8a4e4921f271e72f5e28564ec8e/docs/development/v0.2-connections.md) |
| 费用与办公工具 | 当前以 Agent 运行次数设上限。接入真实金额控制和验证 Token 节省比例仍是后续工作。豆包模型 API 与豆包工作伙伴分别跟踪。[集成记录](https://github.com/JiangLin1297/Agent-Organization-Management/blob/16af2fe7ec26f160fbb8d9166be726bab3106dac/docs/development/v0.1-integrations.md) |
