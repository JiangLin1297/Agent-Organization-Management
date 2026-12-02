# 阿里云单人预览部署交接

下面这段可直接交给拥有浏览器和服务器终端的部署助手。

> 请在我的阿里云账户部署 AOM Studio 的单人模拟预览，交付可访问的 HTTPS 地址、实际部署版本、验收记录和回滚步骤。先确认我指定的地域、实例和域名，复用现有测试资源。涉及购买、改变现有域名解析或覆盖已有服务时，列明对象、影响和费用并等我确认。由我在浏览器内完成登录和验证码。
>
> 源码取自我提供的当前工作区发布包，包含 `studio/web/server.mjs`、应用源码、`package.json` 和锁文件。先核对文件清单和包校验值。分发包只包含源码，Windows 用户目录、账号、API Key、SQLite 数据、真实项目和 node_modules 全部排除。进入 `studio`，使用 Node.js 24 执行 `npm ci`、`npm run build`、`node web/smoke.mjs`。用测试提供的临时数据做冒烟验收。
>
> 创建独立非特权服务用户及持久数据目录。用权限受限的服务环境文件配置 `AOM_WEB_DATA`、精确匹配外部 HTTPS 地址的 `AOM_WEB_ORIGIN` 和新生成的高强度 `AOM_WEB_PASSWORD`（至少 20 字符）。通过安全方式交付密码。用 systemd 运行 `node web/server.mjs`，工作目录为 `studio`，只在回环地址监听。配置 HTTPS 反向代理，代理到 `127.0.0.1:4173`。安全组只开放所需 Web 端口，SSH 限制到管理员来源。让预览仅限授权测试者访问。
>
> 验收登录、创建模拟项目、审批前无派单、审批后交付、打开 Markdown，再重启服务核对项目保留。记录公开端口、证书、服务版本和验收结果。保留上一个版本并验证备份可恢复到独立目录。交接时区别列出已验证能力和待开发能力。真实厂商推理留在桌面端。多人租户隔离、每用户认证和 Windows 执行器需要独立设计与验收。

安全组可按阿里云的 Web 和远程管理场景配置。[官方说明](https://www.alibabacloud.com/help/en/ecs/user-guide/security-groups-for-different-use-cases)
