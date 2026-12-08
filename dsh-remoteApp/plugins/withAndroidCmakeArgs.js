// Config plugin: 让 Android 构建在 `expo prebuild` 重新生成工程后仍带上
// Windows 长路径修复。
//
// React Native / CMake 在北向构建目录下生成的对象文件路径会超过 Windows 的
// 260 字符限制，Ninja 会报 "filename too long"。把 CMAKE_OBJECT_PATH_MAX 写进
// defaultConfig.externalNativeBuild，生成工程才有这个上限；直接改 generated
// android/app/build.gradle 会在下次 prebuild 时丢失，所以必须由插件注入。
//
// 该参数对其他平台无副作用，因此在所有平台都注入。

const { withAppBuildGradle } = require('expo/config-plugins');

const CMAKE_ARG = '-DCMAKE_OBJECT_PATH_MAX=240';
const MARKER = 'dsh-remote-cmake-object-path';

function withAndroidCmakeObjectPath(config) {
  return withAppBuildGradle(config, (config) => {
    const contents = config.modResults.contents;
    if (contents.includes(CMAKE_ARG)) return config;

    // Groovy DSL 允许多次配置同一个 android/defaultConfig 块，追加在文件末尾
    // 比在已有 defaultConfig 内部做字符串手术更稳，且与 RN 模板写法兼容。
    config.modResults.contents =
      contents.trimEnd() +
      `

// ${MARKER}: Windows 上 RN/CMake 对象文件路径会超过 260 字符（Ninja 报
// "filename too long"）。为 CMake 构建放宽路径上限；其他平台无影响。
android {
    defaultConfig {
        externalNativeBuild {
            cmake {
                arguments "${CMAKE_ARG}"
            }
        }
    }
}
`;
    return config;
  });
}

module.exports = withAndroidCmakeObjectPath;
