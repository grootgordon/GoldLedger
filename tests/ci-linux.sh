#!/usr/bin/env bash
# Provision only disposable GitHub-hosted Linux runners. No existing database is reused.
set -euo pipefail
umask 077
[[ ${GITHUB_ACTIONS:-} == true && ${GL_RUNNER:-} == github-hosted &&
   ${RUNNER_OS:-} == Linux && ${RUNNER_ARCH:-} == X64 && ${RUNNER_TEMP:-} == /* ]] || exit 2
case ${1:-} in service|compose|android) ;; *) exit 2 ;; esac
cd "$(dirname "$0")/.."
scratch=$(mktemp -d /tmp/gl-ci.XXXXXXXX)
mkdir "$scratch/bin"
export PATH="$scratch/bin:$PATH" CHECKPOINT_DISABLE=1
unset PGPASSWORD PGPASSFILE PGSERVICE PGOPTIONS DATABASE_URL GOLD_DATABASE_URL GOLD_MIGRATION_URL \
  GOLD_ADMIN_FILE GOLD_ADMIN_KEY GOLD_SERVICE_ORIGIN GOLD_PG_SCHEMA GOLD_ONLINE GOLD_DESKTOP
pg_started=0
function finish_ci() {
  if [[ $pg_started == 1 ]]; then pg_ctl -D "$scratch/pg" -m fast -w stop >/dev/null; fi
  rm -r -- "$scratch"
}
trap finish_ci EXIT

# Only show fixed step names. Never upload raw runner logs or database files.
function step() {
  local title="$1"
  shift
  echo "开始 $title"
  if ! "$@" >"$scratch/probe" 2>&1; then
    echo "$title 未通过，请在隔离环境复现" >&2
    return 1
  fi
}
function suite() {
  local title="$1"
  step "$@"
  if ! grep -Eq '(^| )pass [1-9][0-9]*$' "$scratch/probe" ||
      ! grep -Eq '(^| )skipped 0$' "$scratch/probe"; then
    echo "$title 没有执行完整测试" >&2
    return 1
  fi
  grep -E '(^| )(pass|skipped) [0-9]+$' "$scratch/probe"
}
function fetch_release() {
  local asset="$1" digest="$2"
  curl -qfsSL --proto '=https' --proto-redir '=https' --retry 3 --max-time 240 \
    "https://github.com/$asset" -o "$scratch/download"
  echo "$digest  $scratch/download" | sha256sum --check --status
}
function age_tools() {
  fetch_release FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-linux-amd64.tar.gz \
     63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd
  tar -xzf "$scratch/download" -C "$scratch/bin" --strip-components=1 age/age age/age-keygen
  age --version
}
function postgres_tools() {
  if [[ ! -x /usr/lib/postgresql/17/bin/initdb ]]; then
    sudo apt-get -qq update
    if ! apt-cache show postgresql-17 >/dev/null 2>&1; then
      # https://www.postgresql.org/download/linux/ubuntu/
      curl -qfsSL --retry 3 https://www.postgresql.org/media/keys/ACCC4CF8.asc -o "$scratch/apt.asc"
      [[ $(gpg --show-keys --with-colons "$scratch/apt.asc" | awk -F: '$1=="fpr"{print $10}') == B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8 ]]
      sudo install -m 0644 "$scratch/apt.asc" /etc/apt/keyrings/ledger-pgdg.asc
      echo 'deb [signed-by=/etc/apt/keyrings/ledger-pgdg.asc] https://apt.postgresql.org/pub/repos/apt noble-pgdg main' |
        sudo tee /etc/apt/sources.list.d/ledger-pgdg.list >/dev/null
      sudo apt-get -qq update
    fi
    sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql-17 postgresql-client-17
  fi
  export PATH="/usr/lib/postgresql/17/bin:$PATH" PGUSER=gl_lab PGDATABASE=gl_test \
    PGHOST="$scratch" PGPORT=55491 GOLD_PG_TEST=1 GOLD_PG_CLUSTER_TEST=1
  initdb -U "$PGUSER" -D "$scratch/pg" --no-locale -E UTF8 --auth-local=trust --auth-host=reject
  pg_ctl -D "$scratch/pg" -l "$scratch/postgres" -o "-c listen_addresses='' -k $PGHOST -p $PGPORT" -w start
  pg_started=1
  createdb "$PGDATABASE"
  [[ $(psql -XAtc 'SHOW server_version_num') == 17* ]]
}

if [[ "$1" == compose ]]; then
  age_tools
  export HOME="$scratch/docker-user"
  export DOCKER_CONFIG="$HOME/.docker"
  mkdir -p "$DOCKER_CONFIG/cli-plugins"
  fetch_release docker/compose/releases/download/v5.8.1/docker-compose-linux-x86_64 \
    cf2713394ca63900da5d00e0be12045634cea93a504e1ab2f2ae24eed7f2d359
  install -m 0700 "$scratch/download" "$DOCKER_CONFIG/cli-plugins/docker-compose"
  docker compose version
  # /dev/shm is a second filesystem for the copy check only, not off-site storage.
  [[ $(stat -c %d "$scratch") != "$(stat -c %d /dev/shm)" ]]
  export GOLD_COMPOSE_TEST=1 GOLD_REPLICA_TEST_DIR=/dev/shm
  step '隔离部署、重启和空库恢复' bash tests/compose.sh
  exit 0
fi

postgres_tools
step '依赖' npm ci --no-fund --no-audit
if [[ "$1" == android ]]; then
  step 'Android 测试服务' npm run build:server
  step 'Android 模拟器包' bash native/android/build.sh device
  bash tests/ci-emulator.sh
  exit 0
fi

age_tools
fetch_release caddyserver/caddy/releases/download/v2.11.9/caddy_2.11.9_linux_amd64.tar.gz \
  5b8cb7faf8726a2028ad96a66e54e6e81e8f361bc6175e5d22bbd997cc5177fb
tar -xzf "$scratch/download" -C "$scratch/bin" caddy
fetch_release prometheus/prometheus/releases/download/v3.13.5/prometheus-3.13.5.linux-amd64.tar.gz \
  0388822ace519c5a3a8ef556a541ce1b536e21d872f82deded465bd27a5a0699
tar -xzf "$scratch/download" -C "$scratch/bin" --strip-components=1 prometheus-3.13.5.linux-amd64/promtool
step '隐私检查' npm run privacy
step '构建、Prisma 校验、生成及资料清单' npm run package:online
suite '源码包与资源校验' npm run test:package
suite '离线和联网回归' npm test
suite '升级、零外键、并发与回执' npm run test:postgres
suite '生产权限、代理、重启、备份及恢复' node --test --test-concurrency=1 \
  tests/runtime.cjs tests/production.cjs tests/edge.cjs tests/archives.cjs tests/vault.cjs
suite '同一网络同时建单、付款、重放和混合审批' env GOLD_LOAD_ROWS=10000 GOLD_LOAD_USERS=50 node --test tests/concurrent.cjs
suite 'Chrome 大字、权限、断网和双端回归' node --test tests/enterprise-ui.cjs
suite '临时示例账、三人试记、浏览器和退出重开' node --test tests/demo.cjs
suite 'TLS 多端同步和断开' node --test tests/sync.cjs
suite 'Windows 核心与 PostgreSQL 联调' node --test native/windows/verify.cjs
cp deploy/alerts.yml "$scratch/alerts.yml"
openssl rand -hex 32 > "$scratch/probe-token"
sed "s|/etc/goldledger/monitor-token|$scratch/probe-token|g" deploy/prometheus.yml > "$scratch/prometheus.yml"
step '监控配置' promtool check config "$scratch/prometheus.yml"
step '告警规则' npm run test:alerts
step '解压' unzip -q dist/GoldLedger-server.zip -d "$scratch"
first="$PWD/dist/GoldLedger-server.zip"
cd "$scratch/GoldLedger"
step '解压目录独立隐私检查' npm run privacy
step '独立安装' npm ci --prefer-offline --no-audit --no-fund
step '独立重建' npm run package:online
step '源码包逐字节比对' cmp "$first" dist/GoldLedger-server.zip
suite '解压后的实际数据库接管及生产启动' node --test --test-concurrency=1 tests/prisma.test.cjs tests/production.cjs
echo '隔离服务与交付检查通过'
