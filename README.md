<div align="center">

# AOM Studio

**你的模型，你的阵容，你的 AI 组织。**

Build your AI organization.

[English](README_EN.md) · [产品愿景](docs/product/vision.md) · [架构](docs/architecture/overview.md) · [路线图](ROADMAP.md) · [历史研究](research/README.md)

![Status](https://img.shields.io/badge/Studio-planning-lightgrey) ![Research](https://img.shields.io/badge/Research-V5.5-blue)

</div>

## 让 Agent 成为真正的团队

AOM（Agent Organizational Management，智能体组织管理学）是一个结合组织管理研究与跨平台智能体协作的开源项目。AOM Studio 是下一代产品方向：在统一工作台中组建 AI 组织，让各成员保留其原生客户端、模型、工具和授权，并通过可审计的消息与任务机制开展协作。

**当前状态：产品规划阶段。Studio 尚未实现，以下功能均为目标而非已交付能力。** 历史 V5.5 研究原型和实验仍可在 research/v5.5 中查阅。

## 产品体验

- **协作工作台**：类似 ChatGPT 的多会话界面，支持群聊、私聊、@成员、流式消息、Agent 之间自动委派、交付及用户接管。
- **组织阵容**：自定义岗位、职责、汇报关系与权限；独立选择 Agent 客户端、可用模型及推理设置。
- **人才市场（后续）**：按岗位需求比较公开评测成绩、成本、速度、实际工具能力及组织内绩效，注明来源、版本和日期。
- **项目管理（后续）**：任务、依赖、验收、预算、审计和组织学习。

### 典型场景

用户让技术负责人 Codex 完成项目修改；负责人请求具备飞书授权的办公 Agent 提取需求；办公 Agent 返回结构化需求与原始来源；Codex 实现、测试并提交结果，用户确认后再由办公 Agent 更新文档。

此场景是目标设计。豆包工作伙伴的主动发起任务、结果接收和认证能力尚待实际验证；若不可用，可使用经用户授权的官方飞书接口作为独立适配器，而非假装已接入豆包。

## 架构概览（拟议）

```mermaid
flowchart TD
 U[用户] --> UI[Studio 对话与阵容界面]
 UI --> ORG[组织与任务管理]
 ORG --> BUS[持久化消息总线与调度器]
 BUS --> CX[Codex app-server]
 BUS --> ACP[ACP 兼容客户端]
 BUS --> EXT[其他受支持适配器]
 BUS --> STORE[(SQLite 与审计日志)]
 CX --> BUS
 ACP --> BUS
 EXT --> BUS
```

优先复用受支持的客户端协议，不要求额外购买 API 额度，也不保证所有订阅、模型或工具都可通过第三方调用。采用岗位 / 客户端 / 模型 / 权限四层解耦。

## 开始使用

Studio V0.1 尚未发布，因此没有可运行的安装命令。开发者请阅读 [V0.1 实现规范](docs/product/mvp-v0.1.md) 与 [开发 Agent 交接指令](docs/development/v0.1-agent-brief.md)。

历史实验入口见 [研究索引](research/README.md)。运行实验可能产生外部 API 费用；旧版依赖、模型端点与结果均需重新核验。

## 仓库结构

```text
.
├── studio/                 # 新产品代码边界（待实现）
├── docs/
│   ├── product/            # 产品愿景、MVP 与验收
│   ├── architecture/       # 运行时和通信设计
│   └── development/        # 开发交接
├── research/
│   ├── README.md           # 研究入口及历史结果边界
│   └── v5.5/               # 原仓库完整冻结快照
├── .github/                # Issue 与 PR 模板
├── ROADMAP.md
├── CHANGELOG.md
├── CONTRIBUTING.md
├── SECURITY.md
└── AGENTS.md
```

## 研究与产品

AOM 原研究提出 CAE、CDE、OIMAC 等概念。V5.5 数据在特定实验条件下展示了角色分工及上下文传递对 Token 消耗的影响；不代表普遍最优，也未完成与真实现代框架的公平对比。Studio 将为后续组织管理研究提供真实运行环境，但产品遥测默认本地存储，研究数据采集必须单独知情同意。

## 参与贡献

欢迎通过 [Issues](https://github.com/JiangLin1297/Agent-Organization-Management/issues) 提交建议、适配器或实验复现报告。请先阅读 [贡献指南](CONTRIBUTING.md) 和 [安全说明](SECURITY.md)。

## 许可证

根目录 LICENSE 保留原 CC BY 4.0 声明；历史 README 另称代码采用 MIT，但正式 MIT 授权文本尚待维护者确认。此次重构不改变已有授权，不替维护者新增许可证。新 Studio 代码发布前需明确代码许可证及第三方依赖许可。
