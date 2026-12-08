#!/usr/bin/env node
/**
 * 构建 Android 安装包（debug 或 release）。
 *
 *   npm run android:build                 # debug APK，需要 Metro + USB reverse
 *   npm run android:build -- --release    # release APK，JS 已内嵌，可独立安装
 *   npm run android:build -- --prebuild   # 强制重新生成 android/ 工程
 *   npm run android:build -- --offline    # 其余参数原样传给 gradlew
 *
 * 无法直连 google() Maven 时，可设置 DSH_ANDROID_GRADLE_INIT 指向本地 Gradle
 * init 脚本（镜像/代理配置），脚本会以 -I 传给 gradlew。
 *
 * 依赖：JDK 17+、Android SDK（platform-tools / platform 37.0 / build-tools 36.0.0 与
 * 37.0.0 / ndk 27.1.12297006 / cmake 3.22.1）。SDK 路径按 ANDROID_HOME、
 * ANDROID_SDK_ROOT、平台默认目录、仓库内 .toolchains 的顺序探测。
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const androidDir = join(appRoot, 'android');
const argv = process.argv.slice(2);
const release = argv.includes('--release');
const forcePrebuild = argv.includes('--prebuild');
const cleanPrebuild = argv.includes('--clean');
const gradleArgs = argv.filter((a) => !['--release', '--prebuild', '--clean'].includes(a));

function fail(message) {
  console.error('\n[android:build] ' + message + '\n');
  process.exit(1);
}

function log(message) {
  console.log('[android:build] ' + message);
}

function findSdk() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    platform() === 'darwin' ? join(homedir(), 'Library', 'Android', 'sdk') : null,
    platform() === 'win32' ? join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk') : null,
    platform() === 'linux' ? join(homedir(), 'Android', 'Sdk') : null,
    join(appRoot, '..', '.toolchains', 'android-sdk'),
  ].filter(Boolean);
  return candidates.find((dir) => existsSync(join(dir, 'platform-tools')) || existsSync(join(dir, 'cmdline-tools'))) || null;
}

function javaBinaryFromHome(home) {
  return join(home, 'bin', platform() === 'win32' ? 'java.exe' : 'java');
}

function parseJavaMajor(versionOutput) {
  const match = /version "(\d+)/.exec(versionOutput);
  return match ? Number(match[1]) : null;
}

function findJava() {
  const homes = [
    process.env.JAVA_HOME,
    ...(() => {
      const toolchains = join(appRoot, '..', '.toolchains');
      if (!existsSync(toolchains)) return [];
      return readdirSync(toolchains).filter((n) => n.startsWith('jdk-')).map((n) => {
        const base = join(toolchains, n);
        const macHome = join(base, 'Contents', 'Home');
        return existsSync(macHome) ? macHome : base;
      });
    })(),
  ].filter(Boolean);
  const fromHome = homes.find((home) => existsSync(javaBinaryFromHome(home)));
  const java = fromHome ? javaBinaryFromHome(fromHome) : (platform() === 'win32' ? 'java.exe' : 'java');
  const probe = spawnSync(java, ['-version'], { encoding: 'utf8' });
  if (probe.error) {
    fail('找不到可用的 JDK。请安装 JDK 17+，或设置 JAVA_HOME。');
  }
  const major = parseJavaMajor((probe.stderr || '') + (probe.stdout || ''));
  if (!major) {
    fail('无法识别 JDK 版本：' + (probe.stderr || probe.stdout || '').trim());
  }
  if (major < 17) fail('需要 JDK 17+，当前是 ' + major + '。');
  if (major > 25) {
    log('警告：JDK ' + major + ' 比 Android Gradle Plugin 常见支持范围（17–25）更新，构建可能失败。');
  }
  return { bin: java, home: fromHome || null };
}

function run(command, args, options) {
  const mergedEnv = { ...process.env, ...(options && options.env ? options.env : {}) };
  const result = spawnSync(command, args, {
    cwd: appRoot,
    stdio: 'inherit',
    shell: platform() === 'win32',
    ...options,
    env: mergedEnv,
  });
  if (result.error) fail('无法执行 ' + command + ': ' + result.error.message);
  if (result.status !== 0) fail(command + ' 失败（退出码 ' + result.status + '）。');
}

function ensurePrebuild() {
  const gradleFile = join(androidDir, 'app', 'build.gradle');
  if (!forcePrebuild && existsSync(gradleFile)) return;
  const prebuildArgs = ['expo', 'prebuild', '--platform', 'android'];
  if (cleanPrebuild) prebuildArgs.push('--clean');
  log((forcePrebuild ? '按要求重新生成' : 'android/ 不存在，正在生成') + ' Android 工程…');
  run('npx', prebuildArgs);
}

const CMAKE_ARG = '-DCMAKE_OBJECT_PATH_MAX=240';

function ensureCmakeObjectPath() {
  const gradleFile = join(androidDir, 'app', 'build.gradle');
  const contents = readFileSync(gradleFile, 'utf8');
  if (contents.includes(CMAKE_ARG)) return;
  log('警告：生成工程缺少 CMAKE_OBJECT_PATH_MAX（config plugin 未生效），就地补丁。');
  const block = [
    '',
    '// dsh-remote-cmake-object-path: Windows 上 RN/CMake 对象文件路径会超过 260 字符。',
    'android {',
    '    defaultConfig {',
    '        externalNativeBuild {',
    '            cmake {',
    '                arguments "' + CMAKE_ARG + '"',
    '            }',
    '        }',
    '    }',
    '}',
    '',
  ].join('\n');
  writeFileSync(gradleFile, contents.trimEnd() + '\n' + block);
}

function ensureLocalProperties(sdk) {
  const file = join(androidDir, 'local.properties');
  const escaped = platform() === 'win32' ? sdk.replace(/\\/g, '\\\\') : sdk;
  writeFileSync(file, 'sdk.dir=' + escaped + '\n');
}

function apkPath(variant) {
  return join(androidDir, 'app', 'build', 'outputs', 'apk', variant, 'app-' + variant + '.apk');
}

function main() {
  const sdk = findSdk();
  if (!sdk) fail('找不到 Android SDK。请设置 ANDROID_HOME，或把 SDK 放到 .toolchains/android-sdk。');
  const java = findJava();
  log('SDK: ' + sdk);
  log('JDK: ' + java.bin);
  ensurePrebuild();
  ensureCmakeObjectPath();
  ensureLocalProperties(sdk);
  const variant = release ? 'release' : 'debug';
  const task = release ? 'assembleRelease' : 'assembleDebug';
  log('开始 ' + task + '（首次构建需要下载依赖，可能比较久）…');
  const gradlew = platform() === 'win32'
    ? join(androidDir, 'gradlew.bat')
    : join(androidDir, 'gradlew');
  const localGradleHome = join(appRoot, '..', '.toolchains', 'gradle-home');
  const gradleHome = process.env.GRADLE_USER_HOME || (existsSync(localGradleHome) ? localGradleHome : null);
  // 无法直连 google()/mavenCentral() 时，可指向本地 Gradle init 脚本（镜像/代理配置）；
  // 仓库 .toolchains/gradle-init.gradle 存在时作为本机默认。
  const localInit = join(appRoot, '..', '.toolchains', 'gradle-init.gradle');
  const initScript = process.env.DSH_ANDROID_GRADLE_INIT || (existsSync(localInit) ? localInit : null);
  const initArgs = initScript && existsSync(initScript) ? ['-I', initScript] : [];
  run(gradlew, [task, ...initArgs, ...gradleArgs], {
    cwd: androidDir,
    env: {
      ANDROID_HOME: sdk,
      ...(java.home ? { JAVA_HOME: java.home } : {}),
      ...(gradleHome ? { GRADLE_USER_HOME: gradleHome } : {}),
    },
  });
  const apk = apkPath(variant);
  if (!existsSync(apk)) fail('构建结束但没有找到 APK：' + apk);
  const bytes = statSync(apk).size;
  const sha256 = createHash('sha256').update(readFileSync(apk)).digest('hex');
  log('完成：' + apk);
  log('大小：' + (bytes / 1024 / 1024).toFixed(1) + ' MiB（' + bytes + ' 字节）');
  log('SHA-256：' + sha256);
  if (!release) {
    log('提示：debug 包未内嵌 JS，需要 Metro 运行并 adb reverse tcp:8081 tcp:8081；独立安装请用 --release。');
  }
}

main();
