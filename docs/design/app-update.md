# 应用内更新（APK）链路

> 状态：现行开源去中心化口径。默认直连 GitHub Releases（`Ebonyhtx/nibi-go`），同时保留可选的自定义 Ed25519 签名清单（`EXPO_PUBLIC_NIBI_UPDATE_MANIFEST`）。

## 1. 目标

- 默认直接走 **GitHub Releases**（`https://api.github.com/repos/Ebonyhtx/nibi-go/releases/latest`）；
- 支持构建期通过 `EXPO_PUBLIC_NIBI_UPDATE_MANIFEST` 显式配置自建/镜像 Ed25519 签名清单 `update.json`（失败时自动回退 GitHub Releases）；
- 签名清单先验 Ed25519 签名，APK 下载后必验 SHA-256（无摘要 fail-closed 拒装），安装时由 Android 校验发布证书签名连续性；
- 不做自动下载；自动检查可在设置页随时关闭。

## 2. 默认源与可选自定义清单

默认 GitHub Releases 地址：

```
https://api.github.com/repos/Ebonyhtx/nibi-go/releases/latest
https://github.com/Ebonyhtx/nibi-go/releases/download/v<version>/app-release.apk
```

可选自建签名清单布局（通过 `EXPO_PUBLIC_NIBI_UPDATE_MANIFEST` 启用）：

```
https://updates.example.com/nibi-go-app/update.json
https://updates.example.com/nibi-go-app/update.json.sig
https://updates.example.com/nibi-go-app/apk/nibi-go-<versionCode>-<version>.apk
```

APK 路径带 `versionCode`，**永不覆盖**；只更新 `update.json` / `.sig`。

## 3. 可选签名清单 update.json

```json
{
  "schemaVersion": 1,
  "kind": "nibi-go-app-update",
  "generatedAt": "2026-11-25T00:00:00.000Z",
  "version": "0.1.9",
  "versionCode": 10,
  "minVersionCode": 9,
  "notes": "本次更新……",
  "apk": {
    "sha256": "<64 hex>",
    "size": 115039038,
    "urls": [
      "https://updates.example.com/nibi-go-app/apk/nibi-go-10-0.1.9.apk",
      "https://github.com/Ebonyhtx/nibi-go/releases/download/v0.1.9/app-release.apk"
    ]
  }
}
```

- Ed25519 detached 签名：对 `update.json` 原始字节签名，`.sig` 为 128 位 hex；
- `versionCode` 必填且必须前进；`minVersionCode` 用于强制升级；
- 清单上限 64 KiB，只接受 `https://`。

## 4. 客户端检查

`checkForUpdate()` 返回三态：

1. 若构建期显式配置了 `EXPO_PUBLIC_NIBI_UPDATE_MANIFEST`：先拉取自定义签名清单与 `.sig`（5 秒，带时间戳避开缓存）→ 验签 + schema + `versionCode` 比较；失败则回退 GitHub Releases；
2. 默认路径（未配置自定义清单）：直接请求 `https://api.github.com/repos/<repo>/releases/latest`（8 秒，默认 `Ebonyhtx/nibi-go`）；
3. 全部失败返回 `status: "error"`，设置页显示“检查失败”，不伪装成“已是最新”。

自动检查：

- 设置页开关「自动检查更新」，默认开；
- 开：启动 5 秒后静默检查一次；回前台且距上次超过 24 小时再查；只显示红点，不自动下载；
- 关：完全不自动发检查请求；手动“检查更新”始终可用。

## 5. 下载与安装

- 下载域名白名单默认仅放行 `github.com`、`objects.githubusercontent.com`、`release-assets.githubusercontent.com`（若显式配置了自定义签名清单，则额外放行该清单主机名）；
- 原生 `nibi-updater.downloadApk`：写 `<dest>.part`，支持 Range 断点续传、完成后流式 SHA-256 校验，不符立即删除；
- `FileProvider` + `PackageInstaller` 调起系统安装器，Android 强制校验同包名与同签名证书连续性。

## 6. 信任链

```
GitHub Release asset digest（或自定义 update.json 的 Ed25519 签名）
  → APK SHA-256 强校验（fail-closed）
    → Android APK 签名证书连续性校验
```

## 7. 发布流程

`scripts/release.mjs`：

1. 版本号与 `versionCode` 同时前进；
2. 门禁/测试/typecheck；
3. release 构建 + keystore 验签 + 本地 SHA-256；
4. **GitHub Release 必须创建**，上传 `app-release.apk` 并核对 asset `digest`；
5. 若运维显式提供自定义静态发布环境变量（`NIBI_RELEASE_CDN_BASE` + `NIBI_RELEASE_CDN_SSH` + `NIBI_RELEASE_CDN_OSS_PREFIX` + `NIBI_RELEASE_CDN_OSS_CONF`），再额外同步自定义签名清单；未配置时仅发布 GitHub Releases。
