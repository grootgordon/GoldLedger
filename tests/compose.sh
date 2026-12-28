#!/usr/bin/env bash
# Only for an explicitly selected, disposable Linux Docker test environment.
set -euo pipefail
umask 077
if [[ ${GOLD_COMPOSE_TEST:-} != 1 ]]; then
  echo '请仅在隔离 Linux 测试机指定 GOLD_COMPOSE_TEST=1' >&2
  exit 1
fi
cd "$(dirname "$0")/.."
trial=${1:-single}
if [[ "$trial" == single && $# == 0 ]]; then
  :
elif [[ ( "$trial" == send || "$trial" == receive ) && $# == 3 ]]; then
  # Only private, separate, disposable directories with synthetic material.
  # Do not accept arbitrary paths or reuse prior hand-off directories on send.
  shipment=$2
  offline=$3
  [[ $shipment != "$offline" ]]
  for dir in "$shipment" "$offline"; do
    [[ $dir =~ ^/tmp/gl-drill[.][A-Za-z0-9]{8}$ && -d $dir && ! -L $dir && -O $dir ]]
    [[ $(stat -c %a "$dir") == 700 ]]
    if [[ "$trial" == send ]]; then [[ -z $(ls -A "$dir") ]]; fi
  done
  if [[ "$trial" == send ]]; then [[ -n ${GOLD_REPLICA_TEST_DIR:-} ]]; fi
else
  echo '请按隔离演练说明选择模式和临时目录' >&2
  exit 2
fi
work=$(mktemp -d "${TMPDIR:-/tmp}/gl-compose.XXXXXXXX")
project="gltest$(openssl rand -hex 10)"
primary=$project
config="$work/secrets"
export GOLD_IMAGE_TAG="$project"
unset GOLD_SECRET_DIR GOLD_PUBLIC_ORIGIN COMPOSE_PROJECT_NAME COMPOSE_FILE
dc() {
  docker compose --ansi never -p "$project" --env-file "$config/site.conf" \
    -f deploy/compose.yaml -f "$work/local/override.yaml" "$@"
}
check() {
  node tests/compose-client.cjs "$config" "$work/local" "$1"
}
site() {
  GOLD_COMPOSE_PROJECT="$project" node deploy/site.mjs "$config" "$1"
}
vault() {
  GOLD_COMPOSE_PROJECT="$project" node server/ops/vault.mts "$@"
}
# Only emit fixed labels and elapsed seconds. Never print command arguments.
measure_stage() {
  local label=$1 start=$SECONDS
  shift
  "$@"
  printf '隔离演练 %s %s 秒\n' "$label" "$((SECONDS - start))"
}
restore_and_check() {
  local receiver=$1 snapshot=$2
  measure_stage 核验密文 vault verify "$receiver" "$snapshot"
  measure_stage 准备空库 site prepare-target
  measure_stage 恢复快照 vault restore "$receiver" "$snapshot" "$config"
  measure_stage 核对授权 site recover
  measure_stage 启动服务 dc up --no-build -d --wait --wait-timeout 100 app edge
  measure_stage 重新登录与继续记账 check recover
  site stop
  measure_stage 停写核账 site audit
  measure_stage 结构复核 site verify
}

started=0
replica=''
finish() {
  if [[ $started == 1 ]]; then
    # The random project and its volumes were created only for this invocation.
    if ! dc --profile ops down --volumes --timeout 95; then
      echo '测试项目未能清理，请检查隔离机，停止复用该环境' >&2
      exit 1
    fi
    if [[ $primary != "$project" ]]; then
      project=$primary
      config="$work/secrets"
      dc --profile ops down --volumes --timeout 95
    fi
  fi
  if [[ -n $replica ]]; then rm -r "$replica"; fi
  rm -r "$work"
}
trap finish EXIT
mkdir -m 700 "$work/local"
node deploy/init.mjs "$config" https://ledger.example.org
bash tests/compose-local.sh "$work/local"
dc --profile ops config --quiet
[[ -z $(docker volume ls --filter "label=com.docker.compose.project=$project" -q) ]]
[[ -z $(docker ps -aq --filter "label=com.docker.compose.project=$project") ]]
started=1
if [[ ${GOLD_COMPOSE_REUSE_TEST_IMAGES:-} == 1 ]]; then
  for item in tools app edge archive; do docker tag "goldledger-$item:local" "goldledger-$item:$project"; done
else
  measure_stage 构建镜像 site build
fi
if [[ "$trial" == receive ]]; then
  snapshots=("$shipment"/ledger-*)
  [[ ${#snapshots[@]} == 1 && -d ${snapshots[0]} && ! -L ${snapshots[0]} ]]
  age --decrypt -i "$offline/receiver/identity.key" -o "$work/local/proof.json" "$shipment/proof.age"
  restore_and_check "$offline/receiver" "${snapshots[0]}"
  echo '新测试机从第二卷接管后复查和继续记账通过'
  exit 0
fi
site create
if dc --profile ops run --rm provision >/dev/null 2>&1; then
  echo '错误地允许再次初始化角色' >&2
  exit 1
fi
if dc --profile ops run --rm tools init >/dev/null 2>&1; then
  echo '错误地允许在现有库重新初始化' >&2
  exit 1
fi
dc up --no-build -d --wait --wait-timeout 100 app edge
check write
site status
if site upgrade >/dev/null 2>&1; then
  echo '运行中的账本未阻止升级' >&2
  exit 1
fi
dc restart app
dc up --no-build -d --wait --wait-timeout 100 app edge
check verify
dc stop db
# Readiness caches its result for one second.
sleep 2
check offline
dc up --no-build -d --wait --wait-timeout 100 db app edge
check verify
mkdir -m 700 "$work/copies"
vault init "$work/send" "$work/receive"
archive=$(vault create "$work/send" "$work/copies" "$config")
vault verify "$work/receive" "$work/copies/$archive"
snapshot="$work/copies/$archive"
mkdir -m 700 "$work/metrics" "$work/same-disk"
backup() {
  GOLD_COMPOSE_PROJECT="$project" node deploy/backup.mjs "$config" "$work/send" "$work/copies" "$1" "$work/metrics"
}
if backup "$work/same-disk" >/dev/null 2>&1; then
  echo '错误地将同一存储卷视为远端备份' >&2
  exit 1
fi
grep -qx 'goldledger_backup_job_failed 1' "$work/metrics/goldledger-backup.prom"
if node deploy/health.mjs "$work/send" "$work/copies" "$work/same-disk" "$work/metrics" >"$work/health"; then
  echo '同卷错误地通过巡检' >&2
  exit 1
fi
grep -q '挂载状态' "$work/health"
grep -q '备份任务失败' "$work/health"
if [[ -n ${GOLD_REPLICA_TEST_DIR:-} ]]; then
  replica=$(mktemp -d "$GOLD_REPLICA_TEST_DIR/gl-mirror.XXXXXXXX")
  measure_stage 加密备份和第二卷复制 backup "$replica"
  grep -qx 'goldledger_backup_job_failed 0' "$work/metrics/goldledger-backup.prom"
  snapshots=("$replica"/ledger-*)
  [[ ${#snapshots[@]} == 1 && -d ${snapshots[0]} ]]
  snapshot=${snapshots[0]}
  measure_stage 取回副本复核 vault verify "$work/receive" "$snapshot"
  node deploy/health.mjs "$work/send" "$work/copies" "$replica" "$work/metrics"
  echo '只读巡检与第二卷复核通过'
fi
if vault restore "$work/receive" "$work/copies/$archive" "$config" >/dev/null 2>&1; then
  echo '错误地允许覆盖原库' >&2
  exit 1
fi
site stop
site check
site audit
site verify
dc --profile ops down --timeout 95
if [[ "$trial" == send ]]; then
  cp -R "$snapshot" "$shipment/"
  age --encrypt -R "$work/send/recipient.pub" -o "$shipment/proof.age" "$work/local/proof.json"
  cp -R "$work/receive" "$offline/receiver"
  vault verify "$offline/receiver" "$shipment/${snapshot##*/}"
  echo '已准备第二卷的测试密文。恢复材料须独立交接'
  exit 0
fi
second="${primary}restore"
[[ -z $(docker volume ls --filter "label=com.docker.compose.project=$second" -q) ]]
[[ -z $(docker ps -aq --filter "label=com.docker.compose.project=$second") ]]
node deploy/init.mjs "$work/recovery" https://ledger.example.org
project=$second
config="$work/recovery"
restore_and_check "$work/receive" "$snapshot"
echo '独立 Compose 部署、重启、数据库中断、加密归档和全新空卷恢复通过'
