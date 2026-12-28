# GoldLedger · 黄金账户

GoldLedger 是一款开源的金料进销存账本。用存料卡记录金料存放在哪里，用往来方档案核对每笔买卖的应收、应付和实收、实付。同一个往来方既可以是买方，也可以是卖方，只需建立一份档案。

[快速开始](#快速开始) · [单机版使用指南](docs/platform.md) · [联网版部署指南](docs/online.md) · [隐私说明](PRIVACY.md) · [更新记录](CHANGELOG.md)

**当前为试用阶段，请用模拟资料，保留原有记账方式。** 先做一次[交班与换机练习](docs/release.md)，核对料在哪里、谁还欠款、备份能否找回。单机版不自动同步，本机账本和导出的备份文件未单独加密。

## 选择版本

| | 单机版 | 企业联网版 |
| --- | --- | --- |
| 适用场景 | 在一台设备上独立记账 | 多人或多台设备共用一本账 |
| 数据存储 | 移动端用 SQLite，浏览器用 IndexedDB | 服务端用 PostgreSQL，客户端不保存账本副本 |
| 网络要求 | 安装后的移动应用可离线记账，默认 Android 包无网络权限 | 登录和保存均需连接服务器 |
| 账号 | 无需登录 | 账本管理者可发一次性加入码，也可由管理员创建密码账号 |
| 备份 | 导出本机账本和凭证 | 由部署方备份数据库和原图 |

联网版默认直接记账。多人可以同时记不同的单，管理者还可以为指定成员开启[事后复核或审核后记账](docs/online.md#有人帮忙时怎样核对)。

两个版本独立运行。联网版不会自动上传或合并单机账本，断线后也不会切换到本机记账。单机网页版提供的可选云备份只保存手动上传的快照。

**企业联网版 1.0.0 RC 2 仅供隔离验收。** RC 1 单独封存。 每个实例管理一本账，成员按只读、记账或管理账本权限使用。已升级的原有成员保留原权限。尚无官方托管服务。请使用虚构数据，先看[各平台验收结论](docs/online-acceptance.md)和[两台设备一起试](docs/ready-check.md)。

要体验多人记账，可在准备好的 Mac 上打开[三人演示](docs/demo.md)。独立的示例账只在本机使用，正常退出后清空。

## 快速开始

安装 Node.js 24 和 npm，克隆仓库并安装依赖。

```sh
git clone https://github.com/grootgordon/GoldLedger.git
cd GoldLedger
npm ci
```

### 单机网页版

```sh
npm start
```

打开 [本机账本](http://127.0.0.1:8787/)。要浏览示例，打开「设置 → 显示示例账本」，再从首页切换到示例账本。重新加载页面会重置示例数据。

本机账本保存在当前浏览器的站点数据中。清除站点数据、换设备或更换访问地址前，请先[导出备份](docs/platform.md#本机与备份)。

### 自托管联网版

1. 从[联网版使用指南](docs/online.md)了解各平台的交付状态。准备隔离的 Linux 测试机和空白实例，按[部署手册](docs/deployment.md)建站或按[升级指引](docs/upgrade.md)接管旧库副本。运行服务使用 TypeScript、Prisma ORM 和 PostgreSQL，所有迁移严格禁止外键。
2. 管理员通过部署机的受限管理入口建立第一个账本管理者。日常登录使用业务域名和个人凭据。打开「我的 → 添加设备」，用 5 分钟内有效、一次使用的加入码授权另一端。无需共用密码。浏览器仅在当前页保持登录。
3. 先用[合成场景](docs/native-checklist.md)核对两端结存、撤销、原图及丢失响应时的确认流程。正式使用前完成[备份和隔离还原](docs/backup-recovery.md)、[安全检查](docs/security.md)与平台验收。

原有本机试用入口 `npm run online` 在没有指定企业 schema 时仅供旧接口验证。新部署从[生产入口](docs/online-production.md)开始。

## 记账示例

以两张期初为零的存料卡为例。向甲金行采购 100 克金料，单价 800 元/克，随后将其中 30 克转存到乙金行。

| 操作 | 甲金行结存 | 乙金行结存 | 全账净结存 |
| --- | ---: | ---: | ---: |
| 采购入库 | 100 克 | 0 克 | 100 克 |
| 甲转存至乙 | 70 克 | 30 克 | 100 克 |

一次转存只生成一张单据，两张卡引用同一单号。采购款 80,000 元可以分次登记，每笔付款都能单独附凭证。作废后，原单和凭证保留，结存与待收待付重新计算。

<p align="center">
  <a href="docs/android/gold-purchase.png"><img src="docs/android/gold-purchase.png" width="30%" alt="采购 100 克，按单价计算总金额"></a>
  <a href="docs/android/gold-transfer.png"><img src="docs/android/gold-transfer.png" width="30%" alt="从甲金行转存 30 克至乙金行"></a>
  <a href="docs/android/gold-balance.png"><img src="docs/android/gold-balance.png" width="30%" alt="转存后两张卡分别结存 70 克和 30 克"></a>
</p>

上图为 Android 14 模拟器上的单机版 0.2.3，使用虚构数据。当前版本还支持销售、自用、往来对账和[导出 Excel 或 CSV](docs/platform.md#导出流水)。

## 构建客户端

| 目标 | 命令 | 构建环境 |
| --- | --- | --- |
| Android 单机调试包 | `bash scripts/android-debug.sh` | JDK 21、Android SDK 36 |
| Android 单机发布前检查 | `bash scripts/android-release-check.sh` | 先执行 `npm ci`，另需 Android Build Tools 与 unzip，生成未签名包 |
| Android 原生联网版 | `npm run android:online`，调试用 `npm run android:online:debug` | JDK 17 或 21、Android SDK 36。正式配置产物未签名 |
| iOS 原生工程 | `npm run ios:online`，完整验收 `npm run ios:online:check` | Mac 和完整 Xcode，工程使用 SwiftUI |
| macOS 原生通用包 | `npm run macos:online` | Mac、Swift、macOS SDK。Intel 和 Apple 芯片共用一个包 |
| Windows 原生联网版 | `npm run windows:online` | .NET 10 SDK，生成 x64、ARM64 自包含 WPF 程序 |
| 联网源码、部署和独立 iOS 工程 | `npm run package:online` | Node.js 24，使用已核对的文件清单 |
| 本地综合验收包 | `npm run package:rc` | 先在同一份源码上完成三个原生二进制构建，iOS 提供独立源码 |

Android 单机调试包生成在 `android/app/build/outputs/apk/debug/`。联网原生构建位于 `dist/native/`，验收包和校验文件位于 `dist/`。可查看[单机版构建](.github/workflows/mobile.yml)及[联网版回归](.github/workflows/online.yml)。联网工作流只检查，不发布。

## 参与开发

欢迎通过 [Issues](https://github.com/grootgordon/GoldLedger/issues) 报告问题或提交 Pull Request。反馈时请注明版本、运行平台、复现步骤、预期结果和实际结果。请使用虚构数据，不要上传真实账本、凭证、密钥或含个人信息的日志。

提交前请阅读[协作指南](AGENTS.md)，并在仓库根目录运行以下检查。

```sh
npm run build
npm test
npm run privacy
```

修改联网服务时，请另用专用测试库运行 `npm run test:postgres`。测试会创建并清理独立的 PostgreSQL schema。移动端改动请注明[验证设备与测试范围](docs/android/TESTING.md)。

账本按整数毫克和整数分记录重量与金额。相关实现见[单机存储](src/storage.mjs)、[联网记账与事务](server/ledger.mjs)、[认证与会话](server/online.mjs)及[回归测试](tests/)。

## 许可证

GoldLedger 采用 [GNU AGPL 第 3 版](LICENSE)（`AGPL-3.0-only`）。第三方依赖遵循[各自的许可证](licenses/)。
