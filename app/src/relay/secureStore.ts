// 凭据与自建中继配置持久化（AGENTS 规则 14：凭据不进对话/日志/备份/插件目录）。
// 可选 Bearer Token、配对目标与自建中继地址均存放在 expo-secure-store（Android Keystore 加密，
// 不进云备份）；一次性 CSPRNG 配对码绝不持久化落盘。
import * as SecureStore from "expo-secure-store";

import type { PairCredential, PairCredentialStore } from "@nibi-go/relay-client";

const TOKEN_KEY = "nibi.go.tokens";
const PAIR_KEY = "nibi.go.pair";
const RELAY_CONFIG_KEY = "nibi.go.relay.config";

export interface StoredTokenSet {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  displayName?: string;
}

export interface StoredRelayConfig {
  /** 用户自建中继或局域网/Tailscale 端点的 HTTP(S) origin */
  endpointOrigin: string;
  /** 显式 WebSocket URL（可选，支持自定义路径或端口） */
  relayWsUrl?: string;
  /** 最近连接的目标桌面 device_sid */
  deviceSid?: string;
  deviceMid?: string;
  deviceName?: string;
  updatedAt: number;
}

async function readJson<T>(key: string): Promise<T | undefined> {
  const raw = await SecureStore.getItemAsync(key).catch(() => null);
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

async function writeJson(key: string, value: unknown): Promise<void> {
  await SecureStore.setItemAsync(key, JSON.stringify(value)).catch(() => {
    // 写入失败不阻断流程（存储失败静默，内存态仍有效）
  });
}

export const tokenStore = {
  load: () => readJson<StoredTokenSet>(TOKEN_KEY),
  save: (tokens: StoredTokenSet) => writeJson(TOKEN_KEY, tokens),
  clear: () => SecureStore.deleteItemAsync(TOKEN_KEY).catch(() => {}),
};

export const pairCredentialStore: PairCredentialStore = {
  load: () => readJson<PairCredential>(PAIR_KEY),
  save: (credential) => writeJson(PAIR_KEY, credential),
  clear: () => SecureStore.deleteItemAsync(PAIR_KEY).catch(() => {}),
};

export const relayConfigStore = {
  load: () => readJson<StoredRelayConfig>(RELAY_CONFIG_KEY),
  save: (config: StoredRelayConfig) => writeJson(RELAY_CONFIG_KEY, config),
  clear: () => SecureStore.deleteItemAsync(RELAY_CONFIG_KEY).catch(() => {}),
};
