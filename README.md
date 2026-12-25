# 黄金账户 · GoldLedger

**金料进销存账本。** 每家公司或个人只建一个往来档案，同一对象可以买入、卖出。按往来方查待收和待付，按存料卡查金料去向。

向甲金行买 **100 克**，每克 **800 元**，账本自动算出 **80,000 元**。再转 **30 克** 到乙金行，只记一笔，两家结存一起更新。甲金行剩 **70 克**，乙金行有 **30 克**，合计仍是 **100 克**。

Android 默认离线，电脑和手机浏览器也能记账。可选自部署服务提供加密云备份、公告和参考金价。各设备独立记账，跨端通过备份迁移。联网版本支持邀请码开通，店主主动上传后可在新机恢复。[产品与运营方案](docs/product.md)

**本机试用**　使用 Node.js 24 运行 `npm ci` 和 `npm start`，打开 [网页版](http://127.0.0.1:8787/)。[试记、迁移和控制台部署指南](docs/platform.md) · [开源隐私铁律](AGENTS.md)

<p align="center">
  <a href="docs/android/gold-purchase.png"><img src="docs/android/gold-purchase.png" width="260" alt="记采购，输入克重和单价，自动算出 80,000 元"></a>
  <a href="docs/android/gold-transfer.png"><img src="docs/android/gold-transfer.png" width="260" alt="记转存，从甲金行转 30 克到乙金行"></a>
  <a href="docs/android/gold-balance.png"><img src="docs/android/gold-balance.png" width="260" alt="核对结存，甲金行 70 克，乙金行 30 克，合计 100 克"></a>
</p>

*0.2.3 版 Android 14 模拟器截图，使用虚构账本。点图可放大。* [查看小屏键盘和记账细节](docs/android/README.md)

[试记一笔](#试记一笔) · [构建 Android 版](#构建-android-版) · [隐私说明](PRIVACY.md) · [更新记录](CHANGELOG.md) · [AGPL-3.0](LICENSE)

## 试记一笔

安装后，打开「设置」，开启「显示示例账本」，回到首页切换到「示例账本」。里面有四家虚构的往来方，可以先点开一张卡，看看每笔黄金的来去。示例账本重启后会重置。

想从零开始，跟着上面的例子试一次。请使用空白的本机测试账本。

1. 点「添加第一张存料卡」，填 **甲金行**，选择「公司」。点「记采购」，输入 **100** 和 **800**，核对总金额后保存。
2. 点「转存这笔黄金」，添加 **乙金行**。这时已经带入了刚买的 100 克，把转存克重改成 **30**，核对两家结存后保存。
3. 回到总览，点开任意一家都能查到这笔转存。两边共用一个单号，查账时不用再找另一张单。
4. 从乙金行「记销售」，买方仍选 **甲金行**，卖 5 克，单价 820 元。点「登记收款」记 3,000 元。「往来方」中可见甲金行待收 1,100 元。未登记采购付款时，待付仍为 80,000 元。
5. 再从乙金行记 2 克「自用」，选用途。「进销存汇总」显示期末 93 克，销售额 4,100 元。销售和自用均已扣料，无需再记取出。

向个人回收时，可以先在首页建立本店库存卡。记采购选择这张卡，在卖方栏新建个人档案。以后再卖给对方，直接从「往来方」打开同一档案，点「卖料给对方」。

想把本店库存放在第一张，可以在首页长按卡片拖到第一位，松手自动保存。也可以点「排序」，在本店库存旁点「置顶」，再点「保存顺序」。

如果这笔采购分两次付款，可以在同一张采购单里分次登记。第二次打开时，账本会填好剩余金额。每笔付款都能单独附回单。

要给对方发对账表，点「往来方」→ 对方名称 →「导出该方流水」。首页「全账流水」旁的「导出流水」可导出全账，也可多选公司和个人，每家生成一份独立文件。默认用 Excel，也可选 CSV。Excel 可勾选「附带凭证图片」，在核对页排除无关截图，再导出。点击表中图号可跳转到「凭证图片」工作表。[导出范围与日期说明](docs/platform.md#导出流水)

> **试用提醒**　当前为 0.5.4 试用版。应用只记账，不执行付款或调料。本机账本无需注册。本机数据和导出文件未单独加密，请用虚构资料试用。卸载或换机前，先从「账本管理」导出备份。

## 构建 Android 版

支持 Android 7.0 及以上。当前优先维护 Android 和 Web，iOS 尚未完成真机验收。

准备 Node.js 24、JDK 21、Android SDK Platform 36 和 Build Tools，设置 `ANDROID_HOME`，或使用 Android Studio 生成的 `android/local.properties`。

```bash
git clone https://github.com/grootgordon/GoldLedger.git
cd GoldLedger
bash scripts/android-debug.sh
```

脚本会安装依赖、运行测试、同步 Capacitor 并构建调试包。产物在 `android/app/build/outputs/apk/debug/app-debug.apk`。连接测试手机后可执行 `adb install -r android/app/build/outputs/apk/debug/app-debug.apk`。

也可以 Fork 后，在自己的仓库里打开 Actions，手动运行 [Offline ledger builds](.github/workflows/mobile.yml)，在该次运行的 Artifacts 里下载 `Android-debug`。调试包的应用 ID 是 `com.example.goldledger.testv2`。覆盖安装需要相同签名，签名不符时请保留旧应用并先备份。

## 参与开发

GoldLedger is a local-first Android and web ledger for jewelry stores. Track gold by storage location, buy from and sell to the same counterparty, reconcile balances and optionally back up encrypted snapshots to a self-hosted service.

| 想了解什么 | 从这里读起 |
| --- | --- |
| 克重、计价和转存 | [记账表单](src/entry14.js) · [结存与对账](src/views15.js) |
| 往来档案、买卖与存料 | [往来方及收付汇总](src/parties.js) · [存料卡管理](src/tags15.js) |
| SQLite、原图与备份恢复 | [本机存储](src/storage.mjs) · [Android 备份插件](android/app/src/main/java/com/example/goldledger/GoldBackupPlugin.java) |
| 小屏输入、返回键和大字号 | [操作设计](docs/android/README.md) · [真机验收](docs/android/TESTING.md) |

修改后运行 `npm run privacy`、`npm test` 和 `npm run build`。欢迎[提交反馈](https://github.com/grootgordon/GoldLedger/issues)，尤其是单手操作时需要来回滚动、重复输入或容易看错方向的地方。请写明手机型号、系统字号和复现步骤，只用虚构资料演示。

项目采用 [GNU AGPL v3.0](LICENSE)（`AGPL-3.0-only`）。[第三方依赖](licenses/)保留各自的许可证。
