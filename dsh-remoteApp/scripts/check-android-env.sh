#!/usr/bin/env bash
# 检查 Android 构建/验收环境。
#   npm run check:android-env
set -uo pipefail
FAIL=0
WARN=0
ok()   { printf '  ✅ %s\n' "$1"; }
bad()  { printf '  ❌ %s\n' "$1"; FAIL=$((FAIL+1)); }
warn() { printf '  ⚠️  %s\n' "$1"; WARN=$((WARN+1)); }

APP_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REPO_ROOT="$(cd "$APP_ROOT/.." && pwd)"

echo "== DSH Remote Android 构建环境检查 =="
echo "[1/5] JDK"
JAVA_BIN="java"
[ -n "${JAVA_HOME:-}" ] && JAVA_BIN="$JAVA_HOME/bin/java"
if command -v "$JAVA_BIN" >/dev/null 2>&1; then
  JAVA_LINE="$("$JAVA_BIN" -version 2>&1 | head -1)"
  JAVA_MAJOR="$(printf '%s' "$JAVA_LINE" | sed -E 's/.*version "([0-9]+).*/\1/')"
  if [ "${JAVA_MAJOR:-0}" -ge 17 ] 2>/dev/null; then
    if [ "${JAVA_MAJOR:-0}" -gt 25 ] 2>/dev/null; then
      warn "JDK ${JAVA_MAJOR} 超出 AGP 常见支持范围（17–25）；构建脚本会优先使用仓库 .toolchains 里的 JDK 17：$JAVA_LINE"
    else
      ok "$JAVA_LINE"
    fi
  else
    bad "需要 JDK 17+，当前：$JAVA_LINE"
  fi
else
  bad "java 未安装（需要 JDK 17+，可设置 JAVA_HOME）"
fi

echo "[2/5] Android SDK"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [ -z "$SDK" ]; then
  for candidate in "$HOME/Library/Android/sdk" "$REPO_ROOT/.toolchains/android-sdk"; do
    if [ -d "$candidate" ]; then SDK="$candidate"; break; fi
  done
fi
if [ -n "$SDK" ] && [ -d "$SDK" ]; then
  ok "SDK: $SDK"
  ADB="$SDK/platform-tools/adb"
  [ -x "$ADB" ] && ok "platform-tools/adb 存在" || warn "缺少 platform-tools/adb"
  [ -x "$SDK/cmdline-tools/latest/bin/sdkmanager" ] && ok "sdkmanager 存在" || warn "缺少 cmdline-tools"
  for bt in 36.0.0 37.0.0; do
    [ -d "$SDK/build-tools/$bt" ] && ok "build-tools $bt" || warn "缺少 build-tools $bt"
  done
  [ -d "$SDK/platforms/android-37.0" ] && ok "platforms;android-37.0" || warn "缺少 platforms;android-37.0"
  [ -d "$SDK/ndk/27.1.12297006" ] && ok "ndk 27.1.12297006" || warn "缺少 ndk 27.1.12297006"
  [ -d "$SDK/cmake/3.22.1" ] && ok "cmake 3.22.1" || warn "缺少 cmake 3.22.1"
else
  bad "Android SDK 未找到（设置 ANDROID_HOME，或放到仓库 .toolchains/android-sdk）"
fi

echo "[3/5] 设备"
if [ "${ADB:-}" ] && [ -x "${ADB:-}" ]; then DEVICE_ADB="$ADB"; else DEVICE_ADB="$(command -v adb || true)"; fi
if [ -n "$DEVICE_ADB" ]; then
  DEVICES="$("$DEVICE_ADB" devices 2>/dev/null | grep -v 'List of devices' | grep -c 'device$' || true)"
  [ "${DEVICES:-0}" -gt 0 ] && ok "检测到 ${DEVICES} 台设备" || warn "没有已连接的 Android 设备（可用模拟器）"
else
  warn "adb 不可用"
fi

echo "[4/5] Node / Expo"
if command -v node >/dev/null 2>&1; then ok "node $(node --version)"; else bad "node 未安装"; fi

echo "[5/5] 推送凭据（FCM）"
warn "Android 推送需要 Firebase/FCM 配置（见 docs/ACCEPTANCE.md §5）；本检查不代填。"

echo ""
if [ "$FAIL" -gt 0 ]; then
  echo "❌ Android 环境未就绪：${FAIL} 个阻塞项（warnings: ${WARN}）"
  exit 1
fi
echo "✅ Android 环境就绪（warnings: ${WARN}）—— 下一步：npm run android:build"
