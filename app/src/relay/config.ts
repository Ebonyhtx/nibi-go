// 构建期/运行时中继端点配置（开源去中心化口径：零默认官方中继域名）。
// 若未通过环境变量或 NIBI-WORK 界面显式配置自建中继/局域网/Tailscale 地址，本模块返回空字符串，
// 客户端保持完全本地运行，不向任何默认服务器发起后台请求。
import Constants from "expo-constants";

import {
  DEFAULT_NIBI_ENDPOINT_ORIGIN,
  DEFAULT_WEB_REMOTE_CONTROL_RELAY_WS_URL,
  WEB_REMOTE_CONTROL_RELAY_V2_WS_PATH,
} from "@nibi-go/shared-extract";

import { buildRedirectUri } from "./redirectUri";

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(0, end);
}

/** 可选构建期覆盖的自建中继 origin（缺省为空，零默认官服）。 */
export const ENDPOINT_ORIGIN = stripTrailingSlashes(
  process.env.EXPO_PUBLIC_NIBI_ENDPOINT_ORIGIN?.trim() || DEFAULT_NIBI_ENDPOINT_ORIGIN,
);

/** 是否已配置有效的中继端点。 */
export function hasConfiguredRelayEndpoint(endpointOrigin: string = ENDPOINT_ORIGIN): boolean {
  return endpointOrigin.trim().length > 0;
}

/**
 * 计算 Relay V2 WebSocket 地址：
 * - 显式提供 `explicitWsUrl` 或构建期 `EXPO_PUBLIC_NIBI_RELAY_WS_URL` 时优先使用；
 * - 否则按自建中继 `endpointOrigin` 推导（`http(s)` → `ws(s)` + `/api/v1/remote/ws2`）；
 * - 未配置时返回空字符串，绝不回退任何官服。
 */
export function relayWsUrlFor(
  endpointOrigin: string = ENDPOINT_ORIGIN,
  explicitWsUrl?: string,
): string {
  const direct = explicitWsUrl?.trim() || process.env.EXPO_PUBLIC_NIBI_RELAY_WS_URL?.trim();
  if (direct) return direct;
  const origin = stripTrailingSlashes(endpointOrigin.trim());
  if (!origin) return DEFAULT_WEB_REMOTE_CONTROL_RELAY_WS_URL;
  if (/^wss?:\/\//iu.test(origin)) {
    try {
      const parsed = new URL(origin);
      const cleanPath = stripTrailingSlashes(parsed.pathname);
      if (cleanPath && cleanPath !== "/") return origin;
      return `${parsed.protocol}//${parsed.host}${WEB_REMOTE_CONTROL_RELAY_V2_WS_PATH}`;
    } catch {
      return origin;
    }
  }
  return `${origin.replace(/^http/iu, "ws")}${WEB_REMOTE_CONTROL_RELAY_V2_WS_PATH}`;
}

/** 应用自定义 scheme 深链回调（`<scheme>://login`）。 */
export const REDIRECT_URI = buildRedirectUri(Constants.expoConfig?.scheme);
