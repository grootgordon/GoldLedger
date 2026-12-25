# 黄金账户 · GoldLedger

**给珠宝店老板用的离线黄金账本。** 每家供应商一张卡，打开就能看见黄金存在哪家、各有多少克。

向甲金行买了 **100 克**，每克 **800 元**，再转 **30 克** 到乙金行。填好克重和单价，账本就算出 **80,000 元**。转存只记一笔，甲金行剩 **70 克**，乙金行有 **30 克**，合计仍是 **100 克**。

<p align="center">
  <a href="docs/android/gold-purchase.png"><img src="docs/android/gold-purchase.png" width="260" alt="记采购，输入克重和单价，自动算出 80,000 元"></a>
  <a href="docs/android/gold-transfer.png"><img src="docs/android/gold-transfer.png" width="260" alt="记转存，从甲金行转 30 克到乙金行"></a>
  <a href="docs/android/gold-balance.png"><img src="docs/android/gold-balance.png" width="260" alt="核对结存，甲金行 70 克，乙金行 30 克，合计 100 克"></a>
</p>

*Android 版界面预览，使用模拟数据和触屏模拟。点图片可放大。*

[试记一笔](#试记一笔) · [构建 Android 版](#构建-android-版) · [隐私说明](PRIVACY.md) · [更新记录](CHANGELOG.md) · [AGPL-3.0](LICENSE)

## 试记一笔

安装后，打开「设置」，开启「显示示例账本」，回到首页切换到「示例账本」。里面有四家虚构的供应商，可以先点开一张卡，看看每笔黄金的来去。示例账本重启后会重置。

想从零开始，跟着上面的例子试一次。请使用空白的本机测试账本。

1. 点「添加第一家供应商」，填 **甲金行**。点「记采购」，输入 **100** 和 **800**，核对总金额后保存。
2. 点「转存这笔黄金」，添加 **乙金行**。这时已经带入了刚买的 100 克，把转存克重改成 **30**，核对两家结存后保存。
3. 回到总览，点开任意一家都能查到这笔转存。两边共用一个单号，查账时不用再找另一张单。

如果这笔采购分两次付款，可以在同一张采购单里分次登记。第二次打开时，账本会填好剩余金额。每笔付款都能单独附回单。

> **试用提醒**　当前为 Android 0.2.3 试用版。应用只记账，不执行付款或调料。无需注册，可断网使用。账本和备份均未单独加密，请用虚构资料试用。卸载或换机前，先从「账本管理」导出完整备份。

## 构建 Android 版

支持 Android 7.0 及以上。当前优先维护 Android，iOS 尚未接入完整备份和恢复。

准备 Node.js 24、JDK 21、Android SDK Platform 36 和 Build Tools，设置 `ANDROID_HOME`，或使用 Android Studio 生成的 `android/local.properties`。

```bash
git clone https://github.com/grootgordon/GoldLedger.git
cd GoldLedger
bash scripts/android-debug.sh
```

脚本会安装依赖、运行测试、同步 Capacitor 并构建调试包。产物在 `android/app/build/outputs/apk/debug/app-debug.apk`。连接测试手机后可执行 `adb install -r android/app/build/outputs/apk/debug/app-debug.apk`。

也可以 Fork 后，在自己的仓库里打开 [Actions](https://github.com/grootgordon/GoldLedger/actions/workflows/mobile.yml)，手动运行 **Offline ledger builds**，在该次运行的 Artifacts 里下载 `Android-debug`。调试包的应用 ID 是 `com.example.goldledger.testv2`。覆盖安装需要相同签名，签名不符时请保留旧应用并先备份。

## 参与开发

GoldLedger is an offline Android ledger for jewelry stores. Track gold by weight across suppliers, record partial payments, and reconcile balances without a server.

| 想了解什么 | 从这里读起 |
| --- | --- |
| 克重、计价和转存 | [记账表单](src/entry14.js) · [结存与对账](src/views15.js) |
| 供应商卡片、改名与停用 | [供应商管理](src/tags15.js) |
| SQLite、原图与备份恢复 | [本机存储](src/storage.mjs) · [Android 备份插件](android/app/src/main/java/com/example/goldledger/GoldBackupPlugin.java) |
| 小屏输入、返回键和大字号 | [操作设计](docs/android/README.md) · [真机验收](docs/android/TESTING.md) |

修改后运行 `npm test`。欢迎[提交反馈](https://github.com/grootgordon/GoldLedger/issues)，尤其是单手操作时需要来回滚动、重复输入或容易看错方向的地方。请写明手机型号、系统字号和复现步骤，只用虚构资料演示。

项目采用 [GNU AGPL v3.0](LICENSE)（`AGPL-3.0-only`）。[第三方依赖](licenses/)保留各自的许可证。
