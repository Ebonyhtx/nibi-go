// 配对双路径（D8）的手机侧原语：QR 解析 / 一次性 token / 设备列表 / 持久凭据。
// 面向 BYO-Relay（用户自建中继）、局域网直连（192.168.x.x / 10.x.x.x）与 Tailscale（100.x.y.z / *.ts.net）。
// 凭据纪律：可选 Bearer Token 与一次性 CSPRNG 配对凭证均不进日志，长期 JWT 绝不进二维码。
import {
  parseWebRemoteControlExternalQrParams,
  parseWebRemoteControlRelayV2HttpResponse,
  WEB_REMOTE_CONTROL_RELAY_V2_HTTP,
  WebRemoteControlV2ConnectionError,
  type WebRemoteControlRelayV2Device,
  type WebRemoteControlV2QrParams,
} from "@nibi-go/shared-extract";

import type { PairCredential, PairCredentialStore } from "./types";

// 兼容缺 AbortSignal.any/timeout/throwIfAborted 的运行时（RN Hermes，§05 浏览器 HTTP 取消兼容）：
// 请求作用域 AbortController，把调用方取消与 15s 期限接到同一信号；finally 清理。
const RELAY_HTTP_TIMEOUT_MS = 15_000;

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(0, end);
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

async function relayFetchEnvelope(
  url: string,
  bearerToken: string,
  method: "GET" | "POST",
  body: unknown,
  signal: AbortSignal,
  fetchImpl: FetchLike,
): Promise<unknown> {
  const controller = new AbortController();
  const onCallerAbort = () => controller.abort();
  if (signal.aborted) controller.abort();
  else signal.addEventListener("abort", onCallerAbort);
  const timer = setTimeout(() => controller.abort(), RELAY_HTTP_TIMEOUT_MS);
  try {
    const trimmedBearer = bearerToken.trim();
    const response = await fetchImpl(url, {
      method,
      headers: {
        ...(trimmedBearer ? { Authorization: `Bearer ${trimmedBearer}` } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    // HTTP 错误只保留分类，不透传正文/JWT/token（凭据纪律）
    if (response.status === 401) throw new WebRemoteControlV2ConnectionError("auth-required");
    if (response.status >= 400 && response.status < 500)
      throw new WebRemoteControlV2ConnectionError("relay-unavailable");
    if (response.status >= 500)
      throw new WebRemoteControlV2ConnectionError("relay-unavailable", true);
    let envelope: unknown;
    try {
      envelope = await response.json();
    } catch {
      throw new WebRemoteControlV2ConnectionError("relay-unavailable", true);
    }
    return envelope;
  } catch (error) {
    if (error instanceof WebRemoteControlV2ConnectionError) throw error;
    // 网络失败/中止：调用方主动取消原样上抛，其余按可重试网络错误
    if (controller.signal.aborted && signal.aborted) throw error;
    throw new WebRemoteControlV2ConnectionError("relay-unavailable", true);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onCallerAbort);
  }
}

async function parseSuccessEnvelope<T>(
  operation: "token" | "list",
  envelope: unknown,
): Promise<T> {
  const parsed = parseWebRemoteControlRelayV2HttpResponse(operation, envelope);
  // 成功信封 code:0（带 data）；失败信封 code≠0（HTTP 200 业务失败，§02：必须同时检查状态与业务 code）
  if (!parsed || parsed.code !== 0)
    throw new WebRemoteControlV2ConnectionError("relay-unavailable", true);
  return (parsed as unknown as { data: T }).data;
}

/**
 * POST /remote/token {role: terminal[, pair_code]}——一次性 token，60s 有效，升级前原子消费。
 * 支持可选 Bearer Token（自建认证中继）与一次性 CSPRNG pairCode（局域网/Tailscale/无账号自建中继）。
 */
export async function requestTerminalToken(
  origin: string,
  bearerToken: string,
  signal: AbortSignal,
  fetchImpl: FetchLike = globalThis.fetch,
  pairCode?: string,
): Promise<{ token: string; expiresIn: number }> {
  const trimmedPairCode = pairCode?.trim();
  const envelope = await relayFetchEnvelope(
    `${stripTrailingSlashes(origin)}${WEB_REMOTE_CONTROL_RELAY_V2_HTTP.token.path}`,
    bearerToken,
    "POST",
    { role: "terminal", ...(trimmedPairCode ? { pair_code: trimmedPairCode } : {}) },
    signal,
    fetchImpl,
  );
  const data = await parseSuccessEnvelope<{ token: string; expires_in: number }>("token", envelope);
  return { token: data.token, expiresIn: data.expires_in };
}

/** GET /remote/device——自建中继在线设备列表（§06 落点与展示在 App 层编排）。 */
export async function listDevices(
  origin: string,
  bearerToken: string,
  signal: AbortSignal,
  fetchImpl: FetchLike = globalThis.fetch,
): Promise<WebRemoteControlRelayV2Device[]> {
  const envelope = await relayFetchEnvelope(
    `${stripTrailingSlashes(origin)}${WEB_REMOTE_CONTROL_RELAY_V2_HTTP.list.path}`,
    bearerToken,
    "GET",
    undefined,
    signal,
    fetchImpl,
  );
  return parseSuccessEnvelope<WebRemoteControlRelayV2Device[]>("list", envelope);
}

const ALLOWED_QR_SCHEMES = new Set(["http:", "https:", "ws:", "wss:", "nibigo:"]);

/**
 * 解析桌面二维码内容（支持 https/http/wss/ws/nibigo URL）：
 * - 带 hash/t/jwt/access_token/token 等敏感或历史参数的链接一律拒绝（返回 null）；
 * - 支持一次性 CSPRNG 配对凭证（pair_code/pair_ticket/ticket/code）与自定义中继 relay/ws 参数。
 */
export function parseDesktopQr(raw: string): WebRemoteControlV2QrParams | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (!ALLOWED_QR_SCHEMES.has(url.protocol)) return null;
  if (url.hash && /(?:^|[#&])(?:jwt|access_token|token|bearer)=/iu.test(url.hash)) {
    return null;
  }
  return parseWebRemoteControlExternalQrParams(url.searchParams);
}

/**
 * 从二维码提取中继 HTTP(S) endpoint origin（支持 https://、局域网 http://192.168.x.x:port、
 * Tailscale http://100.x.y.z:port / https://host.ts.net、ws(s):// 及 nibigo://?relay=...）。
 */
export function qrEndpointOrigin(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return undefined;
  }
  if (url.protocol === "http:" || url.protocol === "https:") {
    return url.origin;
  }
  if (url.protocol === "ws:") {
    return `http://${url.host}`;
  }
  if (url.protocol === "wss:") {
    return `https://${url.host}`;
  }
  if (url.protocol === "nibigo:") {
    const embedded =
      url.searchParams.get("relay") ??
      url.searchParams.get("ws") ??
      url.searchParams.get("origin");
    if (embedded) return qrEndpointOrigin(embedded);
  }
  return undefined;
}

/** 配对双路径（D8）的凭据编排：扫码目标覆盖持久凭据并落库；无扫码 → 用持久凭据免扫重连。 */
export class PairingFlow {
  constructor(private readonly store: PairCredentialStore) {}

  async resolveTarget(
    scanned: { qr: WebRemoteControlV2QrParams; origin: string; relayWsUrl?: string } | null,
    userId?: string,
  ): Promise<PairCredential | undefined> {
    if (scanned?.qr.deviceSid) {
      const relayWsUrl = scanned.relayWsUrl ?? scanned.qr.relayWsUrl;
      const credential: PairCredential = {
        deviceSid: scanned.qr.deviceSid,
        deviceMid: scanned.qr.deviceMid,
        deviceName: scanned.qr.deviceName,
        appVersion: scanned.qr.appVersion,
        endpointOrigin: scanned.origin,
        ...(relayWsUrl ? { relayWsUrl } : {}),
        userId,
        savedAt: Date.now(),
      };
      await this.store.save(credential);
      return credential;
    }
    return this.store.load();
  }

  /** 仅 链接过期/凭据到期/设备被删 三类情况重配对（D8）——由调用方在归属失败等场景触发。 */
  async forget(): Promise<void> {
    await this.store.clear();
  }
}
