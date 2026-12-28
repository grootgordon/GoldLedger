# 黄金账户联网版 · iPhone 和 iPad

候选版本 1.0.0-rc.2，构建号 2。这份源码包包含独立的 Xcode 工程、应用资源、许可证和登录界面测试。系统目标为 iOS 15.0 起。应用标识为 `org.goldledger.online.native.ios`。没有预置服务地址、账号、证书或签名材料。

## 在 Xcode 打开

1. 解压后打开 `GoldLedgerOnline.xcodeproj`，选择共享方案 `GoldLedgerOnline` 和一个新建的空白模拟器。小屏 iPhone 与 iPad 分别验证。
2. 运行 Product → Test。独立 XCUITest 验证横屏 200% 字号下的空地址纠错、加入码的前导 0，以及更换地址和登录方式时清除旧输入。测试仅用不完整的合成输入。
3. 运行 Product → Run。在隔离的 HTTPS 测试站点手工核对登录、建卡、七类记账、网络中断与恢复、凭证、撤销登录和双端同步。管理人可在「我的 → 添加设备」生成一次有效的加入码。用合成测试资料。
4. 发布时由授权人员核对服务端证书、签名、钥匙串权限、隐私申报和真机验收。项目包用于继续构建验收。无签名设备文件无法直接分发。

## 命令行编译

在解压后的工程根目录、完整 Xcode 和对应系统 SDK 环境运行。

```sh
xcodebuild -project GoldLedgerOnline.xcodeproj -scheme GoldLedgerOnline \
  -configuration Release -destination 'generic/platform=iOS Simulator' \
  CODE_SIGNING_ALLOWED=NO build
xcodebuild -project GoldLedgerOnline.xcodeproj -scheme GoldLedgerOnline \
  -configuration Release -destination 'generic/platform=iOS' \
  CODE_SIGNING_ALLOWED=NO build
```

默认仅接受 HTTPS 账本站点。采用可撤销会话，登录状态选择由本机决定。切换服务前先核对所有待确认的结果，在「我的」退出。不要把真实站点、口令、加入码、原账或测试记录放入工程和公开附件。
