#!/bin/bash
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../../.." && pwd)"
cd "$ROOT_DIR"

LOG_DIR="$PWD/logs"
mkdir -p "$LOG_DIR"
LOG_PATH="$LOG_DIR/jimeng-cli-login-$(date +%Y%m%d-%H%M%S).log"

{
    echo "=== 即梦CLI 登录/检查 ==="
    echo "工作目录: $PWD"
    echo ""

    export PATH="$HOME/.local/bin:$PATH"
    API_DIR="$PWD/API"
    ENV_PATH="$API_DIR/.env"
    DREAMINA_BIN=$(command -v dreamina || true)
    if [ -z "$DREAMINA_BIN" ] && [ -f "$ENV_PATH" ]; then
        ENV_DREAMINA_BIN=$(grep -m 1 '^DREAMINA_BIN=' "$ENV_PATH" 2>/dev/null | cut -d '=' -f2- | tr -d '"' | tr -d "'")
        if [ -n "$ENV_DREAMINA_BIN" ] && [ -x "$ENV_DREAMINA_BIN" ]; then
            DREAMINA_BIN="$ENV_DREAMINA_BIN"
        fi
    fi
    if [ -z "$DREAMINA_BIN" ] && [ -x "$HOME/.local/bin/dreamina" ]; then
        DREAMINA_BIN="$HOME/.local/bin/dreamina"
    fi
    if [ -z "$DREAMINA_BIN" ]; then
        echo "未找到 dreamina CLI。请先运行 install_jimeng_cli.command"
        echo ""
        echo "日志: $LOG_PATH"
        echo "按 Enter 键关闭..."
        read -r
        exit 1
    fi

    echo "找到 dreamina: $DREAMINA_BIN"
    echo ""
    echo "执行登录..."
    "$DREAMINA_BIN" login
    echo ""

    echo "检查用户额度..."
    "$DREAMINA_BIN" user_credit
    echo ""

    mkdir -p "$API_DIR"
    if grep -q '^JIMENG_USE_WSL' "$ENV_PATH" 2>/dev/null; then
        sed -i '' '/^JIMENG_USE_WSL/d' "$ENV_PATH"
    fi
    if grep -q '^DREAMINA_BIN' "$ENV_PATH" 2>/dev/null; then
        sed -i '' '/^DREAMINA_BIN/d' "$ENV_PATH"
    fi
    if [ -s "$ENV_PATH" ] && [ -n "$(tail -c 1 "$ENV_PATH" 2>/dev/null)" ]; then
        printf '\n' >> "$ENV_PATH"
    fi
    echo "JIMENG_USE_WSL=0" >> "$ENV_PATH"
    echo "DREAMINA_BIN=$DREAMINA_BIN" >> "$ENV_PATH"
    echo "已更新 API/.env: JIMENG_USE_WSL=0, DREAMINA_BIN=$DREAMINA_BIN"
    echo ""
    echo "完成。"
    echo ""
    echo "日志: $LOG_PATH"
    echo "按 Enter 键关闭..."
    read -r
} 2>&1 | tee -a "$LOG_PATH"
