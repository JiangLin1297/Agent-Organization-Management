# AOM Studio 架构概览

本页描述 0.3 预览的运行边界。实现与测试固定到 [0.3 预览提交](https://github.com/JiangLin1297/Agent-Organization-Management/tree/9b78820a45bfafc4247843a3e4bf6be3e18bb800/studio)，对应 [版本与验收索引](../README.md)。

```mermaid
flowchart TD
  UI["项目对话与组织图"] --> IPC["Preload 命令边界"]
  IPC --> MAIN["Electron 主进程"]
  MAIN --> RUN["消息与项目调度"]
  RUN --> DB["SQLite 与本地产物"]
  RUN --> AD["Agent 适配器"]
  AD --> CX["Codex app-server"]
  AD --> CC["Claude Code SDK"]
  AD --> API["厂商模型 API"]
```

## 模块边界

| 模块 | 职责 |
| --- | --- |
| `src/renderer/` | React 对话、阵容、连接配置、组织图、审批和交付界面 |
| `src/shared/` | IPC 命令校验、领域类型、项目计划约束与预算计算 |
| `src/main/runtime.ts` | 消息、任务队列、角色权限、停止和适配器调度 |
| `src/main/project-run.ts` | 计划校验、阵容创建、任务依赖、审核返工和交付 |
| `src/main/store.ts` | SQLite 迁移、项目和对话数据、任务与审批记录 |
| `src/main/{codex,claude,provider,mock}.ts` | 原生客户端、模型 API 和标记明确的模拟适配器 |

渲染器通过隔离的 preload 和运行时校验提交命令。主进程持有数据库、文件读写与厂商连接。岗位、客户端、模型和工具权限分别配置。

## 两条任务路径

- **对话任务。** 通过允许的成员工具发送消息、委派任务、报告进度、提交结果和请求审批。队列负责调度、去重、限时和停止。
- **项目交付。** 计划员从配置可用的候选模型提出组织和依赖。用户确认后创建阵容并按顺序调度满足依赖的任务。审核可以要求一次返工，阻塞或中断时保留已有记录。总经理完成汇总后，主进程在原对话发布 Markdown 产物。

## 连接与权限

Codex 通过本地 app-server 和官方登录，Claude Code 通过 SDK 和进程内 MCP。DeepSeek、GLM、千问和豆包模型也可使用厂商 API。账户、模型可用性与推理由各厂商决定。模拟适配器仅用于本地演示和测试。

项目阶段使用已批准的阵容，只开放进度与结果工具。执行者接收任务简报和相关依赖片段，审核者接收受支持长度内的完整成果和验收标准。当前交付范围为文本和 Markdown。批准的运行次数上限包含规划、审核、返工和汇总，部分适配器提供 Token 用量数据。[项目流程验收](https://github.com/JiangLin1297/Agent-Organization-Management/blob/9b78820a45bfafc4247843a3e4bf6be3e18bb800/docs/development/v0.3-project-workflow.md)

SQLite 和产物保存在本机。真实推理会把执行所需上下文发往所选厂商。凭据经主进程处理，安全存储可用时加密保存。中断的任务保留记录并等待处理。参阅 [安全说明](../../SECURITY.md)。
