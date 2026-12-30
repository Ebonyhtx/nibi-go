// WORK 形态：零默认官服 · BYO-Relay / 局域网 / Tailscale 远程连接中心。
//
// 开源去中心化架构：
//   - 不内置任何官方中继/账号服务器，未配置时绝不发起任何后台网络请求；
//   - 已彻底移除备案服 `/remote-gate` 门禁 Cookie 与 Zitadel OIDC 登录强拦截；
//   - 支持两条零中心化连接路径：
//     (a) 扫码配对：扫描桌面端二维码，自动读取用户自建中继地址 + 一次性 CSPRNG 配对凭证完成连接（拒绝明文长期 JWT）；
//     (b) 手动配置：输入自建中继 WebSocket/HTTP URL（支持 wss://、局域网 ws://192.168.x.x:...、
//         Tailscale 100.x.y.z / *.ts.net）+ 一次性配对码或可选 Bearer Token 连接，或打开自建 Web 远控页。
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Keyboard,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  WebView as RawWebView,
  type WebViewNavigation,
  type WebViewProps,
} from "react-native-webview";

import { Icon } from "../components/Icon";
import { PillButton } from "../components/ui/PillButton";
import { ScreenHeader } from "../components/ui/ScreenHeader";
import { Divider, SectionCard } from "../components/ui/SectionCard";
import { useI18n, type Locale } from "../i18n";
import { useResponsiveBodyStyle } from "../layout/responsive";
import { PressableScale } from "../motion/PressableScale";
import { useSession } from "../relay/useSession";
import {
  classifyRelayHost,
  normalizeManualRelayInput,
  resolveWorkUrl,
  type RelayHostKind,
} from "../relay/workUrl";
import { radius, space, text, useNibiTheme } from "../theme";

/**
 * react-native-webview 14 的 d.ts 泛型适配（运行时仍是原 WebView 组件）。
 */
interface WebViewHandle {
  goBack(): void;
  injectJavaScript(script: string): void;
}
const WebView = RawWebView as unknown as React.ForwardRefExoticComponent<
  WebViewProps & React.RefAttributes<WebViewHandle>
>;

type WebPhase = "loading" | "ready" | "failed";

/** 文档加载前注入语言，保证自建 Web 远控页与 App 当前中英文一致（不写任何门禁 Cookie）。 */
function buildLocaleBootstrap(locale: Locale): string {
  const langs = locale === "en-US" ? "['en-US', 'en']" : "['zh-CN', 'zh']";
  return `
(() => {
  try {
    const L = ${JSON.stringify(locale)};
    Object.defineProperty(navigator, 'language', { get: () => L, configurable: true });
    Object.defineProperty(navigator, 'languages', { get: () => ${langs}, configurable: true });
    document.documentElement.lang = L;
  } catch {}
})();
true;
`;
}

function hostKindBadge(
  kind: RelayHostKind,
  pick: (zh: string, en: string) => string,
): { label: string; tone: "ok" | "brand" | "warn" } {
  switch (kind) {
    case "lan":
      return { label: pick("局域网 LAN", "LAN"), tone: "ok" };
    case "tailscale":
      return { label: "Tailscale", tone: "ok" };
    case "loopback":
      return { label: pick("本机回环", "Loopback"), tone: "warn" };
    case "public":
      return { label: pick("自建公网 TLS", "Self-Hosted TLS"), tone: "brand" };
  }
}

export default function WorkScreen() {
  const th = useNibiTheme();
  const { locale, pick } = useI18n();
  const insets = useSafeAreaInsets();
  const bodyStyle = useResponsiveBodyStyle({
    paddingTop: space(2),
    paddingBottom: insets.bottom + space(6),
    gap: space(3.5),
  });
  const { session, snapshot } = useSession();

  // 手动输入表单（默认同步已持久化的自建中继配置；未配置时留空，不预填任何官服）
  const initialUrl =
    snapshot.relayConfig?.relayWsUrl ?? snapshot.relayConfig?.endpointOrigin ?? "";
  const initialSid =
    snapshot.credential?.deviceSid ?? snapshot.relayConfig?.deviceSid ?? "";
  const [urlInput, setUrlInput] = useState(initialUrl);
  const [deviceSidInput, setDeviceSidInput] = useState(initialSid);
  /** 一次性 CSPRNG 配对码：独立输入框、仅驻留内存并在提交连接后立即清空，绝不回填或落盘。 */
  const [pairCodeInput, setPairCodeInput] = useState("");
  const [tokenInput, setTokenInput] = useState("");
  const [tokenLoaded, setTokenLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "info" | "error"; text: string } | null>(null);
  const lastSyncedUrlRef = useRef(initialUrl);
  const lastSyncedSidRef = useRef(initialSid);

  // 可选自建 Web UI 模式（用户主动点击才打开 WebView，绝不在未配置时加载）
  const [webUrl, setWebUrl] = useState<string | null>(null);
  const [webPhase, setWebPhase] = useState<WebPhase>("loading");
  const [webProgress, setWebProgress] = useState(0);
  const [webCanGoBack, setWebCanGoBack] = useState(false);
  const [webReloadKey, setWebReloadKey] = useState(0);
  const [webError, setWebError] = useState<string>();
  const webRef = useRef<WebViewHandle>(null);

  // 首次加载已保存的可选 Bearer Token（Keystore 加密存储，不打印）
  useEffect(() => {
    let alive = true;
    void session.readBearerToken().then((saved) => {
      if (!alive) return;
      if (saved) setTokenInput(saved);
      setTokenLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, [session]);

  // 仅当持久化配置本身发生变化（首次 bootstrap 完成或扫码更新）时同步输入框；
  // 不监听本地输入状态，避免用户退格清空输入框时被旧值强制回填。
  useEffect(() => {
    const savedUrl =
      snapshot.relayConfig?.relayWsUrl ?? snapshot.relayConfig?.endpointOrigin ?? "";
    if (savedUrl !== lastSyncedUrlRef.current) {
      lastSyncedUrlRef.current = savedUrl;
      if (savedUrl) setUrlInput(savedUrl);
    }
    const savedSid =
      snapshot.credential?.deviceSid ?? snapshot.relayConfig?.deviceSid ?? "";
    if (savedSid !== lastSyncedSidRef.current) {
      lastSyncedSidRef.current = savedSid;
      if (savedSid) setDeviceSidInput(savedSid);
    }
  }, [snapshot.relayConfig, snapshot.credential]);

  // WebView 模式下的系统返回键：先页内后退，再退出 Web UI 回到配置页
  useEffect(() => {
    if (!webUrl) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (webCanGoBack) {
        webRef.current?.goBack();
        return true;
      }
      setWebUrl(null);
      return true;
    });
    return () => sub.remove();
  }, [webUrl, webCanGoBack]);

  const previewParse = useMemo(() => {
    if (!urlInput.trim()) return null;
    return normalizeManualRelayInput(urlInput);
  }, [urlInput]);

  const activeOrigin = snapshot.relayConfig?.endpointOrigin ?? snapshot.credential?.endpointOrigin ?? "";
  const activeHostKind = useMemo<RelayHostKind | null>(() => {
    if (!activeOrigin) return null;
    try {
      return classifyRelayHost(new URL(activeOrigin).hostname);
    } catch {
      return null;
    }
  }, [activeOrigin]);

  const connLabel = useMemo(() => {
    switch (snapshot.connState) {
      case "idle":
        return pick("未连接", "Idle");
      case "connecting":
        return pick("正在连接自建中继…", "Connecting to relay…");
      case "authenticating":
        return pick("正在校验配对凭证…", "Authenticating…");
      case "waiting_terminal":
        return pick("等待桌面端上线…", "Waiting for desktop…");
      case "paired":
        return pick("已配对连接", "Connected & paired");
      case "kicked":
        return pick("会话冲突（已在其他设备连接）", "Session conflict");
      case "error":
        return pick("连接异常", "Connection error");
    }
  }, [snapshot.connState, pick]);

  const handleManualConnect = useCallback(async () => {
    if (busy) return;
    Keyboard.dismiss();
    setBusy(true);
    setFeedback(null);
    try {
      const trimmedSid = deviceSidInput.trim();
      const trimmedPairCode = pairCodeInput.trim();
      const outcome = await session.connectManual({
        rawUrl: urlInput,
        deviceSid: trimmedSid || undefined,
        pairCode: trimmedPairCode || undefined,
        bearerToken: tokenLoaded ? tokenInput : undefined,
      });
      if (!outcome.ok) {
        setFeedback({ kind: "error", text: outcome.message });
        return;
      }
      if (trimmedPairCode) setPairCodeInput("");
      if (outcome.startedTransport) {
        setFeedback({
          kind: "info",
          text: pick(
            `已保存自建中继并开始连接：${outcome.target.wsUrl}`,
            `Saved self-hosted relay and connecting: ${outcome.target.wsUrl}`,
          ),
        });
      } else {
        setFeedback({
          kind: "info",
          text: pick(
            "已保存自建中继地址。填写设备 ID / 一次性配对码可直连，或点击下方「打开自建 Web 页」/「选择设备」。",
            "Saved relay URL. Add a device ID / one-time pairing code to connect directly, or open the self-hosted Web UI / device list.",
          ),
        });
      }
    } finally {
      setBusy(false);
    }
  }, [busy, deviceSidInput, pairCodeInput, urlInput, tokenInput, tokenLoaded, session, pick]);

  const handleOpenSelfHostedWeb = useCallback(async () => {
    Keyboard.dismiss();
    setFeedback(null);
    let targetOrigin = activeOrigin;
    if (urlInput.trim()) {
      const parsed = normalizeManualRelayInput(urlInput);
      if (!parsed.ok) {
        setFeedback({ kind: "error", text: parsed.reason });
        return;
      }
      targetOrigin = parsed.target.httpOrigin;
      if (targetOrigin !== activeOrigin) {
        await session.connectManual({
          rawUrl: urlInput,
          bearerToken: tokenLoaded ? tokenInput : undefined,
        });
      }
    }
    const resolved = resolveWorkUrl(targetOrigin);
    if (!resolved) {
      setFeedback({
        kind: "error",
        text: pick(
          "请先输入自建中继地址（例如 wss://relay.example.com 或 http://192.168.1.10:8787）",
          "Enter a self-hosted relay URL first (e.g. wss://relay.example.com or http://192.168.1.10:8787).",
        ),
      });
      return;
    }
    setWebError(undefined);
    setWebPhase("loading");
    setWebProgress(0);
    setWebReloadKey((k) => k + 1);
    setWebUrl(resolved);
  }, [activeOrigin, urlInput, tokenInput, tokenLoaded, session, pick]);

  const handleClearConfig = useCallback(async () => {
    setBusy(true);
    setFeedback(null);
    try {
      await session.clearRelayConfig();
      lastSyncedUrlRef.current = "";
      lastSyncedSidRef.current = "";
      setUrlInput("");
      setDeviceSidInput("");
      setPairCodeInput("");
      setTokenInput("");
      setWebUrl(null);
      setFeedback({
        kind: "info",
        text: pick("已清除自建中继配置，恢复纯本地模式。", "Cleared relay config. Running in local-only mode."),
      });
    } finally {
      setBusy(false);
    }
  }, [session, pick]);

  const onNavChange = useCallback((nav: WebViewNavigation) => {
    setWebCanGoBack(nav.canGoBack);
  }, []);

  // ── 自建 Web 远控页模式（无 /remote-gate、无门禁 Cookie） ──────────────────
  if (webUrl) {
    return (
      <View style={[styles.root, { backgroundColor: th.bg }]}>
        <View
          style={[
            styles.bar,
            {
              paddingTop: insets.top + space(1.5),
              paddingLeft: insets.left + space(3),
              paddingRight: insets.right + space(3),
              borderBottomColor: th.hairline,
            },
          ]}
        >
          <PressableScale
            scaleTo={0.95}
            style={[styles.key, { backgroundColor: th.panel }]}
            onPress={() => setWebUrl(null)}
            accessibilityRole="button"
            accessibilityLabel={pick("返回中继配置", "Back to relay setup")}
          >
            <Icon name="chevron-left" size={16} color={th.inkSub} />
          </PressableScale>
          <View style={styles.barCenter}>
            <Text style={[styles.barTitle, { color: th.ink }]}>NIBI-WORK</Text>
            <Text style={[styles.barSub, { color: th.inkFaint }]} numberOfLines={1}>
              {webPhase === "failed"
                ? pick("加载失败", "Load failed")
                : webPhase === "loading"
                  ? pick(
                      `加载中 ${Math.round(webProgress * 100)}%`,
                      `Loading ${Math.round(webProgress * 100)}%`,
                    )
                  : webUrl}
            </Text>
          </View>
          <PressableScale
            scaleTo={0.95}
            style={[styles.key, { backgroundColor: th.panel }]}
            onPress={() => {
              setWebError(undefined);
              setWebPhase("loading");
              setWebProgress(0);
              setWebReloadKey((k) => k + 1);
            }}
            accessibilityRole="button"
            accessibilityLabel={pick("刷新", "Refresh")}
          >
            <Icon name="refresh" size={16} color={th.inkSub} />
          </PressableScale>
        </View>

        <View
          style={[
            styles.webBody,
            {
              paddingLeft: insets.left,
              paddingRight: insets.right,
              paddingBottom: insets.bottom,
            },
          ]}
        >
          <WebView
            key={`${webReloadKey}-${locale}`}
            ref={webRef}
            source={{ uri: webUrl }}
            sharedCookiesEnabled
            thirdPartyCookiesEnabled
            domStorageEnabled
            javaScriptEnabled
            originWhitelist={["http://*", "https://*"]}
            allowsBackForwardNavigationGestures
            setSupportMultipleWindows={false}
            injectedJavaScriptBeforeContentLoaded={buildLocaleBootstrap(locale)}
            onLoadStart={() => {
              setWebPhase("loading");
              setWebProgress(0);
            }}
            onLoadProgress={({ nativeEvent }) => setWebProgress(nativeEvent.progress)}
            onLoadEnd={() => setWebPhase((p) => (p === "failed" ? p : "ready"))}
            onNavigationStateChange={onNavChange}
            onError={({ nativeEvent }) => {
              setWebPhase("failed");
              setWebError(nativeEvent.description || pick("页面打不开", "Unable to open page"));
            }}
            onHttpError={({ nativeEvent }) => {
              setWebPhase("failed");
              setWebError(`HTTP ${nativeEvent.statusCode}`);
            }}
            style={styles.web}
          />

          {webPhase === "loading" ? (
            <View style={[styles.overlay, { backgroundColor: th.bg }]} pointerEvents="none">
              <ActivityIndicator color={th.brand} />
              <Text style={[styles.overlayText, { color: th.inkFaint }]}>
                {pick("正在打开自建远控页…", "Opening self-hosted remote UI…")}
              </Text>
            </View>
          ) : null}

          {webPhase === "failed" ? (
            <View style={[styles.overlay, { backgroundColor: th.bg }]}>
              <View
                style={[styles.errCard, { backgroundColor: th.card, borderColor: th.hairline }]}
              >
                <Text style={[styles.errTitle, { color: th.ink }]}>
                  {pick("无法打开自建远控页", "Cannot open self-hosted remote UI")}
                </Text>
                <Text style={[styles.errBody, { color: th.inkSub }]}>
                  {webError ?? pick("网络或自建服务异常", "Network or self-hosted server error")}
                </Text>
                <Text style={[styles.errUrl, { color: th.inkFaint }]} numberOfLines={2}>
                  {webUrl}
                </Text>
                <View style={styles.errActions}>
                  <PillButton
                    label={pick("重试", "Retry")}
                    variant="primary"
                    containerStyle={styles.flexOne}
                    onPress={() => {
                      setWebError(undefined);
                      setWebPhase("loading");
                      setWebReloadKey((k) => k + 1);
                    }}
                  />
                  <PillButton
                    label={pick("返回配置", "Back")}
                    variant="secondary"
                    containerStyle={styles.flexOne}
                    onPress={() => setWebUrl(null)}
                  />
                </View>
              </View>
            </View>
          ) : null}
        </View>
      </View>
    );
  }

  // ── 原生 BYO-Relay / 局域网 / Tailscale 远程连接配置屏 ────────────────────
  const badge =
    previewParse && previewParse.ok
      ? hostKindBadge(previewParse.target.hostKind, pick)
      : activeHostKind
        ? hostKindBadge(activeHostKind, pick)
        : null;

  return (
    <View style={styles.root}>
      <LinearGradient
        colors={[th.glowTop, th.bgGradient[0], th.bgGradient[1]]}
        locations={[0, 0.38, 1]}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      />
      <ScreenHeader
        title="NIBI-WORK"
        subtitle={pick("自建中继 · 局域网 · Tailscale", "BYO-Relay · LAN · Tailscale")}
        onBack={() => router.back()}
      />

      <ScrollView
        contentContainerStyle={bodyStyle}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* 当前连接与 E2E 状态卡 */}
        {snapshot.connState !== "idle" || snapshot.credential || snapshot.relayConfig ? (
          <SectionCard label={pick("当前连接状态", "Connection status")}>
            <View style={styles.cardPad}>
              <View style={styles.statusHead}>
                <View style={styles.statusTitleWrap}>
                  <Text style={[styles.cardTitle, { color: th.ink }]}>{connLabel}</Text>
                  <Text style={[styles.monoHint, { color: th.inkFaint }]} numberOfLines={1}>
                    {snapshot.relayConfig?.relayWsUrl ?? activeOrigin}
                  </Text>
                  {snapshot.credential?.deviceName || snapshot.credential?.deviceSid ? (
                    <Text style={[styles.subText, { color: th.inkSub }]} numberOfLines={1}>
                      {pick("目标桌面：", "Desktop: ")}
                      {snapshot.credential.deviceName ?? snapshot.credential.deviceSid}
                    </Text>
                  ) : null}
                </View>
                <View style={styles.badgeCol}>
                  {snapshot.encryption === "secure" ? (
                    <View style={[styles.pill, { backgroundColor: th.okSoft }]}>
                      <Text style={[styles.pillText, { color: th.ok }]}>
                        {pick("E2E 加密", "E2E Encrypted")}
                      </Text>
                    </View>
                  ) : snapshot.encryption === "plaintext" ? (
                    <View style={[styles.pill, { backgroundColor: th.amberSoft }]}>
                      <Text style={[styles.pillText, { color: th.amber }]}>
                        {pick("明文降级", "Plaintext")}
                      </Text>
                    </View>
                  ) : null}
                  {badge ? (
                    <View
                      style={[
                        styles.pill,
                        {
                          backgroundColor:
                            badge.tone === "ok"
                              ? th.okSoft
                              : badge.tone === "warn"
                                ? th.amberSoft
                                : th.brandSoft,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.pillText,
                          {
                            color:
                              badge.tone === "ok"
                                ? th.ok
                                : badge.tone === "warn"
                                  ? th.amber
                                  : th.brand,
                          },
                        ]}
                      >
                        {badge.label}
                      </Text>
                    </View>
                  ) : null}
                </View>
              </View>

              {snapshot.error ? (
                <View style={[styles.noticeBox, { backgroundColor: th.redSoft }]}>
                  <Text style={[styles.noticeText, { color: th.red }]}>
                    {snapshot.error.message}
                  </Text>
                </View>
              ) : null}

              <View style={styles.actionRow}>
                {snapshot.connState === "paired" ? (
                  <>
                    <PillButton
                      label={pick("进入远控对话", "Open remote chat")}
                      icon="comment"
                      variant="primary"
                      buttonSize="sm"
                      onPress={() => router.push("/chat")}
                    />
                    <PillButton
                      label={pick("切换会话", "Sessions")}
                      icon="checklist"
                      variant="secondary"
                      buttonSize="sm"
                      onPress={() => router.push("/sessions")}
                    />
                    <PillButton
                      label={pick("断开", "Disconnect")}
                      variant="danger"
                      buttonSize="sm"
                      onPress={() => session.disconnect()}
                    />
                  </>
                ) : snapshot.connState === "idle" ? (
                  <>
                    {snapshot.credential ? (
                      <PillButton
                        label={pick("重新连接", "Reconnect")}
                        icon="refresh"
                        variant="primary"
                        buttonSize="sm"
                        onPress={() => void session.resume()}
                      />
                    ) : null}
                    <PillButton
                      label={pick("设备列表", "Devices")}
                      icon="monitor"
                      variant="secondary"
                      buttonSize="sm"
                      onPress={() => router.push("/devices")}
                    />
                  </>
                ) : (
                  <PillButton
                    label={pick("取消连接", "Cancel")}
                    variant="secondary"
                    buttonSize="sm"
                    onPress={() => session.disconnect()}
                  />
                )}
              </View>
            </View>
          </SectionCard>
        ) : null}

        {/* 方式一：扫码配对 */}
        <SectionCard label={pick("方式一 · 扫码自动配对", "Option 1 · Scan QR to Pair")}>
          <View style={styles.cardPad}>
            <Text style={[styles.cardDesc, { color: th.inkSub }]}>
              {pick(
                "扫描桌面端 NIBI（自建中继 / 局域网 / Tailscale）展示的配对二维码，自动读取自建中继地址与一次性 CSPRNG 配对凭证完成端到端加密连接，绝不依赖明文长期 JWT。",
                "Scan the pairing QR code from desktop NIBI to read your self-hosted relay URL and one-time CSPRNG pairing ticket for E2E encrypted pairing (no plaintext long-lived JWT).",
              )}
            </Text>
            <View style={styles.actionRow}>
              <PillButton
                label={pick("扫描桌面端二维码", "Scan desktop QR code")}
                icon="maximize"
                variant="primary"
                onPress={() => router.push("/scan")}
              />
            </View>
          </View>
        </SectionCard>

        {/* 方式二：手动输入自建中继 / 局域网 / Tailscale 直连 */}
        <SectionCard
          label={pick(
            "方式二 · 手动输入自建中继 / 局域网 / Tailscale",
            "Option 2 · Manual BYO-Relay / LAN / Tailscale",
          )}
        >
          <View style={styles.cardPad}>
            <View style={styles.fieldGroup}>
              <View style={styles.fieldHead}>
                <Text style={[styles.fieldLabel, { color: th.ink }]}>
                  {pick("自建中继 / 桌面端 URL", "Relay / Desktop URL")}
                </Text>
                {previewParse && previewParse.ok ? (
                  <Text style={[styles.fieldBadge, { color: th.brand }]}>
                    {hostKindBadge(previewParse.target.hostKind, pick).label}
                  </Text>
                ) : null}
              </View>
              <TextInput
                value={urlInput}
                onChangeText={(value) => {
                  setUrlInput(value);
                  setFeedback(null);
                }}
                placeholder="wss://relay.example.com / ws://192.168.1.10:8787 / 100.x.y.z:8787"
                placeholderTextColor={th.inkGhost}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                accessibilityLabel={pick("自建中继地址", "Self-hosted relay URL")}
                style={[
                  styles.input,
                  {
                    color: th.ink,
                    borderColor:
                      previewParse && !previewParse.ok ? th.red : th.hairlineStrong,
                    backgroundColor: th.surfaceSoft,
                  },
                ]}
              />
              {previewParse && !previewParse.ok ? (
                <Text style={[styles.fieldError, { color: th.red }]}>{previewParse.reason}</Text>
              ) : (
                <Text style={[styles.fieldHint, { color: th.inkFaint }]}>
                  {pick(
                    "支持公网 wss:// / https://、局域网 ws://192.168.x.x:port 与 Tailscale 100.x.y.z / *.ts.net",
                    "Supports wss:// / https://, LAN ws://192.168.x.x:port, and Tailscale 100.x.y.z / *.ts.net",
                  )}
                </Text>
              )}
            </View>

            <Divider />

            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldLabel, { color: th.ink }]}>
                {pick("目标设备 ID（device_sid，可选）", "Target Device ID (device_sid, optional)")}
              </Text>
              <TextInput
                value={deviceSidInput}
                onChangeText={(value) => {
                  setDeviceSidInput(value);
                  setFeedback(null);
                }}
                placeholder={pick("粘贴桌面端 device_sid（持久路由标识）", "Paste desktop device_sid (routing ID)")}
                placeholderTextColor={th.inkGhost}
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel={pick("目标设备 ID", "Target device ID")}
                style={[
                  styles.input,
                  {
                    color: th.ink,
                    borderColor: th.hairlineStrong,
                    backgroundColor: th.surfaceSoft,
                  },
                ]}
              />
            </View>

            <Divider />

            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldLabel, { color: th.ink }]}>
                {pick("一次性配对码（pair_code，可选）", "One-time Pairing Code (pair_code, optional)")}
              </Text>
              <TextInput
                value={pairCodeInput}
                onChangeText={(value) => {
                  setPairCodeInput(value);
                  setFeedback(null);
                }}
                placeholder={pick("粘贴桌面端生成的一次性 CSPRNG 配对码", "Paste one-time CSPRNG pairing code from desktop")}
                placeholderTextColor={th.inkGhost}
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel={pick("一次性配对码", "One-time pairing code")}
                style={[
                  styles.input,
                  {
                    color: th.ink,
                    borderColor: th.hairlineStrong,
                    backgroundColor: th.surfaceSoft,
                  },
                ]}
              />
              <Text style={[styles.fieldHint, { color: th.inkFaint }]}>
                {pick(
                  "一次性配对凭证仅在当次连接内存消费后立即清除，绝不写入持久存储。",
                  "One-time pairing codes are consumed once in memory and never persisted to disk.",
                )}
              </Text>
            </View>

            <Divider />

            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldLabel, { color: th.ink }]}>
                {pick("Bearer Token（可选）", "Bearer Token (optional)")}
              </Text>
              <TextInput
                value={tokenInput}
                onChangeText={(value) => {
                  setTokenInput(value);
                  setFeedback(null);
                }}
                placeholder={pick(
                  "自建中继开启鉴权时填写（局域网 / Tailscale 可留空）",
                  "Only if your relay requires Bearer auth (leave blank on trusted LAN/Tailscale)",
                )}
                placeholderTextColor={th.inkGhost}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                accessibilityLabel={pick("可选 Bearer Token", "Optional Bearer Token")}
                style={[
                  styles.input,
                  {
                    color: th.ink,
                    borderColor: th.hairlineStrong,
                    backgroundColor: th.surfaceSoft,
                  },
                ]}
              />
              <Text style={[styles.fieldHint, { color: th.inkFaint }]}>
                {pick(
                  "加密存放于 Android Keystore，仅通过 Authorization 请求头发送，绝不进入 URL query 或日志。",
                  "Encrypted in Android Keystore and sent via Authorization header only — never in URL queries or logs.",
                )}
              </Text>
            </View>

            {feedback ? (
              <View
                style={[
                  styles.noticeBox,
                  { backgroundColor: feedback.kind === "error" ? th.redSoft : th.brandSoft },
                ]}
              >
                <Text
                  style={[
                    styles.noticeText,
                    { color: feedback.kind === "error" ? th.red : th.brand },
                  ]}
                >
                  {feedback.text}
                </Text>
              </View>
            ) : null}

            <View style={styles.actionRow}>
              <PillButton
                label={busy ? pick("连接中…", "Connecting…") : pick("保存并连接", "Save & Connect")}
                icon="check"
                variant="primary"
                disabled={busy || !urlInput.trim() || (previewParse !== null && !previewParse.ok)}
                onPress={() => void handleManualConnect()}
              />
              <PillButton
                label={pick("打开自建 Web 页", "Open Web UI")}
                icon="globe"
                variant="secondary"
                disabled={busy || (!urlInput.trim() && !activeOrigin)}
                onPress={() => void handleOpenSelfHostedWeb()}
              />
              {snapshot.relayConfig || snapshot.credential || snapshot.loggedIn ? (
                <PillButton
                  label={pick("清除配置", "Clear")}
                  variant="danger"
                  disabled={busy}
                  onPress={() => void handleClearConfig()}
                />
              ) : null}
            </View>
          </View>
        </SectionCard>

        {/* 零官服自托管三步引导 */}
        <SectionCard label={pick("开源去中心化说明", "Self-Hosted & Local-First")}>
          <View style={styles.cardPad}>
            <Text style={[styles.cardDesc, { color: th.inkSub }]}>
              {pick(
                "NIBI-GO 不内置官方中继或账号服务器；未配置地址时绝不在后台发请求。你可以在电脑端运行自建中继或 `nibi-rs serve`，通过同一 Wi-Fi 局域网（ws://192.168.x.x）、Tailscale（100.x.y.z / *.ts.net）或自有 HTTPS 域名（wss://）安全互联。",
                "NIBI-GO ships with zero official relay or account servers and makes no background network calls when unconfigured. Run your own relay or `nibi-rs serve` on your machine and connect over LAN (ws://192.168.x.x), Tailscale (100.x.y.z / *.ts.net), or your own HTTPS domain (wss://).",
              )}
            </Text>
          </View>
        </SectionCard>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: space(2),
    paddingBottom: space(1.5),
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  barCenter: { flex: 1, alignItems: "center", gap: 1 },
  barTitle: { ...text("body"), fontWeight: "700" },
  barSub: { ...text("micro") },
  key: { width: 36, height: 36, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  webBody: { flex: 1 },
  web: { flex: 1, backgroundColor: "transparent" },
  overlay: {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: space(2),
  },
  overlayText: { ...text("small") },
  errCard: {
    width: "84%",
    maxWidth: 420,
    padding: space(5),
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    gap: space(2),
  },
  errTitle: { ...text("heading"), fontWeight: "700" },
  errBody: { ...text("small"), lineHeight: 19 },
  errUrl: { ...text("micro") },
  errActions: { flexDirection: "row", gap: space(2), marginTop: space(1) },
  flexOne: { flex: 1 },
  cardPad: {
    padding: space(3.5),
    gap: space(2.5),
  },
  statusHead: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: space(2),
  },
  statusTitleWrap: { flex: 1, gap: space(0.5) },
  badgeCol: { alignItems: "flex-end", gap: space(1) },
  cardTitle: { ...text("bodyLg"), fontWeight: "700" },
  cardDesc: { ...text("small"), lineHeight: 20 },
  subText: { ...text("small") },
  monoHint: { ...text("micro") },
  pill: {
    borderRadius: radius.chip,
    paddingHorizontal: space(2),
    paddingVertical: space(0.75),
  },
  pillText: { ...text("micro"), fontWeight: "700" },
  fieldGroup: { gap: space(1.5) },
  fieldHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space(2),
  },
  fieldLabel: { ...text("small"), fontWeight: "700" },
  fieldBadge: { ...text("micro"), fontWeight: "700" },
  fieldHint: { ...text("micro"), lineHeight: 17 },
  fieldError: { ...text("micro"), lineHeight: 17 },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.control,
    paddingHorizontal: space(3),
    paddingVertical: space(2.5),
    ...text("small"),
  },
  noticeBox: {
    borderRadius: radius.control,
    paddingHorizontal: space(3),
    paddingVertical: space(2),
  },
  noticeText: { ...text("small"), lineHeight: 19 },
  actionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: space(2),
  },
});
