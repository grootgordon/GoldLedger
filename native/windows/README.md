# Windows 原生联网客户端

使用 .NET 10 WPF。入口为 [App](App/App.xaml.cs) 和 [Shell](App/Shell.xaml)，控件由 WPF 创建。运行程序不加载网页。Windows 10/11 x64 和 ARM64 分别打包。选择目标系统当前仍受支持的版本进行交付验收。

## 在 Windows 验收

1. 核对提供方、签名状态和 ZIP 校验值。验收包没有发行签名，仅限隔离环境的模拟账。不要关闭系统保护。解压后双击 GoldLedger.exe，自包含包已带桌面运行库。
2. 在「账本地址」输入可信的 HTTPS 域名。选择「用加入码」或「用账号密码」。不勾选保持登录时仅本次有效。共用电脑离开前在「我的」退出。
3. 空账先添加存料卡，核对期初。点「记一笔」，选业务、对方和存放地，填写数字，核对方向与结存，再确认。已有单的收付款或图片从「流水」进入原单。待确认时先核对结果。
4. 登录前点「字号」，登录后窄窗口可从「菜单」选择。五档字号只记在当前 Windows 用户的显示偏好中。偏好不可用时仍可调整当前窗口。Ctrl+N 记一笔，F5 核对，Esc 或 Alt+左方向键返回。接入系统高对比度配色，建议用讲述人复核按钮、错误和金额读法。

默认确认就入账。管理人在「我的 → 审核与复核 → 成员记账方式」可单独开启事后复核或审核后记账。事后复核只核对已经入账的一笔。「已送审，尚未入账」时，自己可以在「我的提交」查进度或撤回。审核收付款先看原单号、收付对象和通过后余款，收付不改变克重。扣料后如果会欠料，请先核对。看到超额或原单有变化时，先看原单，再决定驳回或撤回。详见[使用说明](../../docs/native-experience.md#谁可以记哪一步才入账)。

## 构建与复现

在仓库根目录用 Node.js 24、.NET SDK 10 和可访问的官方包源。针对不同目标架构的发布请串行运行，避免互相覆盖工程的中间文件。

```sh
npm ci
dotnet build native/windows/App -c Release
dotnet run --project native/windows/Checks -c Release
node native/windows/build.mjs
```

默认同时生成 `dist/native/windows/GoldLedger-Windows-x64.zip` 和 `GoldLedger-Windows-arm64.zip`，旁边的文件保存 SHA-256 校验值。可用 `--arch=x64` 或 `--arch=arm64` 单独构建。脚本检查 Windows 图形程序的架构、许可和本地路径。仅内部验证已装运行库的环境可选 `--framework-dependent`，文件名另有标记。

在 Windows 图形会话中运行 `dotnet run --project native/windows/UiChecks -c Release`。独立测试进程以合成应答驱动实际 WPF 窗口，覆盖小窗与宽窗、字号、加入码、日期控件、精度、保留草稿、双击和撤销。只读程序自身视图树，以内存位图核对是否正常绘制。不会读取桌面或保存截图。

在独立测试库上先运行 `npm run build:server`。显式设置 `GOLD_PG_TEST=1` 和专用 `PGHOST`、`PGPORT`、`PGUSER`、`PGDATABASE` 后执行 `node --test native/windows/verify.cjs`。使用独立随机 schema 和仅回环的服务。实际应用仅允许 HTTPS，不接受降级、重定向或从 URL 带入口令。

## 边界

- 勾选保持登录时，Windows 使用当前用户的 DPAPI 保护服务地址、会话和未核对操作的随机标识及原版本。保持登录时无法保护标识会阻止发出请求，修复安全存储后才能继续。未勾选时只在运行中保留操作标识，需在关闭程序前核对结果。草稿、账务和原图在内存中处理。重开后只核对标识，不能按猜测重发。换 Windows 用户不会自动沿用此登录。
- 原图按需读取。预览使用系统图片解码器，缺少 WebP 能力时明确提示。手动导出 CSV 或保存原图才将用户所选内容写到指定位置，文件未加密。选择文件和另存时禁用添加到最近文件。
- [端到端验收](../../docs/native-checklist.md)与[构建记录](../../docs/tasks/GL-011.md)分别覆盖人工验收和已有证据。跨平台编译不能替代原生运行、讲述人、系统存储和签名验证。
- 私有构建可以设置 `GOLD_SERVICE_ORIGIN`，格式为 `https://ledger.example.org`。地址可修改、可含非默认端口，不附路径、用户名、口令或结尾斜杠。它会出现在编译产物中，公开包必须留空。
