// V2 二维码契约——WebRemoteControlV2QrParams + build/parse（D7 + BYO-Relay 扩展）。
// 安全纪律：二维码只承载自建中继/路由提示与一次性 CSPRNG 配对凭证（pair_code/ticket），
// 严禁在 query 中明文携带长期 JWT、access_token、token 或旧版 hash/t。
export interface WebRemoteControlV2QrParams {
  deviceSid?: string;
  deviceMid?: string;
  deviceName?: string;
  appVersion?: string;
  /** 一次性 CSPRNG 配对凭证（仅用于单次配对换票，禁止承载长期 JWT）。 */
  pairCode?: string;
  /** 可选显式自建中继 WebSocket URL（当二维码通过 relay/ws 参数指定自定义路径时）。 */
  relayWsUrl?: string;
}

export type BuildWebRemoteControlExternalQrUrlOptions = WebRemoteControlV2QrParams & {
  baseUrl: string;
};

function readNonEmptySearchParam(params: URLSearchParams, name: string): string | undefined {
  const value = params.get(name)?.trim();
  return value ? value : undefined;
}

/** 禁止出现在二维码 query 中的敏感/历史字段（防止明文长期 JWT 或旧凭据泄漏）。 */
const FORBIDDEN_QR_PARAMS = ["hash", "t", "jwt", "access_token", "token", "bearer"] as const;

export function buildWebRemoteControlExternalQrUrl({
  baseUrl,
  deviceSid,
  deviceMid,
  deviceName,
  appVersion,
  pairCode,
  relayWsUrl,
}: BuildWebRemoteControlExternalQrUrlOptions): string {
  const url = new URL(baseUrl);
  if (deviceSid !== undefined) url.searchParams.set("sid", deviceSid);
  // 历史凭据与长期令牌字段只允许清除，绝不写入二维码。
  for (const forbidden of FORBIDDEN_QR_PARAMS) {
    url.searchParams.delete(forbidden);
  }

  if (deviceMid?.trim()) {
    url.searchParams.set("mid", deviceMid);
  }
  if (deviceName?.trim()) {
    url.searchParams.set("name", deviceName);
  }
  if (appVersion?.trim()) {
    url.searchParams.set("app_version", appVersion);
  }
  if (pairCode?.trim()) {
    url.searchParams.set("pair_code", pairCode.trim());
  }
  if (relayWsUrl?.trim()) {
    url.searchParams.set("relay", relayWsUrl.trim());
  }
  return url.toString();
}

export function parseWebRemoteControlExternalQrParams(
  params: URLSearchParams,
): WebRemoteControlV2QrParams | null {
  for (const forbidden of FORBIDDEN_QR_PARAMS) {
    if (params.has(forbidden)) return null;
  }
  const result: WebRemoteControlV2QrParams = {};
  for (const [key, param] of [
    ["deviceSid", "sid"],
    ["deviceMid", "mid"],
    ["deviceName", "name"],
    ["appVersion", "app_version"],
  ] as const) {
    const value = readNonEmptySearchParam(params, param);
    if (value) result[key] = value;
  }
  const pairCode =
    readNonEmptySearchParam(params, "pair_code") ??
    readNonEmptySearchParam(params, "pair_ticket") ??
    readNonEmptySearchParam(params, "ticket") ??
    readNonEmptySearchParam(params, "code");
  if (pairCode) result.pairCode = pairCode;

  const relayWsUrl =
    readNonEmptySearchParam(params, "relay") ?? readNonEmptySearchParam(params, "ws");
  if (relayWsUrl) result.relayWsUrl = relayWsUrl;

  return result;
}
