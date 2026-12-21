# app/ 开发规则

本目录是 NIBI-GO 的 **Android-only** Expo SDK 58 / React Native 0.88 应用（`@nibi-go/app`），使用 pnpm workspace。全局架构、安全与验证纪律见 [根 AGENTS.md](../AGENTS.md)。

## 命令（在仓库根执行；也可在 `app/` 内直接 `pnpm ...`）

```bash
pnpm install                                   # 不要用 npm/yarn/bun（锁 pnpm 10.33.2 / Node 24.22.2）
pnpm --filter @nibi-go/app typecheck           # tsc --noEmit
pnpm --filter @nibi-go/app test                # Vitest
pnpm --filter @nibi-go/app start               # Metro
pnpm --filter @nibi-go/app exec expo run:android  # 本地 prebuild + Gradle 构建并安装
```

- 本应用含自定义原生模块（`modules/kernel-host`、`nibi-phone`、`nibi-updater` 等），**不能用 Expo Go**；也不使用 EAS 云构建/OTA。
- 原生模块构建前置与产物校验：`node scripts/android-kernel/build.mjs`、`node scripts/android-runtime/build.mjs`、`node scripts/android-runtimes/build.mjs`（分工见根 AGENTS.md 与 `modules/kernel-host/README.md`）。
- Windows 本地 Android 构建的 MAX_PATH 处理见根 AGENTS.md。

## 约定

- 使用 **Expo Router**：路由在 `src/app/`，`_layout.tsx` 定义导航；非路由组件、hooks、工具放在 `src/app/` 之外。
- `app/android/` 是 `expo prebuild` 生成目录（gitignore），**不手改**；原生配置改 `app.json` 或 `app/plugins/with*.js`。
- 只面向 Android（targetSdk 36，无 root / rootfs / PRoot）；不要按 iOS 或 Expo Go 假设写代码。
- 原生行为只在 `app/modules/*` 实现；`packages/*` 保持纯 TS、可在 Node 单测（D11/D12，见根 AGENTS.md）。
- 不确定 Expo / React Native API 时，先查与 `package.json` 中 `expo` 大版本匹配的官方文档，不要凭训练记忆。
- 修改后至少跑 typecheck 与相关 Vitest；无障碍、jniLibs/symlink exec、shell/Node/Python 等真机项未执行时在提交说明里明确标注。
