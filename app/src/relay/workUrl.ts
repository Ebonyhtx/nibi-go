// WORK 形态与自建中继（BYO-Relay / 局域网 / Tailscale）地址解析与安全校验。
//
// 纯函数模块：禁止 import react-native / expo-*，保证 Node Vitest 可直接单测（AGENTS 规则 4）。
// 安全纪律：
//   - 默认零官服（空 origin 返回空字符串，不回退任何中心化域名）；
//   - 公网地址强制加密（https:// / wss://），仅回环、局域网私网与 Tailscale（100.64.0.0/10、*.ts.net）
//     允许明文 http:// / ws://；
//   - 二维码解析严禁接受明文长期 JWT / access_token / token / 旧版 hash / t 参数。

import { parseDesktopQr, qrEndpointOrigin } from "@nibi-go/relay-client";

/** 自建远控 Web 页路径。 */
export const WORK_WEB_PATH = "/remote/v4";

/** Relay V2 WebSocket 默认路径。 */
export const RELAY_WS_PATH = "/api/v1/remote/ws2";

export type RelayHostKind = "loopback" | "lan" | "tailscale" | "public";

export interface NormalizedRelayTarget {
  /** 归一化 HTTP(S) origin（无尾斜杠），如 https://relay.example.com 或 http://192.168.1.10:8787 */
  httpOrigin: string;
  /** 归一化 WebSocket URL，如 wss://relay.example.com/api/v1/remote/ws2 */
  wsUrl: string;
  /** 自建远控 Web UI 地址，如 https://relay.example.com/remote/v4 */
  workUrl: string;
  /** 网络分类：回环 / 局域网 / Tailscale / 公网 */
  hostKind: RelayHostKind;
}

export type ManualRelayParseResult =
  | { ok: true; target: NormalizedRelayTarget }
  | { ok: false; reason: string };

export interface ByoQrTarget extends NormalizedRelayTarget {
  deviceSid?: string;
  deviceMid?: string;
  deviceName?: string;
  appVersion?: string;
  /** 一次性 CSPRNG 配对凭证（非长期 JWT，仅单次配对使用）。 */
  pairCode?: string;
}

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u;
const FORBIDDEN_QUERY_SECRETS = ["jwt", "access_token", "token", "bearer", "hash", "t"] as const;

function parseIpv4(hostname: string): [number, number, number, number] | null {
  const match = IPV4_RE.exec(hostname);
  if (!match) return null;
  const octets = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!];
}

/** 识别主机所属网络类型：回环、局域网（RFC 1918 / mDNS）、Tailscale（100.64.0.0/10 / *.ts.net）或公网。 */
export function classifyRelayHost(rawHostname: string): RelayHostKind {
  const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/gu, "");
  if (!host) return "public";
  if (host === "localhost" || host === "::1" || host === "10.0.2.2") return "loopback";
  if (host.endsWith(".ts.net")) return "tailscale";
  if (host.startsWith("fd7a:115c:a1e0:")) return "tailscale";
  if (host.endsWith(".local") || host.endsWith(".lan") || host.endsWith(".internal")) return "lan";

  const ip = parseIpv4(host);
  if (!ip) return "public";
  const [a, b] = ip;
  if (a === 127) return "loopback";
  // Tailscale CGNAT 地址段：100.64.0.0/10 (100.64.0.0 – 100.127.255.255)
  if (a === 100 && b >= 64 && b <= 127) return "tailscale";
  // RFC 1918 局域网私网 + 链路本地 169.254.0.0/16
  if (a === 10) return "lan";
  if (a === 192 && b === 168) return "lan";
  if (a === 172 && b >= 16 && b <= 31) return "lan";
  if (a === 169 && b === 254) return "lan";
  return "public";
}

function isPrivateOrOverlay(kind: RelayHostKind): boolean {
  return kind === "loopback" || kind === "lan" || kind === "tailscale";
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(0, end);
}

/** WORK 载体的加载地址；显式环境变量优先，未配置端点时返回空字符串（零默认官服）。 */
export function resolveWorkUrl(endpointOrigin: string): string {
  const explicit = process.env.EXPO_PUBLIC_NIBI_WORK_URL?.trim();
  if (explicit) return explicit;
  const trimmed = stripTrailingSlashes(endpointOrigin.trim());
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    const httpProtocol =
      parsed.protocol === "ws:"
        ? "http:"
        : parsed.protocol === "wss:"
          ? "https:"
          : parsed.protocol;
    if (httpProtocol !== "http:" && httpProtocol !== "https:") return "";
    return `${httpProtocol}//${parsed.host}${WORK_WEB_PATH}`;
  } catch {
    return `${trimmed}${WORK_WEB_PATH}`;
  }
}

/** 该 URL 是否与给定端点 origin 同源（决定 WebView 内跳转策略 / cookie 共享范围）。 */
export function isNibiOrigin(url: string, endpointOrigin: string): boolean {
  if (!endpointOrigin.trim()) return false;
  try {
    return new URL(url).origin === new URL(endpointOrigin).origin;
  } catch {
    return false;
  }
}

function inferDefaultScheme(raw: string): string {
  const hostCandidate = raw.split(/[/?#]/u)[0]?.split(":")[0] ?? "";
  const kind = classifyRelayHost(hostCandidate);
  // 局域网/回环/Tailscale 裸 IPv4 常用 ws://直连；公网或 *.ts.net 默认 wss://
  if (kind === "loopback" || kind === "lan") return "ws://";
  if (kind === "tailscale" && parseIpv4(hostCandidate.toLowerCase()) !== null) return "ws://";
  return "wss://";
}

/**
 * 校验并归一化用户手动输入的自建中继 / 局域网 / Tailscale 地址：
 * - 支持 `wss://...`、`https://...`、局域网 `ws://192.168.x.x:port`、Tailscale `ws://100.x.y.z:port` / `wss://*.ts.net`；
 * - 拒绝非 http(s)/ws(s) 协议、内嵌账号密码或 query 中夹带长期 JWT/Token；
 * - 公网主机强制要求 TLS（`wss://` 或 `https://`）。
 */
export function normalizeManualRelayInput(rawUrl: string): ManualRelayParseResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, reason: "请输入自建中继或桌面端地址（wss:// / 局域网 / Tailscale）" };
  }

  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(trimmed)
    ? trimmed
    : `${inferDefaultScheme(trimmed)}${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, reason: "地址格式无效，请检查协议、主机名与端口" };
  }

  if (
    parsed.protocol !== "wss:" &&
    parsed.protocol !== "ws:" &&
    parsed.protocol !== "https:" &&
    parsed.protocol !== "http:"
  ) {
    return { ok: false, reason: "只支持 wss://、ws://、https:// 或 http:// 地址" };
  }

  if (!parsed.hostname) {
    return { ok: false, reason: "地址缺少有效主机名或 IP" };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: "请勿在 URL 中嵌入用户名或密码，请使用下方可选 Bearer Token" };
  }

  for (const key of FORBIDDEN_QUERY_SECRETS) {
    if (parsed.searchParams.has(key)) {
      return { ok: false, reason: `请勿在 URL 参数中明文携带 ${key}，请使用配对码或 Bearer Token 输入框` };
    }
  }

  const hostKind = classifyRelayHost(parsed.hostname);
  const isSecure = parsed.protocol === "wss:" || parsed.protocol === "https:";
  if (!isSecure && !isPrivateOrOverlay(hostKind)) {
    return {
      ok: false,
      reason: "公网中继必须使用加密的 wss:// 或 https://（仅局域网与 Tailscale 允许 ws:// / http://）",
    };
  }

  const httpProtocol = isSecure ? "https:" : "http:";
  const wsProtocol = isSecure ? "wss:" : "ws:";
  const httpOrigin = `${httpProtocol}//${parsed.host}`;

  const cleanPath = stripTrailingSlashes(parsed.pathname);
  const isExplicitWsInput = parsed.protocol === "ws:" || parsed.protocol === "wss:";
  const wsPath =
    isExplicitWsInput && cleanPath && cleanPath !== "/"
      ? cleanPath
      : cleanPath.endsWith("/ws") || cleanPath.endsWith("/ws2")
        ? cleanPath
        : RELAY_WS_PATH;

  return {
    ok: true,
    target: {
      httpOrigin,
      wsUrl: `${wsProtocol}//${parsed.host}${wsPath}`,
      workUrl: `${httpOrigin}${WORK_WEB_PATH}`,
      hostKind,
    },
  };
}

/**
 * 解析扫码获取的 BYO-Relay / 局域网 / Tailscale 二维码内容：
 * - 自动提取用户自建中继地址、deviceSid 与一次性 CSPRNG 配对凭证（pairCode）；
 * - 严格拒绝包含明文长期 JWT/access_token/token/hash/t 的二维码；
 * - 公网主机同样强制 TLS（https:// / wss://）。
 */
export function parseByoQrPayload(raw: string): ByoQrTarget | null {
  const qr = parseDesktopQr(raw);
  if (!qr) return null;

  const candidateUrl = qr.relayWsUrl ?? qrEndpointOrigin(raw);
  if (!candidateUrl) return null;

  const normalized = normalizeManualRelayInput(candidateUrl);
  if (!normalized.ok) return null;

  return {
    ...normalized.target,
    ...(qr.deviceSid ? { deviceSid: qr.deviceSid } : {}),
    ...(qr.deviceMid ? { deviceMid: qr.deviceMid } : {}),
    ...(qr.deviceName ? { deviceName: qr.deviceName } : {}),
    ...(qr.appVersion ? { appVersion: qr.appVersion } : {}),
    ...(qr.pairCode ? { pairCode: qr.pairCode } : {}),
  };
}
