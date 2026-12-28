# ADR-0004 严格禁止数据库外键

| 属性 | 内容 |
| --- | --- |
| 状态 | 已冻结 |
| 日期 | 2026-12-27 |
| 范围 | GoldLedger 管理的全部数据库结构与变更路径 |
| 依据 | 项目明确指定的约束，现有 [PostgreSQL 测试](../../tests/online.test.cjs)已检查无外键 |
| 替代 | 无 |

## 决策

**严禁创建或使用数据库外键，外键数量必须始终为零。** 此规则覆盖新表、既有表、关联表、测试库、临时表、基线、升级、回退、修复脚本和手写 SQL。禁止列级或表级外键、未验证外键、临时添加后删除及外键级联。没有特批路径。遇到不符合要求的存量结构时停止该库接管并报告，禁止自动删约束。

- PostgreSQL 的 Prisma 数据源显式设置 `relationMode = "prisma"`。优先用标量 ID 表达引用。使用 ORM 逻辑关系时须证明生成的迁移不含物理外键。禁止切换到 `foreignKeys` 模式。
- 保留主键、唯一约束、非空、检查约束和必要索引。为常用关联查询明确设计索引。任何引用均须在服务端校验，包括直接 SQL、批量写入和维护脚本。
- 在同一事务内核对引用存在性、归属、状态和权限。对并发的引用新增、停用和删除，采用一致的锁顺序或可证明等效的并发控制。校验与写入之间不得留下竞态。被历史账务引用的档案禁止物理删除，保留编号和原始关联。不得自动级联删除账务或凭证。

## 取舍

数据库外键可以由数据库强制校验引用，但本项目明确排除此选项。无外键使服务端承担引用完整性责任。Prisma 的关系模拟不能覆盖所有写入路径，尤其是原生 SQL。必须测试无效引用、并发变化、批量导入和回滚，并提供只读孤立记录检查。参见 [Prisma 关系模式说明](https://www.prisma.io/docs/orm/v7/prisma-schema/data-model/relations/relation-mode)。

## 验收和阻断

1. CI 检查 Prisma 配置、生成的迁移和手写 DDL，拒绝创建外键的语句，包括列级 `REFERENCES`。不能仅依赖字符串扫描或最终结构。
2. 在隔离 PostgreSQL 中执行空库安装、旧库升级和回退演练。按每个应用 schema 检查下列查询，结果必须为空。检查范围含从应用表指向其他 schema 的外键及反向引用。使用绑定参数传入 schema 名称数组。

```sql
SELECT conname, conrelid::regclass, confrelid::regclass
FROM pg_constraint
WHERE contype = 'f'
  AND (conrelid IN (SELECT oid FROM pg_class WHERE relnamespace IN
         (SELECT oid FROM pg_namespace WHERE nspname = ANY($1::text[])))
    OR confrelid IN (SELECT oid FROM pg_class WHERE relnamespace IN
         (SELECT oid FROM pg_namespace WHERE nspname = ANY($1::text[]))));
```

3. 保留 [原有测试](../../tests/online.test.cjs)的断言，扩展到 Prisma 迁移路径。验证无效引用遭拒、并发删除与新增引用不会留下孤立数据、回滚后单据和原图一致。任一外键、漏检或引用完整性失败均阻止放行。

## 冻结依据与验证边界

禁令按明确的项目约束直接冻结。上述新增 CI、迁移演练与引用完整性检查为实施验收要求，尚未交付。
