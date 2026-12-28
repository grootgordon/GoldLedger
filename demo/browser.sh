#!/usr/bin/env bash
set +x
set -euo pipefail
# GoldLedger browser demonstration launcher
cd "$(dirname "$0")/.."
for program in "$HOME"/.nvm/versions/node/v24.*/bin/node /opt/homebrew/bin/node /opt/local/bin/node /usr/local/bin/node; do
  if [[ -x "$program" ]] && [[ $(env -i PATH=/usr/bin:/bin "$program" -v) == v24.* ]]; then
    echo '正在准备三扇独立窗口。示例数据在演示结束后清空。'
    exec env -i PATH=/usr/bin:/bin "$program" demo/local.cjs --browser
  fi
done
echo '请先安装 Node.js 24。' >&2
exit 1
