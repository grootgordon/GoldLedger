# 加密备份和恢复

适用于已经完成当前八次迁移的独立企业账本。归档覆盖该业务 schema 中的全部 22 张表，含 Prisma 迁移记录、账本、收付款、原图、操作回执、停止标记、账号、会话、成员记账方式、申请、处理记录和安全记录。发现额外业务表、触发器、函数、外键、结构或账务异常时应停下核查。旧协议混合库、其他 schema、服务器证书、外部密钥、部署文件、数据库角色与授权需另行保全。CSV 和手机导出文件不能代替服务端恢复副本。

旧版快照要用能验证其签名、格式和表清单的原版本在隔离空库恢复，然后执行[停写升级](upgrade.md)。禁止用第 8 版工具跳过旧版表清单检查。恢复点不能仅凭最大单号或同步序号判断。调整记账方式、送审、复核、撤回、驳回都可能不改变结存或同步序号。逐项核对快照与事故期间的请求、决定和原件，无法确认时保持停写。不得批量重发或自动批准待审申请。

## 保存到哪里

- 一次备份对应一个已经通过核验的 PostgreSQL 快照。导出使用只读事务和 `pg_export_snapshot()`，`pg_dump` 读取同一个快照。某笔在快照建立后才提交，即使备份文件尚未生成，也不会进入该副本。参见 [PostgreSQL 快照同步](https://www.postgresql.org/docs/17/functions-admin.html#FUNCTIONS-SNAPSHOT-SYNCHRONIZATION)和 [pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html)。
- 归档通过管道交给 [age](https://age-encryption.org/) 加密，签名使用 Node.js 内置 Ed25519。每个副本目录仅含 `ledger.age` 和 `receipt.json`。回执含格式、快照与封存时间、密文字节数、摘要和签名，业务明细与逐表一致性证据在密文中。先同步文件再原子改名。未完成目录不可用于恢复。密文包含敏感账务，即使加密也要限制权限。
- 推荐本机卷和独立异地存储各保留一份，异地使用独立权限和不可改写的历史版本。保留频率、期限、删除权限及合规要求须由实际管理方明确。上线前可先按每 5 分钟一次、保留两日密集副本、每日一份保留一个月、每月一份保留一年估算容量，结合备份耗时和存储预算调整。脚本不会自动删除历史。验证旧密钥和历史副本仍可恢复后才能调整留存。
- 业务连续性目标为最近可恢复快照距事故不超过 15 分钟，60 分钟内恢复服务。计算从快照时点开始，不能把文件上传完成时间当成恢复点。每轮记录当时版本、快照年龄、传输完成时间、目标端校验、下载、恢复、核账、权限恢复与重新接入耗时。定期从异地独立拉取演练。没有演练记录时不得承诺目标已达成。

## 第一次配置

准备与服务版本对应的源码包、Node.js 24 和 age 1.4，以下均为虚构目录。在隔离的受控环境生成两套材料，路径须为彼此独立、尚未存在且位于项目外的绝对目录。父目录预先妥善保护。每个账本单独一套材料。审批和管理流程中使用密钥保管工具，禁止在命令、日志、工单或截图中传输密钥内容。

```sh
umask 077
node server/ops/vault.mts init /srv/archive/send /srv/offline/receive
```

- 日常机只需要第一套，含接收公钥、受签名保护的接收配置、签名私钥和验签公钥。第二套为离线恢复身份和可信验签公钥，仅交给恢复保管人，另留独立受控副本。日常主机不得同时持有这两套材料。不要把来源不明的公钥随同备份一起导入。
- 私有父目录 0700，内部文件 0600。备份材料、密文和站点凭据分别保管。站点卷挂载前先检查所有权、可用空间、写权限和恢复机到备份目标的可达性。不得将未加密的输出重定向到文件。归档签名不能证明入库之前的业务真实性。发现日常机或签名密钥失陷时冻结切换，按独立保管的可信历史清单和密钥重新评估。

## 日常归档

先按[部署手册](deployment.md)明确站点与镜像标签。下例在已挂载的两个不同存储卷各创建一个受保护目录，监控目录须由采集器可读，只暴露状态指标。调度环境也要传入同一站点、版本与镜像标签。

```sh
export GOLD_IMAGE_TAG=rc01
export SITE=/srv/ledger/site
export SEND=/srv/archive/send
export LOCAL=/srv/archive/copies
export COPY=/mnt/replica/copies
export TEXT=/var/lib/monitor/textfile
node deploy/backup.mjs "$SITE" "$SEND" "$LOCAL" "$COPY" "$TEXT"
node server/ops/vault.mts status "$SEND" "$COPY"
```

`backup.mjs` 每次执行一个周期。先写本机密文，再核对另一个卷、复制、复算摘要和验签，最后原子更新 `goldledger-backup.prom`。第二卷未挂载或无法写入时保留本机成功副本并返回失败。卷标识不同不能证明已经异地保存。监控须同时检查调度是否按间隔运行、任务退出状态、目标端独立校验和最近有效快照时间。宿主机调度与告警目的地由部署方在授权环境配置，本项目不自动注册系统任务。

日常可在备份任务结束后执行 `node deploy/health.mjs "$SEND" "$LOCAL" "$COPY" "$TEXT"`，一次核对服务、归档卷余量、任务状态和第二卷最新密文。保留 `status` 供独立监控和人工排查。若检查过程中无权读取或时间异常，先核实目录、时钟、归档进程和最近成功快照，避免删除备份重试。[只读检查与返回值](deployment.md#每日只读检查)。

手工操作可用 `node server/ops/vault.mts create "$SEND" "$LOCAL" "$SITE"`，成功时只输出新目录名。额外复制使用 `node server/ops/vault.mts mirror "$SEND" "$SNAPSHOT" "$COPY"`，其中 `SNAPSHOT` 指完整副本目录。`status` 返回码 0 表示最近副本签名和字节匹配且时效在 15 分钟内，1 表示不可核验，2 表示快照已超期。仅靠签名无法证明解密密钥可用，必须另行离线验证。

## 从空白环境恢复

1. 立即隔离生产写入和外部流量。保留旧库、故障时间、最后确认版本及待核实操作。选取事故前最后一份可信快照，独立核对历史记录，防止选错账本或回滚到更早的有效签名副本。必要时保全较新写入证据。不要在原库上清空、覆盖或尝试回退。
2. 在**另一台隔离主机**准备相同版本源码、工具和新站点凭据。禁止使用原卷。保证有足够的临时空间保存一份密文和完整数据库。把选定的完整副本目录记为 `SNAPSHOT`，受控挂载恢复材料为 `RECEIVE`。`verify` 会校验独立信任的签名、完整密文和解密输出。失败时换可信副本或查明原因，禁止跳过。可在签名与解密验证完成后继续。
3. 只准备数据库和角色，**不要执行 create 或 init**。还原工具要求目标 schema 空白、由非超级用户的部署身份拥有、无其他业务连接，恢复过程使用 [pg_restore 单个事务](https://www.postgresql.org/docs/17/app-pgrestore.html)。禁止带入旧授权。恢复完成时先以只读快照复算业务数据、原图、审计、付款关联、表摘要和序列，仍然保持服务关闭。

```sh
node server/ops/vault.mts verify "$RECEIVE" "$SNAPSHOT"
node deploy/init.mjs "$SITE" https://ledger.example.org
node deploy/site.mjs "$SITE" build
node deploy/site.mjs "$SITE" prepare-target
node server/ops/vault.mts restore "$RECEIVE" "$SNAPSHOT" "$SITE"
node deploy/site.mjs "$SITE" recover
node deploy/site.mjs "$SITE" check
node deploy/site.mjs "$SITE" verify
node deploy/site.mjs "$SITE" audit
```

4. 空库导入过程中，`restore` 在接收库为已还原的表更新统计和完成维护，随后做一致性复核。`recover` 在核对原始快照后清空副本旧会话和加入码，登记恢复事件，恢复受限授权并核账。保留操作 ID、永久停止标记和未过期回执。若出现任一非零退出，禁止放行，隔离副本供排查。首笔事务若已提交而后续核验失败，须选另一个全新接收库重试。
5. 在隔离网络核对供应商编号、原单、作废、余额、待收付、付款、原图字节与安全审计。排查备份之后已经确认的业务及权限变更，重设必要的口令与授权。无法证明完整性时不能开放服务。旧的授权设备需要重新加入。关闭旧服务，防止两个账本同时接受请求。核准后才转入[启动和接入流程](deployment.md)。各客户端重新登录，丢弃旧分页游标，重新读取全账摘要，绝不能对恢复点后的旧操作自动补发。

无法取得停写锁时不要直接重试、跳过核对或终止数据库进程。确认旧入口和接收端都未接入写入，核实业务写入、迁移和数据库后台维护状态。保留异常库，再按上述流程在干净目标复演。详见[恢复锁测试](tasks/GL-043.md)、[第八版大账复测](tasks/GL-019.md#第八版复测)及[双实例的第二卷接管](tasks/GL-034.md)。

## 非容器及大账本

直接部署时使用 PostgreSQL 17 的 `pg_dump` 和 `pg_restore`，只允许隔离本机套接字或回环地址。先运行 `npm run build:server`。独立只读归档身份须无角色继承、建表、建库、临时表与写入权限。数据库管理员先赋予 CONNECT。部署身份设置 `PGHOST`、`PGPORT`、`PGUSER`、`PGDATABASE`、`GOLD_PG_SCHEMA`、`GOLD_PG_PASSWORD_FILE` 和 `GOLD_ARCHIVE_ROLE`，用 `npm run db:archive-role` 授权并验证。实际备份将身份和私有口令文件切换为只读归档者。`create` 省略最后的站点目录。独立恢复时换成隔离目标的部署身份，`GOLD_RESTORE_TARGET` 必须精确等于接收库名，`restore` 省略站点目录。恢复后按[升级手册](upgrade.md)执行 recover、重新授权和核账。

全量逻辑备份随账量和图片体积增长。若测得最长调度间隔、导出和异地传输总耗时可能超过目标，或完整恢复耗时接近上限，应在放行前引入受控物理基线加连续 WAL 归档并验证时间点恢复、保留链和密钥。逻辑副本不能回放任意时点。见 [PostgreSQL 连续归档](https://www.postgresql.org/docs/17/continuous-archiving.html)。本轮验证范围和缺失证据见 [GL-019](tasks/GL-019.md)。
