#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"

usage() {
  cat <<'EOF'
Cách dùng: bash tests/scripts/run.sh [backend|app|firmware|simulator|all]

  backend    Build NestJS và chạy toàn bộ test Node.js.
  app        Phân tích Dart và chạy toàn bộ test Flutter.
  firmware   Biên dịch và chạy test logic C++ trên máy tính.
  simulator  Chạy unit test Python của các công cụ mô phỏng.
  all        Chạy lần lượt bốn nhóm trên (mặc định).

Cài dependency theo mục 10 trong DEPLOY.md trước khi chạy.
Có thể đặt PYTHON_BIN để chọn Python; mặc định ưu tiên .venv ở gốc dự án.
EOF
}

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    printf 'Thiếu công cụ: %s. Xem mục 10 trong DEPLOY.md.\n' "$1" >&2
    return 1
  fi
}

run_backend() (
  printf '\nKiểm thử backend\n'
  require_command bun
  require_command node
  cd "$PROJECT_ROOT/adht-weather-backend"
  if [[ ! -x node_modules/.bin/nest ]]; then
    printf 'Chưa cài dependency backend. Chạy bun install --frozen-lockfile trong adht-weather-backend.\n' >&2
    exit 1
  fi
  bun run build
  node --test --test-timeout=30000 test/*.test.cjs
)

run_app() (
  printf '\nKiểm thử app\n'
  require_command flutter
  cd "$PROJECT_ROOT/adht-weather-app"
  if [[ ! -f .dart_tool/package_config.json ]]; then
    printf 'Chưa cài dependency Flutter. Chạy flutter pub get trong adht-weather-app.\n' >&2
    exit 1
  fi
  flutter analyze --no-pub --no-fatal-infos
  flutter test --no-pub
)

run_firmware() (
  printf '\nKiểm thử logic firmware trên máy tính\n'
  require_command g++
  test_build_dir="$(mktemp -d "${TMPDIR:-/tmp}/adht-firmware-tests.XXXXXX")"
  trap 'rm -rf -- "$test_build_dir"' EXIT
  g++ -std=c++17 -Wall -Wextra \
    "$PROJECT_ROOT/adht-weather-firmware/test/test_dht_transitions.cpp" \
    -o "$test_build_dir/test_dht_transitions"
  "$test_build_dir/test_dht_transitions"
)

run_simulator() (
  printf '\nKiểm thử simulator\n'
  if [[ -n "${PYTHON_BIN:-}" ]]; then
    test_python="$PYTHON_BIN"
  elif [[ -x "$PROJECT_ROOT/.venv/bin/python" ]]; then
    test_python="$PROJECT_ROOT/.venv/bin/python"
  else
    test_python=python3
  fi
  require_command "$test_python"
  if ! "$test_python" -c 'import paho.mqtt.client'; then
    printf 'Cần cài tools/requirements.txt vào Python đang dùng: %s.\n' "$test_python" >&2
    exit 1
  fi
  PYTHONDONTWRITEBYTECODE=1 "$test_python" -m unittest discover \
    -s "$PROJECT_ROOT/tools" -p 'test_*.py'
)

if (( $# > 1 )); then
  usage >&2
  exit 2
fi

case "${1:-all}" in
  backend) run_backend ;;
  app) run_app ;;
  firmware) run_firmware ;;
  simulator) run_simulator ;;
  all)
    run_backend
    run_firmware
    run_simulator
    run_app
    ;;
  -h|--help) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac

printf '\nNhóm kiểm thử %s đã hoàn tất thành công.\n' "${1:-all}"
