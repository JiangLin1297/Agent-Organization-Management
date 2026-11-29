# AOM Studio 开发与运行

可运行的 Studio 0.3 预览源码在 [`feature/project-autopilot`](https://github.com/JiangLin1297/Agent-Organization-Management/tree/feature/project-autopilot/studio)。开发与验收以 [`9b78820`](https://github.com/JiangLin1297/Agent-Organization-Management/tree/9b78820a45bfafc4247843a3e4bf6be3e18bb800/studio) 为可复现基线。开始前需要 Git 和 Node.js 24。

## 从源码启动

```sh
git clone https://github.com/JiangLin1297/Agent-Organization-Management.git AOM
cd AOM
git switch --detach 9b78820a45bfafc4247843a3e4bf6be3e18bb800
cd studio
npm ci
npm run dev
```

首次使用建议用模拟团队体验项目流程。真实项目可在 **Settings → Client connections** 配置 Codex 登录、Claude Code 后端和国内模型 API，再到 **Organization** 选择岗位及模型。配置与验证方法见[预览源码的运行手册](https://github.com/JiangLin1297/Agent-Organization-Management/blob/9b78820a45bfafc4247843a3e4bf6be3e18bb800/studio/README.md)。实际推理会使用对应账户额度。

## 测试与打包

在预览源码的 `studio/` 中运行：

```sh
npm run lint
npm run typecheck
npm test
npm run test:native-claude
npm run test:desktop
```

`npm test` 会先构建应用。Linux CI 使用 `xvfb-run -a npm run test:desktop` 启动测试桌面。本地有桌面环境时可直接运行上面的命令。Windows 打包在 Windows 上执行 `npm run package:win -- --publish never`，产物写入 `studio/release/`。

| 目录 | 内容 |
| --- | --- |
| `src/main/` | Electron 主进程、适配器、SQLite、消息与项目调度 |
| `src/renderer/` | React 界面、连接设置、组织图与项目交付 |
| `src/shared/` | IPC 命令、领域类型、计划与预算规则 |
| `tests/` | 运行时、协议、桌面测试与真实账号验收脚本 |

研发资料见[文档导航](../docs/README.md)。
