# 原生联网客户端协作契约

配合 [界面约束](adr/0008-native.md)、[回执](adr/0006-receipts.md)、[分页](adr/0007-summary.md)。身份授权、停止和汇总遵守 [0009](adr/0009-access.md)、[0010](adr/0010-stop-pending.md)、[0011](adr/0011-totals.md)，终端发布结论见[验收记录](online-acceptance.md)。各端以 HTTPS 站点根地址为服务，禁止跳转、保留路径或携带用户信息。调试仅允许本机回环 HTTP。请求体为 JSON，令牌只进 Authorization 的 Bearer 字段，不进日志、链接和用户提示。所有示例均为虚构。

## 登录与加入

- `POST /api/login` 发送 `{username,password,device}`，成功返回 `{token}`。device 可省略，只发平台名 Android、iOS、macOS、Windows 或 Web。不要取机器名。会话最长 30 天。用户开启保持登录时启用安全存储，退出调用 `POST /api/logout`，无论联网状态如何都清除本机会话。
- [原生设备的登录选择](adr/0020-device-session.md)不改变会话有效期和权限。保持登录时，保护操作标识失败须在发出新写请求前停下。主动关闭时只在本次进程保留身份和未决标识，重启不会自动补录。
- `POST /api/join` 发送 `{code,device}`。code 为 10 位数字字符串，可有前导 0，界面可分组显示，提交去空格。成功返回 `{token}`。登录页将「用加入码」与「用账号密码」分开。加入不需另设密码。
- `GET /api/ledger/summary` 原字段外增加 `paired`（是否由加入码授权）、`role`，`dueIn`（待收，分）、`dueOut`（待付，分）、`unpriced`（未定价笔数）、`overpaid`（多付，分）。金额统计适用于全账，只列有效单。缺字段不显示推算值。role 可为 owner（管理账本）、editor（记账）、viewer（只读）、legacy（旧账号）。只有 owner、legacy 可以改期初和作废，只有 owner 可以邀请。editor 允许新增存料卡与往来方，期初必须为零，不能修改已有档案。viewer 只查询，无原图、写入或导出操作。服务端复核。当前企业端按[明确权限](adr/0019-explicit-grants.md)检查非空用户名、角色和布尔 `paired`。受邀只允许 editor、viewer。此前账号经迁移后由服务端返回明确的 legacy 和 paired=false。字段不全先核实服务版本，不在应用端推断旧权限。
- 我的 → 添加设备。owner 登录后 `POST /api/invitations` 发送 `{username,role}`，username 为给新成员或设备起的独立名称（1 至 48 个字母、汉字、数字或 -_.），role 为 editor 或 viewer，默认 viewer。返回 `{code,expires}`，5 分钟一次有效，不持久化，不自动复制、分享。重名 409，已过期或无效 401，尝试过多 429。已有同名、同权限的受邀身份，明确确认「重新授权，加入后原设备将退出」再带 renew: true 生成新码。已停用、角色不符或正式密码账号均拒绝。可用 `POST /api/invitations/cancel` 发送 `{code}` 取消尚未使用的码。
- 我的 → 已登录设备。`GET /api/devices` 返回 `{devices:[{id,username,role,device,current,created,expires}]}`，id 数字，时间均为 UTC ISO 8601 字符串。普通账号仅自己的设备，owner 可看其他成员。撤销需确认后 `POST /api/devices/revoke` 发送 `{id}`，成功 `{ok:true}`。当前设备走退出。禁止撤销其他 owner 账号。
- 可用 `POST /api/password` 发送 `{password,nextPassword}` 修改自己的密码，成功返回 `{ok:true}`，所有本账号设备都需重新登录。加入码创建的独立身份仅用加入码。

## 流水与更新

- 前台正常每 1.05 至 1.28 秒检查 `GET /api/revision` 的 revision，按传输时间调整，定时检查结束后至少间隔 450 毫秒。网络异常指数退避加随机抖动，最长约 30 秒，恢复前台立即检查。每个会话同时只发起一轮常规定时同步，手动检查和私密内容的展示核对独立处理。丢弃迟到回调。正在编辑时保留草稿和附件。只在涉及的卡、原单或权限改变时要求重新核对。401 撤销本机登录。服务端恢复后所有会话失效。
- [条件读](adr/0018-foreground-sync.md)使用可选请求头 `GoldLedger-Revision`，值为本机已核对的版本号（0 至 2147483647，无前导零）。不带该头时仅返回 `{revision}`。带该头且版本相同默认只返回版本号（工作状态变化见下文），服务端版本更高时直接返回完整首页摘要，较低则为 409。旧服务和代理可能只提供版本号，若比本机更新必须再获取同版或更新的首页。摘要需核对登录身份、角色、版本、单据连续性与结存。首次登录直接取摘要。禁止跳过首页校验，以通知内容替换真实账本。
- 使用现有 `GET /api/ledger/page/{revision}/{before}/{limit}` 和 `GET /api/originals/{asset}`。可用 `GET /api/ledger/entry/{revision}/{i}` 返回 `{revision,row}`，i 为从 0 开始的流水序号。版本不符一律 409。
- `POST /api/search` 发送 `{revision,before,limit,q,t,card,from,to,status}`。除 revision 外均可省略。before 为排他的旧流水断点，首屏省略。limit 1 至 100，默认 50。q 为 1 至 64 字的单号、名称或备注片段，t、card 是整数类型及档案编号（从 0 开始），from、to 是含端点的业务日期，格式 YYYY-MM-DD。status 可为 valid、void、dueIn、dueOut、unpriced。返回 `{revision,rows,before}`，与旧页相同按登记序号升序，客户端新单在前时倒序展示，before 为 0 表示结束。不得按单页计算全账。
- 保持 `POST /api/ledger` 原有命令结构（见 server/ledger.mjs），新端要求 receipts 为 true。每次操作带独立 32 位小写十六进制随机 operationId。网络错误、5xx 等结果不明时先查 `GET /api/operations/{operationId}`，200 返回原结果，404 仍可能在途，410 需人工核对，绝不自动重发。手动重试仅原文和原 ID。403 无操作权限，409 先核对更新，413 分批补图，422 检查输入。可选请求头 `GoldLedger-Return: summary` 使带 ID 的新提交在原有结果顶层附加 `summary`，只用于更新界面。先独立核对原回执，再验证附页的身份、版本、每项结存与摘要契约。不匹配或未提供附页时按原流程重新取摘要。回执表、按 ID 核对和重放不保存该字段。确认过的版本不得倒退。

采购时仅在用户明确选择直送且卖方和收料卡不同时发送 `direct:true`，仅增加收料卡。登记收付时 `payment.by` 是可编辑的经办人简称（1 至 20 个 UTF-16 单元），登录身份另记在操作记录中。

采购银行转账（`row.t === 0` 且没有 `p.method`）的自由填写账户说明 `p.from`、`p.to` 仅供 owner、legacy 读取。editor、viewer 收到的历史记录省略这两个字段。该规则覆盖业务写入、分页、查询、原单、重放与核对。销售收款的 `p.to` 是收款方式，仍可显示。

## 独立提交

[ADR-0023](adr/0023-business-conditions.md) 的能力开关是首页 `objectWrites: true`。操作标识仍然必填。只对 `create`、`payment`、`void`、`attach` 发送 `scope`，省略 `revision`。同一请求一起传两种条件会被拒绝。旧服务、档案和期初维持原提交规则。

- `scope.names` 按原单或新增单的 `[a,b]` 顺序发送已核对的名称，同卡两次，销售再追加买方名称。新增时检验卡和往来方仍可用。转存另附 `scope.debit` 为转出卡原毫克数，取出、销售、兑换、自用为扣料卡原毫克数。存入、采购没有该字段。
- 操作原单同时发送 `reference` 及 `scope.changes` 为原单操作记录的条数。服务先检查原单和状态。销售收款先给出当前剩余再判定是否已变化。409 的 `issue` 可以为 `party`、`weight`、`changed`、`voided`、`remaining`，最后一种同时返回 `remaining` 整数分。只显示本地对应提示，保留草稿，不能自动改写条件补交。
- 全局序号仅供读取、回执核对和恢复。新回执含 `operationId`、`before:{revision,entries,balances}`。先核对操作标识、本次实际入账前的序号不早于已见账面、回执序号等于实际入账前序号加一，再按原单、动作、各卡变化核对。相同序号必须匹配本地快照。若显示的账本更新，不可用回执回退。原单和入账前依据不符时保留未决。新建单号由服务端分配。
- 旧客户端只给 `revision` 时沿用原来比较。既有门店切换前先完成未决处理，有新协议回执的库不要交给旧程序。

## 记账方式与申请

见 [ADR-0024](adr/0024-review-policy.md)。服务在管理人和记账成员的首页返回 `postingMode` 与 `workOpen`，两者随已核实的权限一起使用。管理人依旧直接记账。只有在用的记账成员才能被配置为其他方式。未声明能力的服务不展示工作流入口。已启用审核的成员不能用旧客户端绕过，提交前先升级所有相关终端。

- 条件读同时发送 `GoldLedger-Revision` 和 `GoldLedger-Work`，后者是上次核实的 `postingMode`、小数点和 `workOpen` 的 0 或 1，如 `approval.1`。该状态变化时即使同步序号相同也可以带回完整首页，仍验证角色和内容。标记只控制入口，管理人有未完成的审核或复核时首页提示，记账成员可以查看自己的处理记录。打开列表、主动刷新和作出决定后重新查询，不能仅凭相同序号判断没有新申请。
- 在 `create` 和 `payment` 的 `scope.mode` 中发送核对页的方式。未带时仅按 `direct` 匹配。改变方式后，服务端拒绝旧方式，保留草稿并提示用户核对。`direct` 直接入账，使用原回执，多一个 `documentNumber`。`review` 即时入账，原回执另含 `ticket:{number,mode:"review",state:"reviewing"}`。复核后的原入账回执保持不变，最近状态看处理记录。
- `approval` 提交成功后返回 `{operationId,revision,balances:[],ticket:{number,mode:"approval",state:"pending"}}`，其中 `revision` 为接收时的同步序号。必须校验原操作标识和方式。不得出现正式原单、`before`、目录、期初或更新附页。显示「已送审，尚未入账」和申请号，不替换结存，不能补图或跳往不存在的原单。已撤回或已驳回返回同样结构，状态为 `withdrawn` 或 `rejected`。通过后按原提交标识返回实际入账回执和 `approved`。这三种未入账状态与网络结果未知是不同情形。
- `GET /api/workflow/open/0` 查询待处理。`GET /api/workflow/history/0` 查询全部申请，包含未完成的。以 `next` 替换末尾 0 取更早一页，每页最多 40 项，按申请号降序。返回 `{mode,manager,members,items,next}`。只有管理人第一页有可设置的 `members:[{id,username,mode}]`。成员仅看本人申请。清单只含需审核或复核的单据，不含令牌、请求标识或图片。原单引用 `reference`、是否作废 `voided`、提交人 `member` 与时间 `submitted`、处理人 `by`、时间 `decided`、驳回原因 `reason` 对应同一申请。`w` 用毫克，`total` 和 `amount` 用分，`price` 为元每克。收付款显示收付日期、方式、经办人和对应原单，不给受限身份返回转账账户说明。
- 待审项可有[审核结果预估](adr/0025-decision-preview.md)。`afterDebit` 是通过后的扣料卡整数毫克，转存用 `names[0]`，取出、兑换、销售和自用用 `names[1]`。负数提示我方欠料。`afterDue` 是收付款生效后的原单余款，单位为分。正数表示待收或待付，零为收齐或付清，只有采购允许负数，表示多付。收付不影响克重。两个字段互斥，均不提供时不得补零。收款申请向 `names[2]` 收款，采购付款付给 `names[0]`，核对页和通过前均列出原单号。
- 流程仍为 `pending` 但当前不能批准时给出 `blocked`。`party` 表示档案有变，`weight` 表示扣料卡结存变化，`changed` 表示原单有变，`voided` 表示已作废，`member` 表示提交人当前不能记账，`remaining` 表示超出余款并附带同名的 `remaining` 整数分。此时没有通过后的数字，仅能驳回或本人撤回。列表是只读快照，写入请求不接收预估字段，通过前在同一事务重新检查。已作废不能批准或复核。各端遇到无法验证的返回值都停止展示可操作的申请。
- `POST /api/workflow` 每个动作另用独立 `operationId`。调整方式发送 `{operationId,action:"policy",member,mode,previous}`，`previous` 是管理员上次核实的方式。处理申请发送 `{operationId,action,number}`，`action` 可为 `approve`、`reject`、`withdraw`、`review`。只有 `reject` 额外要求 `reason`，去除首尾空白后 1 至 200 个 UTF-16 单元，不含控制字符。成功返回 `{ok:true}`。处理回应不明先重新获取清单，不能推断已批准。不自动重发。原标识和原内容重放不会二次批准。
- 只有管理员能调整方式、批准、驳回或复核他人申请。提交人仅能撤回自己的待审单。已入账只能按作废规则纠正。`409` 除上述账务原因外，`policy` 提示方式已调整，`member` 提示提交人权限已变化，`decided` 提示已处理，`duplicate` 提示先核对原操作。`403` 权限不足，`404` 无可见记录，不区分他人记录与不存在。出现超额收款或结存已变时，保持原申请待处理，驳回或撤回后经本人重新核对才能另行提交。

## 结果迟迟不能确认

仅当 `GET /api/operations/{id}` 返回 404，提示「还没查到保存结果」。先允许再次核对。用户明确点「核对并停止这次保存」时，`POST /api/operations/{id}/resolve` 发送 `{revision}`（提交时的原版本）。服务端与提交共用串行锁。已提交返回 `{state:"confirmed",result}`，其中 result 为原始回执或已送审结果。申请已受理时应核对当前状态，不能用停止保存代替撤回申请。未提交返回 `{state:"cancelled"}`，之后该 ID 永久不可提交，允许核对后重新记账。后续单查回执 409 表示已停止，410 仍需人工核对历史。处理超时、旧服务 404 等继续保留待核对状态，绝不自动重发。原生端安全会话可额外保存该 ID、原版本，不能存草稿或原图。停止动作不会作废已保存的账。

首次提交结果未明时，后续手动重试的拒绝不能否定首单已提交。核对时要比对版本、原单和实际变动，结果不完整保留待核对。企业版不得因摘要失败或能力丢失而无标识写入。410 不允许重发。

凭证新增限单张不超过 10 MiB 的 PNG、JPEG 或静态 WebP，任一边不超过 8192 像素且总计不超过 3200 万像素。每次 1 至 9 张，请求 JSON 不超过 32 MiB。原图按需读取。

优先使用 `GET /api/originals/{asset}/bytes`，登录授权与旧的 JSON 读取相同。只接受成功返回的原始字节流，检查 MIME、10 MiB 上限和原单 chars（数据 URL 前缀长度加 4 倍向上取整的字节数除以 3）。只有新地址 404 时才可兼容 `GET /api/originals/{asset}`。401、403、原图校验失败等均不得回退。

## 进销存汇总和安全导出

- `POST /api/report` 请求 `{revision,from,to}`。from、to 是含端点的 YYYY-MM-DD 业务日期，最早 2000-01-01。返回 `{revision,from,to,openingMg,closingMg,weights,counts,purchaseTotal,saleTotal,received,paid,unpriced,voided}`。openingMg、closingMg 是全账期初期末净重（毫克）。weights、counts 均为 7 项整数数组，按 t=0…6 的顺序分别列本期有效业务的正数毫克和笔数。转存只计一单，不改变全账。purchaseTotal、saleTotal 为本期有价采购应付、销售应收（分）。received、paid 为本期实收、实付（分），按付款日期统计，可含往期业务。unpriced 是本期有效未定价笔数，voided 是本期作废笔数。只读可查看。
- `POST /api/export` 请求 `{revision,from,to,before?}`，日期同上。只有 owner、legacy 可导出。每页返回 `{revision,csv,before}`，字符串 csv 为 UTF-8 内容（首次包含 BOM 和表头），从新到旧，最多千笔。before 首次省略，返回 0 为完成。必须拉齐全部同版页面后再保存用户指定的文件。409 版本变化、网络异常或取消时丢弃未完成文件。按原单业务日期选取，收付为这些原单截至期末的累计值。导出不含原图、账户信息或内部审计。保存前提醒「文件未加密，请妥善保管」。仅通过系统文件选择器或分享流程显式导出。
