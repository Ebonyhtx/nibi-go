import { router } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import type { WebRemoteControlRelayV2Device } from "@nibi-go/shared-extract";

import { Icon } from "../components/Icon";
import { PillButton } from "../components/ui/PillButton";
import { ScreenHeader } from "../components/ui/ScreenHeader";
import { useI18n } from "../i18n";
import { useResponsiveBodyStyle } from "../layout/responsive";
import { PressableScale } from "../motion/PressableScale";
import { useSession } from "../relay/useSession";
import { radius, size, space, text, useNibiTheme, type NibiTheme } from "../theme";

type LoadError = "not-configured" | "auth" | "network" | null;

// 自建中继设备列表屏（§06 简化版）：仅在用户显式配置了自建中继后拉取在线设备；
// 零默认官服原则：未配置中继时不发起任何网络请求，直接引导回 NIBI-WORK 配置或扫码。
export default function DevicesScreen() {
  const th = useNibiTheme();
  const { pick } = useI18n();
  const styles = useMemo(() => makeStyles(th), [th]);
  const insets = useSafeAreaInsets();
  const listBodyStyle = useResponsiveBodyStyle({
    paddingTop: space(2),
    paddingBottom: insets.bottom + space(6),
    gap: space(2.5),
  });
  const centerBodyStyle = useResponsiveBodyStyle({
    paddingTop: space(6),
    paddingBottom: insets.bottom + space(6),
    gap: space(4),
  });
  const { session, snapshot } = useSession();
  const hasRelay = Boolean(
    snapshot.relayConfig?.endpointOrigin || snapshot.credential?.endpointOrigin,
  );
  const [devices, setDevices] = useState<WebRemoteControlRelayV2Device[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<LoadError>(null);

  const load = useCallback(async () => {
    if (!hasRelay) {
      setDevices(null);
      setLoadError("not-configured");
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      setDevices(await session.fetchDevices(new AbortController().signal));
    } catch (error) {
      const raw = error instanceof Error ? error.message : "";
      if (raw.includes("relay-not-configured")) setLoadError("not-configured");
      else if (raw.includes("auth-required")) setLoadError("auth");
      else setLoadError("network");
    } finally {
      setLoading(false);
    }
  }, [session, hasRelay]);

  useEffect(() => {
    if (hasRelay) void load();
  }, [hasRelay, load]);

  const loadErrorText =
    loadError === "auth"
      ? pick(
          "该自建中继需要有效的 Bearer Token，请返回 NIBI-WORK 配置后再刷新。",
          "This self-hosted relay requires a valid Bearer Token. Configure it in NIBI-WORK and retry.",
        )
      : loadError === "network"
        ? pick(
            "无法加载设备，请检查自建中继地址及网络后刷新。",
            "Unable to load devices. Check your relay URL and network, then refresh.",
          )
        : null;

  const online = devices?.filter((d) => d.online) ?? [];
  const offline = devices?.filter((d) => !d.online) ?? [];

  return (
    <View style={styles.root}>
      <ScreenHeader
        title={pick("选择电脑", "Select Computer")}
        onBack={() => router.back()}
        right={
          hasRelay ? (
            <PressableScale
              onPress={() => void load()}
              disabled={loading}
              accessibilityRole="button"
              accessibilityLabel={pick("刷新设备列表", "Refresh device list")}
              style={[
                styles.headerAction,
                {
                  backgroundColor: th.glass,
                  borderColor: th.glassBorder,
                  opacity: loading ? 0.5 : 1,
                },
              ]}
            >
              {loading ? (
                <ActivityIndicator color={th.brand} size="small" />
              ) : (
                <Icon name="refresh" size={16} color={th.inkSub} />
              )}
            </PressableScale>
          ) : undefined
        }
      />

      {!hasRelay ? (
        <View style={[styles.center, centerBodyStyle]}>
          <Text style={styles.intro}>
            {pick(
              "尚未配置自建中继（BYO-Relay / 局域网 / Tailscale）。",
              "No self-hosted relay (BYO-Relay / LAN / Tailscale) configured yet.",
            )}
          </Text>
          <Text style={styles.hint}>
            {pick(
              "前往 NIBI-WORK 扫描桌面端二维码，或手动填写你的自建中继地址与可选 Bearer Token。",
              "Open NIBI-WORK to scan your desktop QR code or configure a self-hosted relay URL and optional Bearer Token.",
            )}
          </Text>
          <PillButton
            label={pick("配置自建中继", "Configure Relay")}
            buttonSize="lg"
            onPress={() => router.replace("/work")}
          />
        </View>
      ) : (
        <ScrollView contentContainerStyle={listBodyStyle}>
          {loadErrorText && <Text style={styles.error}>{loadErrorText}</Text>}

          {devices === null && !loadErrorText && (
            <Text style={styles.empty}>{pick("正在加载设备…", "Loading devices…")}</Text>
          )}
          {devices?.length === 0 && (
            <Text style={styles.empty}>
              {pick(
                "暂无在线设备。在电脑端连接到同一自建中继后刷新列表。",
                "No devices found. Connect desktop NIBI to the same self-hosted relay, then refresh.",
              )}
            </Text>
          )}

          {online.length > 0 && (
            <Text style={styles.group}>
              {pick(`在线 ${online.length}`, `Online ${online.length}`)}
            </Text>
          )}
          {online.map((device) => {
            const deviceName = device.meta.name?.trim() || pick("未命名设备", "Unnamed device");
            return (
              <PressableScale
                key={device.device_sid}
                scaleTo={0.985}
                style={[styles.row, styles.rowOnline]}
                onPress={() =>
                  void session.startFromDevice(device).finally(() => router.replace("/work"))
                }
                accessibilityRole="button"
                accessibilityLabel={deviceName}
              >
                <View style={styles.rowText}>
                  <Text style={styles.rowTitle}>{deviceName}</Text>
                  <Text style={styles.rowSub}>
                    {device.meta.platform || pick("未知平台", "Unknown platform")}
                    {device.meta.version ? ` · v${device.meta.version}` : ""}
                  </Text>
                </View>
                <Icon name="chevron-right" size={15} color={th.inkFaint} />
              </PressableScale>
            );
          })}

          {offline.length > 0 && (
            <Text style={styles.group}>
              {pick(`离线 ${offline.length}`, `Offline ${offline.length}`)}
            </Text>
          )}
          {offline.map((device) => (
            <View key={device.device_sid} style={[styles.row, styles.rowOffline]}>
              <View style={styles.rowText}>
                <Text style={[styles.rowTitle, styles.dim]}>
                  {device.meta.name?.trim() || pick("未命名设备", "Unnamed device")}
                </Text>
                <Text style={[styles.rowSub, styles.dim]}>
                  {`${device.meta.platform || pick("未知平台", "Unknown platform")} · ${pick("离线", "Offline")}`}
                </Text>
              </View>
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  );
}

const makeStyles = (th: NibiTheme) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: th.bg },
    headerAction: {
      width: size.button,
      height: size.button,
      borderRadius: radius.control,
      borderWidth: StyleSheet.hairlineWidth,
      alignItems: "center",
      justifyContent: "center",
    },
    group: {
      ...text("micro"),
      color: th.inkFaint,
      fontWeight: "700",
      letterSpacing: 0.4,
      marginTop: space(2),
      paddingHorizontal: space(1),
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: space(3),
      padding: space(4),
      borderRadius: radius.control,
      backgroundColor: th.panel,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: th.hairline,
    },
    rowOnline: { backgroundColor: th.brandSoft },
    rowOffline: { opacity: 0.6 },
    rowText: { flex: 1, gap: space(0.5) },
    rowTitle: { ...text("bodyLg"), fontWeight: "600", color: th.ink },
    rowSub: { ...text("small"), color: th.inkSub },
    dim: { color: th.inkFaint },
    error: { ...text("small"), color: th.red, textAlign: "center", padding: space(2) },
    empty: {
      ...text("small"),
      color: th.inkSub,
      textAlign: "center",
      paddingVertical: space(4),
    },
    intro: { ...text("small"), color: th.inkSub, textAlign: "center" },
    hint: { ...text("small"), color: th.inkSub, textAlign: "center" },
    center: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
    },
  });
