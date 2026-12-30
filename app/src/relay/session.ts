// RelaySession——App 侧 BYO-Relay / 局域网 / Tailscale 配对与连接编排：
// PairingFlow（D8）+ RelayTransport（A1-1）+ SecureDataChannel（E2E 握手 A3）+ ChatSession（A2-6）。
// 零默认官服原则：未配置自建中继或局域网/Tailscale 地址时绝不发起任何后台网络请求。
// 凭据纪律：一次性 CSPRNG 配对凭证仅驻留内存并在首次建连时单次消费；可选 Bearer Token 仅存 Keystore，
// 永不打日志、永不拼入 URL query。
import "./cryptoPolyfill";

import { AppState } from "react-native";

import { startKeepAlive, stopKeepAlive } from "nibi-keepalive";

import { ensureNotificationSetup } from "./notifications";

import {
  WebRemoteControlV2ConnectionError,
  type WebRemoteControlRelayV2Device,
} from "@nibi-go/shared-extract";
import {
  PairingFlow,
  RelayTransport,
  SecureDataChannel,
  listDevices,
  requestTerminalToken,
  type ConnState,
  type PairCredential,
  type RelayJson,
  type TerminalTransportErrorKind,
} from "@nibi-go/relay-client";

import { pickText } from "../i18n";
import { ENDPOINT_ORIGIN, relayWsUrlFor } from "./config";
import { NibiAuthProvider } from "./auth";
import { ChatSession } from "./chat";
import {
  pairCredentialStore,
  relayConfigStore,
  tokenStore,
  type StoredRelayConfig,
} from "./secureStore";
import {
  normalizeManualRelayInput,
  parseByoQrPayload,
  type NormalizedRelayTarget,
} from "./workUrl";
import { createRnSocketFactory } from "./wsAdapter";

export interface SessionError {
  kind: TerminalTransportErrorKind | "invalid-qr" | "invalid-config";
  message: string;
}

export interface SessionSnapshot {
  /** 是否已保存可选 Bearer Token */
  loggedIn: boolean;
  displayName?: string;
  /** 用户配置的自建中继 / 局域网 / Tailscale 端点（未配置时为 undefined） */
  relayConfig?: StoredRelayConfig;
  credential?: PairCredential;
  connState: ConnState;
  /** E2E 信封状态（D9：secure=密文；plaintext=对端不支持协商的降级；UI 必须明示）。 */
  encryption: "idle" | "negotiating" | "secure" | "plaintext";
  error: SessionError | null;
}

export interface ManualConnectParams {
  rawUrl: string;
  /** 可选目标桌面 device_sid 或配对码（至少提供一项以启动原生 Relay V2 直连） */
  deviceSid?: string;
  /** 可选一次性 CSPRNG 配对凭证（仅驻留内存、单次消费，不落盘） */
  pairCode?: string;
  /** 可选 Bearer Token（Keystore 加密保存；传 "" 则清除已有 Token，传 undefined 保持不变） */
  bearerToken?: string;
  deviceName?: string;
}

export type ManualConnectOutcome =
  | { ok: true; target: NormalizedRelayTarget; startedTransport: boolean }
  | { ok: false; message: string };

function errorTextFor(kind: string): string {
  switch (kind) {
    case "auth-required":
      return pickText(
        "自建中继要求鉴权，请检查一次性配对码或可选 Bearer Token",
        "Self-hosted relay requires authorization. Check your pairing code or optional Bearer Token.",
      );
    case "device-not-owned":
      return pickText(
        "中继拒绝了该设备配对，请重新扫码或核对设备 ID",
        "Relay rejected pairing for this device. Rescan the QR code or verify the device ID.",
      );
    case "invalid-mobile-connection":
      return pickText(
        "连接参数无效，请扫描桌面端最新二维码或检查中继地址",
        "Invalid connection parameters. Scan the latest desktop QR code or check the relay URL.",
      );
    case "session-conflict":
      return pickText(
        "已在其他设备连接此桌面（会话冲突）",
        "Another device is already connected to this desktop (session conflict)",
      );
    case "relay-unavailable":
      return pickText(
        "无法连接自建中继，请确认地址可达（局域网 / Tailscale / WSS）",
        "Unable to reach relay server. Verify the URL and network (LAN / Tailscale / WSS).",
      );
    default:
      return kind;
  }
}

export class RelaySession {
  private readonly auth: NibiAuthProvider;
  private readonly pairing: PairingFlow;
  /** 聊天接线（paired 后自动 bootstrap workspace bridge 并订阅桌面当前会话）。 */
  readonly chat: ChatSession;
  private transport?: RelayTransport;
  private secure?: SecureDataChannel;
  /** 一次性 CSPRNG 配对凭证：仅驻留内存、单次建连即销毁，绝不落盘。 */
  private pendingPairCode?: string;
  private paired = false;
  private chatStarted = false;
  private listeners = new Set<() => void>();
  private snapshot: SessionSnapshot = {
    loggedIn: false,
    connState: "idle",
    encryption: "idle",
    error: null,
  };

  constructor() {
    this.auth = new NibiAuthProvider();
    this.pairing = new PairingFlow(pairCredentialStore);
    this.chat = new ChatSession({
      send: (payload: RelayJson) => this.transport?.sendData(payload) ?? false,
      // 前台由 in-app UI 呈现，后台才弹系统通知（A4）
      isForeground: () => AppState.currentState === "active",
      logger: {
        info: (...args) => console.log("[chat]", ...args),
        warn: (...args) => console.warn("[chat]", ...args),
      },
    });
    void ensureNotificationSetup();
    // Spike 2 结论：后台期间连接被 abort、定时器暂停；回前台立即重连（跳过退避等待）
    this.appStateSubscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      if (this.transport && this.snapshot.connState !== "paired") {
        this.transport.reconnectNow();
      }
    });
    void this.bootstrap();
  }

  /** AppState 监听句柄（App 卸载时可清理；单例场景保持到进程结束）。 */
  private appStateSubscription?: { remove(): void };

  dispose(): void {
    this.appStateSubscription?.remove();
    this.appStateSubscription = undefined;
    this.disconnect();
  }

  private async bootstrap(): Promise<void> {
    const [tokens, credential, storedConfig] = await Promise.all([
      tokenStore.load(),
      pairCredentialStore.load(),
      relayConfigStore.load(),
    ]);
    const fallbackOrigin = storedConfig?.endpointOrigin || credential?.endpointOrigin || ENDPOINT_ORIGIN;
    const relayConfig: StoredRelayConfig | undefined =
      storedConfig ??
      (fallbackOrigin
        ? {
            endpointOrigin: fallbackOrigin,
            ...(credential?.relayWsUrl ? { relayWsUrl: credential.relayWsUrl } : {}),
            ...(credential?.deviceSid ? { deviceSid: credential.deviceSid } : {}),
            ...(credential?.deviceMid ? { deviceMid: credential.deviceMid } : {}),
            ...(credential?.deviceName ? { deviceName: credential.deviceName } : {}),
            updatedAt: credential?.savedAt ?? Date.now(),
          }
        : undefined);
    this.update({
      ...(tokens?.accessToken ? { loggedIn: true, displayName: tokens.displayName } : {}),
      ...(relayConfig ? { relayConfig } : {}),
      ...(credential ? { credential } : {}),
    });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): SessionSnapshot => this.snapshot;

  /** 读取当前保存的可选 Bearer Token（用于设置/编辑表单回填，不打日志）。 */
  async readBearerToken(): Promise<string> {
    return (await this.auth.getBearerToken()) ?? "";
  }

  private update(patch: Partial<SessionSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** 清除可选 Bearer Token。 */
  async logout(): Promise<void> {
    this.disconnect();
    await this.auth.logout();
    this.update({ loggedIn: false, displayName: undefined, error: null });
  }

  /** 清除所有自建中继配置、配对凭据与可选 Bearer Token，回到未配置纯本地状态。 */
  async clearRelayConfig(): Promise<void> {
    this.disconnect();
    this.pendingPairCode = undefined;
    await Promise.all([
      this.auth.logout(),
      this.pairing.forget(),
      relayConfigStore.clear(),
    ]);
    this.update({
      loggedIn: false,
      displayName: undefined,
      relayConfig: undefined,
      credential: undefined,
      error: null,
    });
  }

  /**
   * 扫码入口（BYO-Relay / 局域网 / Tailscale）：
   * 自动读取二维码中的用户自建中继地址 + deviceSid + 一次性 CSPRNG 配对凭证完成连接；
   * 严格拒绝包含明文长期 JWT/token 的不安全二维码。
   */
  async startFromQr(raw: string): Promise<boolean> {
    const parsed = parseByoQrPayload(raw);
    if (!parsed) {
      this.update({
        error: {
          kind: "invalid-qr",
          message: pickText(
            "二维码无效或包含不安全的明文令牌，请扫描桌面端最新配对二维码",
            "Invalid QR code or unsafe plaintext token detected. Scan the latest desktop pairing QR.",
          ),
        },
      });
      return false;
    }

    const deviceSid = parsed.deviceSid?.trim() || undefined;
    // 仅持久化中继地址与公开设备标识（deviceSid/deviceMid/deviceName）；一次性 pairCode 严禁落盘。
    const config: StoredRelayConfig = {
      endpointOrigin: parsed.httpOrigin,
      relayWsUrl: parsed.wsUrl,
      ...(deviceSid ? { deviceSid } : {}),
      ...(parsed.deviceMid ? { deviceMid: parsed.deviceMid } : {}),
      ...(parsed.deviceName ? { deviceName: parsed.deviceName } : {}),
      updatedAt: Date.now(),
    };
    await relayConfigStore.save(config);
    this.update({ relayConfig: config, error: null });

    this.pendingPairCode = parsed.pairCode?.trim() || undefined;

    if (deviceSid) {
      const credential = await this.pairing.resolveTarget({
        qr: {
          deviceSid,
          deviceMid: parsed.deviceMid,
          deviceName: parsed.deviceName,
          appVersion: parsed.appVersion,
          relayWsUrl: parsed.wsUrl,
        },
        origin: parsed.httpOrigin,
        relayWsUrl: parsed.wsUrl,
      });
      await this.startTransport(credential);
      return true;
    }

    if (this.pendingPairCode) {
      // 仅含一次性配对码而无 deviceSid：仅在内存发起单次连接，不把 pairCode 写入持久 store。
      await this.startTransport({
        deviceSid: "direct-pair",
        deviceMid: parsed.deviceMid,
        deviceName: parsed.deviceName,
        appVersion: parsed.appVersion,
        endpointOrigin: parsed.httpOrigin,
        relayWsUrl: parsed.wsUrl,
        savedAt: Date.now(),
      });
      return true;
    }

    // 二维码仅包含自建中继地址：已保存中继地址，用户可在 NIBI-WORK 选择设备或打开 Web 页。
    return true;
  }

  /**
   * 手动配置并连接自建中继 / 局域网 / Tailscale 地址：
   * 支持 `wss://...`、局域网 `ws://192.168.x.x:...`、Tailscale `100.x.y.z` / `*.ts.net`
   * + 目标设备 ID（device_sid）+ 一次性配对码（仅内存单次消费，绝不落盘）或可选 Bearer Token。
   */
  async connectManual(params: ManualConnectParams): Promise<ManualConnectOutcome> {
    const normalized = normalizeManualRelayInput(params.rawUrl);
    if (!normalized.ok) {
      this.update({
        error: { kind: "invalid-config", message: normalized.reason },
      });
      return { ok: false, message: normalized.reason };
    }

    if (params.bearerToken !== undefined) {
      const savedToken = await this.auth.setBearerToken(params.bearerToken);
      this.update({
        loggedIn: Boolean(savedToken?.accessToken),
        displayName: savedToken?.displayName,
      });
    }

    const trimmedSid = params.deviceSid?.trim() || undefined;
    const trimmedPairCode = params.pairCode?.trim() || undefined;

    // 仅持久化自建中继地址与公开 deviceSid；一次性 pairCode 严禁写入 relayConfigStore / pairCredentialStore。
    const config: StoredRelayConfig = {
      endpointOrigin: normalized.target.httpOrigin,
      relayWsUrl: normalized.target.wsUrl,
      ...(trimmedSid ? { deviceSid: trimmedSid } : {}),
      ...(params.deviceName?.trim() ? { deviceName: params.deviceName.trim() } : {}),
      updatedAt: Date.now(),
    };
    await relayConfigStore.save(config);
    this.update({ relayConfig: config, error: null });

    this.pendingPairCode = trimmedPairCode;

    if (trimmedSid) {
      const credential = await this.pairing.resolveTarget({
        qr: {
          deviceSid: trimmedSid,
          deviceName: params.deviceName?.trim() || undefined,
          relayWsUrl: normalized.target.wsUrl,
        },
        origin: normalized.target.httpOrigin,
        relayWsUrl: normalized.target.wsUrl,
      });
      await this.startTransport(credential);
      return { ok: true, target: normalized.target, startedTransport: true };
    }

    if (trimmedPairCode) {
      // 仅填一次性配对码时在内存发起单次配对连接，不落盘 pairCode。
      await this.startTransport({
        deviceSid: "direct-pair",
        deviceName: params.deviceName?.trim() || undefined,
        endpointOrigin: normalized.target.httpOrigin,
        relayWsUrl: normalized.target.wsUrl,
        savedAt: Date.now(),
      });
      return { ok: true, target: normalized.target, startedTransport: true };
    }

    return { ok: true, target: normalized.target, startedTransport: false };
  }

  /** 设备列表入口（§06 简化版：手动选择自建中继上的在线设备）。 */
  async startFromDevice(device: WebRemoteControlRelayV2Device): Promise<void> {
    const origin =
      this.snapshot.relayConfig?.endpointOrigin ??
      this.snapshot.credential?.endpointOrigin ??
      ENDPOINT_ORIGIN;
    if (!origin) {
      this.update({
        error: {
          kind: "invalid-config",
          message: pickText(
            "请先在 NIBI-WORK 配置自建中继地址或扫码配对",
            "Configure a self-hosted relay URL or scan a QR code in NIBI-WORK first.",
          ),
        },
      });
      return;
    }
    const credential = await this.pairing.resolveTarget({
      qr: {
        deviceSid: device.device_sid,
        deviceMid: device.device_mid,
        deviceName: device.meta.name,
        ...(this.snapshot.relayConfig?.relayWsUrl
          ? { relayWsUrl: this.snapshot.relayConfig.relayWsUrl }
          : {}),
      },
      origin,
      relayWsUrl: this.snapshot.relayConfig?.relayWsUrl,
    });
    await this.startTransport(credential);
  }

  /** 免扫重连（D8）：使用持久自建中继凭据直接建连。 */
  async resume(): Promise<void> {
    const credential = await this.pairing.resolveTarget(null);
    if (credential?.endpointOrigin) await this.startTransport(credential);
  }

  disconnect(): void {
    this.transport?.dispose();
    this.transport = undefined;
    this.secure?.dispose();
    this.secure = undefined;
    this.paired = false;
    this.chatStarted = false;
    this.chat.teardown();
    stopKeepAlive();
    this.update({ connState: "idle", encryption: "idle" });
  }

  /** 自建中继设备列表（未配置中继时不发任何网络请求）。 */
  async fetchDevices(signal: AbortSignal): Promise<WebRemoteControlRelayV2Device[]> {
    const origin =
      this.snapshot.relayConfig?.endpointOrigin ??
      this.snapshot.credential?.endpointOrigin ??
      ENDPOINT_ORIGIN;
    if (!origin) {
      throw new Error("relay-not-configured");
    }
    const bearer = await this.auth.getJwt(signal);
    return listDevices(origin, bearer, signal);
  }

  private startChatOnce(): void {
    if (!this.paired || this.chatStarted) return;
    this.chatStarted = true;
    void this.chat.start();
  }

  private async startTransport(credential: PairCredential | undefined): Promise<void> {
    if (!credential) {
      this.update({ error: null, connState: "idle" });
      return;
    }
    const wsUrl = relayWsUrlFor(credential.endpointOrigin, credential.relayWsUrl);
    if (!wsUrl) {
      this.update({
        error: {
          kind: "invalid-config",
          message: pickText(
            "未配置有效的自建中继 WebSocket 地址",
            "No valid self-hosted relay WebSocket URL configured.",
          ),
        },
        connState: "idle",
      });
      return;
    }

    this.transport?.dispose();
    // E2E 会话级 K（P3b）：每次建连重建握手；deviceSid 作为 KDF context 防跨设备串用
    this.secure?.dispose();
    this.secure = new SecureDataChannel({
      send: (payload) => this.transport?.sendData(payload) ?? false,
      context: credential.deviceSid,
      onSecure: () => {
        this.update({ encryption: "secure" });
        this.startChatOnce();
      },
      onDowngrade: () => {
        this.update({ encryption: "plaintext" });
        this.startChatOnce();
      },
    });
    this.update({
      credential,
      connState: "connecting",
      encryption: "idle",
      error: null,
    });

    const transport = new RelayTransport({
      relayWsUrl: wsUrl,
      deviceSid: credential.deviceSid,
      deviceMid: credential.deviceMid,
      meta: { name: "NIBI-GO", platform: "android" },
      createSocket: createRnSocketFactory(),
      transformOutgoingData: (payload) =>
        this.secure?.transformOutgoing(payload as RelayJson) ?? payload,
      transformIncomingData: (payload) =>
        this.secure?.transformIncoming(payload as RelayJson) ?? payload,
      getToken: async (signal) => {
        const bearer = (await this.auth.getBearerToken()) ?? "";
        const oneTimeCode = this.pendingPairCode;
        // 严格单次消费：读取后立即清空内存中的一次性配对凭证
        this.pendingPairCode = undefined;
        try {
          return (
            await requestTerminalToken(
              credential.endpointOrigin,
              bearer,
              signal,
              undefined,
              oneTimeCode,
            )
          ).token;
        } catch (error) {
          // 轻量局域网 / Tailscale 直连服务端若未暴露 /api/v1/remote/token，仅允许把一次性 CSPRNG 配对凭证
          // 用于当次 WS 升级，严禁将长期 Bearer Token / JWT 放入 WS query。
          if (
            oneTimeCode &&
            error instanceof WebRemoteControlV2ConnectionError &&
            error.reason === "relay-unavailable" &&
            !error.retryable
          ) {
            return oneTimeCode;
          }
          throw error;
        }
      },
      logger: {
        info: (...args) => console.log("[relay]", ...args),
        // 禁止把 token/JWT/配对码打进日志（规则 14）
        warn: (...args) => console.warn("[relay]", ...args),
      },
      onStateChange: (state) => {
        this.update({ connState: state });
        if (state === "paired" && !this.paired) {
          this.paired = true;
          this.secure?.begin();
          startKeepAlive(
            pickText("NIBI-GO 已连接", "NIBI-GO connected"),
            this.snapshot.credential?.deviceName
              ? pickText(
                  `已连接 ${this.snapshot.credential.deviceName}`,
                  `Connected to ${this.snapshot.credential.deviceName}`,
                )
              : pickText("保持与桌面的远程连接", "Keeping remote connection to desktop active"),
          );
        } else if (state !== "paired" && this.paired) {
          this.paired = false;
          this.chatStarted = false;
          this.secure?.dispose();
          this.chat.teardown();
          stopKeepAlive();
          this.update({ encryption: "idle" });
        }
      },
      onData: (payload) => {
        this.chat.acceptPayload(payload);
      },
      onError: (error) =>
        this.update({
          error: {
            kind: error.kind,
            message: errorTextFor(error.kind),
          },
        }),
    });
    this.transport = transport;
    transport.start();
  }
}
