# 黄金账户 Android 联网版

这是独立的 Java 和 Material 3 应用。最低 Android 8.0（API 26），编译和目标 API 36。正式标识为 `org.goldledger.nativeapp`，调试包另加 `.debug`。APK 不含按处理器区分的本机库。具体机型和系统版本的实测情况见 [GL-009](../../docs/tasks/GL-009.md)。

原来的单机包与联网容器保持各自的应用标识和数据。安装本包不会读取、上传或替换旧账本。联网版没有脱机写入队列。

## 使用

1. 先核对账本地址。已有账号可选择「用账号密码」。添加其他设备时，管理账本的人可在「我的 → 添加设备」生成加入码。新设备默认显示「用加入码」，按顺序填 10 位数字，开头的零也要填。加入码 5 分钟内有效，只能用一次。
2. 空账先添加存料卡。放在自己这里的料选「本店库存」。放在对方那里的料选「对方存料」。期初需在第一张流水前核对。
3. 从「记一笔」选业务。重量填克，单价填元每克，总额和收付款填元。点「填入当前结存」后，如果更换扣料卡、调换转存方向，或其他人改了这张卡的结存，自动带入的重量会清空。手填的重量会保留。按「核对这一笔」后仍可返回修改。只有确认后才送交服务端。
4. 收到单号后可以查看原单、登记实际收付款或补充凭证。分次收付只填这一次的金额。确实结清才点「填入剩余」。若这期间有人改过该单的收付款，继续时要重新填写自动带入的余额。
5. 账本更新时先核对变化。断网时先保留当前页面，恢复后检查结果。保存等待较久时可以点「先核对结果」。显示「结果待确认」时，先查回执，不要另开一张相同的单。仍未查到时，可以选「核对并停止这次保存」。若已经记入，会显示原单。
6. 进销存汇总按业务期间核对。管理账本的人和有权限的旧账号可导出 CSV。文件未经加密，请在系统文件选择器中选受控位置。退出登录无法收回已导出的文件。

默认确认就入账。管理人在「我的 → 审核与复核 → 成员记账方式」可单独开启事后复核或审核后记账。事后复核只核对已经入账的一笔。「已送审，尚未入账」时，自己可以在「我的提交」查进度或撤回。审核收付款先看原单号、收付对象和通过后余款，收付不改变克重。扣料后如果会欠料，请先核对。看到超额或原单有变化时，先看原单，再决定驳回或撤回。详见[使用说明](../../docs/native-experience.md#谁可以记哪一步才入账)。

## 实现边界

- 登录页和「我的」均有「文字大小」。选择跟随系统、125%、150% 或 200%。应用内档位是下限，系统更大时仍跟随系统。显示偏好与身份分开。文字单位仍用 sp，Android 14 及以上须在真机复核[非线性字体缩放](https://developer.android.com/about/versions/14/features#non-linear-font-scaling)，勿按字号倍数推算实际高度。
- 界面用 AndroidX Activity、Material Toolbar、底部导航、选择面板、原生编辑框和 RecyclerView。标准中文显示用 Material 日期和时间选择器。窄屏、大字、低窗口或系统日历语言不同的设备使用可滚动的中文对话框和 Android Spinner，避免固定日历格裁掉数字。取消、退回和切换应用均不提交选择。
- 账务表单要同时呈现单据、收付和不同存料卡的前后结存，因此以可滚动原生视图组合控件。所有写入共用 `Draft` 的整数试算和 `Submissions` 的提交与回执处理。最终金额、权限、单号和版本以[服务端协议](../../docs/native-api.md)为准。
- 选择凭证使用 [Android 系统照片选择器](https://developer.android.com/training/data-storage/shared/photo-picker) 或其系统文档回退。只读取已选内容，无需图库或广泛存储权限。预览按屏幕采样，发送保留原字节。上传前检查照片内容和拍摄信息。导出使用[系统创建文档操作](https://developer.android.com/training/data-storage/shared/documents-files)，同一版本的分页全部齐备后再选择位置并复核权限。
- 按需读取原图时优先走字节接口，核对 MIME、单图 10 MiB 限制与原单所记数据地址长度。只有字节接口返回 404 才回退到旧接口。下载完成和从后台返回时，需要重新核对身份和权限才能展示账本原图。预览只解码至适合设备显示的尺寸。旧图超过 32768 像素单边或 1.28 亿总像素时提示换设备核对。
- 个人设备可开启「在这台设备上保持登录」。只有地址、登录令牌和未决操作的标识及提交版本会放入 Android Keystore 密钥保护的无备份记录。登录口令、加入码、账务和草稿不写入本地数据库。安全记录无法写入时阻止提交并说明原因。
- 共用设备请关闭「在这台设备上保持登录」。旋转和切换应用时保留本次会话。进程结束后无法自动核对，离开前先查明保存结果并在「我的」退出登录。
- 正式版关闭调试、明文连接、备份和系统截图。调试版仅为本机回环放行 HTTP。切换目的地址会清空已填密码和加入码。地址不接受路径、用户信息、查询、片段或重定向。

## 构建和验包

在仓库根目录执行。需要 JDK 17 或 21、Android SDK Platform 36、Build Tools 35.0.0 或兼容版本、Bash、unzip。设置 `JAVA_HOME` 和 `ANDROID_HOME`。默认复用仓库内 Gradle 8.14.3 包装器，工程入口独立。首次构建需可解析 Gradle、Google Maven 和 Maven Central 依赖。已有完整缓存时可设置 `GOLD_ANDROID_OFFLINE=1`，也可用 `GOLD_ANDROID_GRADLE_BIN` 指向经核对的同版 Gradle 可执行文件。

```bash
unset GOLD_SERVICE_ORIGIN
bash native/android/build.sh test
bash native/android/build.sh debug
bash native/android/build.sh release
```

公开包保持地址为空。独立内部构建可设置 `GOLD_SERVICE_ORIGIN=https://ledger.example.org` 预填可修改的可信地址，非默认端口可显式指定。不要带斜杠、路径、凭据、参数或片段。预填内容会进入 APK。

| 产物 | 使用范围 |
| --- | --- |
| `dist/native/android/GoldLedger-Android-native-debug.apk` | 独立调试安装，限合成账本 |
| `dist/native/android/GoldLedger-Android-native-unsigned.apk` | 已压缩和对齐的未签名候选，不能直接分发或安装 |

构建脚本检查应用标识、目标版本、权限、网络配置、备份、资源、许可证、[APK 对齐](https://developer.android.com/tools/zipalign) 与签名状态。正式签名由发布负责人在受控环境用 [apksigner](https://developer.android.com/tools/apksigner) 完成。完成后运行 `bash native/android/verify-apk.sh signed "$SIGNED_APK"`，另行核对签名证书与授权指纹、版本号递增和真机安装升级。签名材料、安装包和构建日志不得入仓。

## 隔离回归

仪器测试只可在自建的空白模拟器（API 29 以上）和临时 PostgreSQL 测试库执行。测试会写入合成流水、重置调试包的测试会话、生成或撤销受邀设备。`accessRecovery` 会修改临时服务生成的账号密码。不要连接实际账本、日常使用的模拟器或真机。将 `GOLD_ANDROID_EMULATOR` 设为该专用模拟器的序列号。需 Node.js、Android Platform Tools 和可用的 `adb reverse`。

先按[联网说明](../../docs/online.md)准备服务端依赖并执行 `npm run build:server`。配置专用测试库的 `PGHOST`、`PGUSER`、`PGDATABASE` 和按需凭据，清除 `PGOPTIONS` 和 `GOLD_DATABASE_URL`。在单独终端启动临时服务。将 `GOLD_ANDROID_FIXTURE` 设为仓库外独立私有临时目录下的文件名（如 `fixture.json`），在两个终端中使用同一绝对路径。目录应只允许当前用户访问。

```bash
GOLD_PG_TEST=1 node tests/native-fixture.cjs --port=19781 --out="$GOLD_ANDROID_FIXTURE"
```

另一个终端运行下列步骤。测试入口只接受回环地址。一次性登录信息通过标准输入送入调试包私有缓存，测试开始即删除。不要输出夹具内容。

```bash
unset GOLD_SERVICE_ORIGIN
export GOLD_ANDROID_TEST=1
bash native/android/build.sh device
GOLD_ANDROID_CASE=dailyBook bash native/android/test-device.sh --built
GOLD_ANDROID_CASE=collaboration bash native/android/test-device.sh --built
GOLD_ANDROID_CASE=access bash native/android/test-device.sh --built
GOLD_ANDROID_CASE=photosAndExport bash native/android/test-device.sh --built
node native/android/test-relay.mjs --built
GOLD_ANDROID_CASE=imageDraft node native/android/test-relay.mjs --built
GOLD_ANDROID_CASE=imageTransport node native/android/test-relay.mjs --built
GOLD_ANDROID_CASE=slowSave node native/android/test-relay.mjs --built
GOLD_ANDROID_CASE=foregroundGate node native/android/test-relay.mjs --built
GOLD_ANDROID_CASE=revokedContent node native/android/test-relay.mjs --built
```

| 测试名 | 主要覆盖 |
| --- | --- |
| `dailyBook` | 从空账建卡到七类录入、收付、作废、汇总和筛选。每次从空库开始 |
| `collaboration` | 另一 API 会话更新、编辑保留、显式再核对、后台重开 |
| `access` | 原生授权、一次兑换、撤销和只读界面 |
| `guestTransitions` | 在同一设备切换管理、只读、记账身份。验证退回、外部撤销、重启、筛选条件和界面权限 |
| `accessRecovery` | 使用新的空库，验证切换地址、取消和补发加入码、改密、失效和重新登录 |
| `revokedPayments` | 使用新的空库，核对登记收付款期间撤销设备、旋转、切后台和清除草稿 |
| `photosAndExport` | 模拟系统选择器返回与取消，真实 ContentResolver、PNG、服务原图回读、作废后查图和 CSV |
| `uncertain` | 仅从测试中继启动。覆盖回包丢失、延迟到达、明确重试再被拒绝、核对并停止、受损回执、摘要失败、权限变化和会话失效 |
| `slowSave` | 仅从测试中继启动。保存中返回与旋转，长时间等待后按原操作查单，迟到回包不干扰用户 |
| `restoreCancel` | 仅从测试中继启动。模拟带回执重启、延迟概要、系统返回、确认继续保留以及重新连接，只核对原单且不重发 |
| `foregroundGate` | 仅从测试中继启动。编辑期间切后台，断网返回先遮挡。取消退出、重新授权后恢复草稿，撤销后迟到的授权无法恢复账本，也不自动提交 |
| `revokedContent` | 仅从测试中继启动。原图传输途中、原图退后台、保存已提交但还未收到结果时，管理者撤销设备 |
| `queryRecovery` | 仅从测试中继启动，使用新的空库。核对取消慢查询后打开旧结果、重新查询和清除筛选。比对 CSV 分页与整页结果，拒绝缺页、重复页和版本变化 |
| `imageDraft` | 仅从测试中继启动。无效、超限照片、选图后断网、恢复时不自动写入、取消慢速读取 |
| `imageTransport` | 仅从测试中继启动。核对原图字节、分块、仅 404 回退以及类型、长度与权限错误 |
| `vaultRecovery` | Android 11 以上。验证安全会话中断恢复、损坏记录重新登录、无法记录核对标识时阻止写入 |
| `paymentSafety` | 使用另一份空库。核对分次付款、其他人更新、管理账本权限、转账说明、多付筛选和所有存料卡停用后查账 |
| `saleConflict` | 使用新的空库，验证未定价直送、分次收款、旧余额和他人作废后的拦截 |
| `transferConflict` | 使用新的空库，验证换向、自动填重、另一端取料、背景恢复、备注选区、转入卡停用和改选 |
| `softKeyboard` | 仅专用空白模拟器，启用显示屏幕键盘。保持软键盘输入 5.010 克，另一身份更新后检查选区、输入行、返回键和备注 |
| `fontChoice` | 在专用模拟器分别用系统默认和两倍字号，取消选择、改为大字、核对输入、重开和恢复系统字号 |
| `largeControls` | 先将专用模拟器字号设为至少 140%。验证日期、闰日、取消、切换前后台和时间 |
| `sharedDevice` | 关闭保持登录、切换登录方式、旋转、提交、关闭并重开，检查本地无会话、服务端只记一笔 |
| `findParty` | 在两倍字号的窄屏和矮窗各用一个空库，添加 9 名合成往来方，检验搜索、选中及取消后草稿与原选择不变 |
| `readingScale` | 使用新的空库，验证长名称、大额、负数、特殊显示设置和语义标签 |
| `jointJourney` | 使用另一份空库，按[走查清单](../../docs/native-checklist.md)的 L1 至 L10 数值核对第二身份、收付、作废、原图、旧页和查单 |
| `readingPosition` | 使用新的空库或计时后的隔离库，核对阅读位置、第二页原单、远端作废和清除筛选 |
| `performance` | 使用新的空库，测量首次可见反馈、服务确认、汇总更新、跨会话更新、热启动和列表滚动 |
| `volumePerformance` | 使用专门的 10 万笔隔离服务，实际 Android 控件配合另一记账身份，另有 18 个后台会话。测量过程见下文 |
| `scrolling` | 使用新的空库或计时后的隔离库，单独复查列表滚动 |

需要空库的项目必须分别重启夹具服务，确保使用新建的临时 schema。测试中继项目以外的项目均按 `dailyBook` 的方式替换 `GOLD_ANDROID_CASE`。每轮结束停止临时服务，核查临时 schema 和夹具已清理，关闭专用模拟器。程序回归只能证明已覆盖场景。真机、TalkBack、不同文件提供程序和人员独立试用需要分别记录。

### 大账本与启动计时

[本轮模拟器计时结果](PERFORMANCE.md)包括两种启动状态、跨身份更新、记账、检索、帧时间和核账结论。

停止前一轮服务。准备只用于测试的 PostgreSQL 集群，显式指定 `PGHOST`、`PGUSER`、`PGDATABASE`，该测试身份应有创建角色和数据库的权限。清除 `GOLD_DATABASE_URL`、`GOLD_MIGRATION_URL` 和 `PGOPTIONS`。负载夹具会创建、填充并删除临时数据库和角色。禁止连接正式集群。沿用上文的私有夹具路径和专用模拟器。

```bash
GOLD_PG_CLUSTER_TEST=1 GOLD_LOAD_ROWS=100000 GOLD_LOAD_USERS=20 \
  node tests/native-volume.cjs --port=19781 --out="$GOLD_ANDROID_FIXTURE"
```

等待 `ready` 后另开终端运行下列命令。完成后回到原终端按 Ctrl+C，等待后台读取结束、核账通过和临时对象清理完毕。

```bash
GOLD_ANDROID_TEST=1 GOLD_ANDROID_CASE=volumePerformance GOLD_ANDROID_STARTUP=1 \
  bash native/android/test-device.sh --built
```

可在空库执行 `GOLD_ANDROID_CASE=startup` 做 3 次普通启动冒烟。上述 `GOLD_ANDROID_STARTUP=1` 在大账本测试进程之外加做 20 次普通启动。脚本仅针对专用回环模拟器，在系统日志中匹配本应用的首帧和完整绘制时间，核对首页“记一笔”可用。登录或核对未完成、缺失计时记录、看不到主操作时均应失败。

预热后先在首页、编辑页交替测量另一记账身份发起写入到新版本首次绘制。计时开始于发送请求前，包含服务处理时间。Android 本机无图提交从真实点击事件注入算起，分别记录按压或等待反馈、回执、最新结存的首次 `onDraw`。20 次进程内重开与 20 次新进程启动均沿用有效的安全会话，新进程样本包含仪器测试初始化和额外的安全记录检查。滚动使用系统 `FrameMetrics`，分开记录界面、等待、渲染、总耗时与超预算帧。输出为毫秒，列出样本量、均值、P50、P95、P99、最大值。尽早发现的失败会中止该轮，不能当作通过的计时样本。
