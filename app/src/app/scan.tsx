import { CameraView, useCameraPermissions } from "expo-camera";
import { router } from "expo-router";
import { useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { PillButton } from "../components/ui/PillButton";
import { useI18n } from "../i18n";
import { useResponsiveBodyStyle } from "../layout/responsive";
import { useSession } from "../relay/useSession";
import { radius, space, text, useNibiTheme, type NibiTheme } from "../theme";

// 扫码屏（BYO-Relay / 局域网 / Tailscale：读取自建中继地址 + sid/mid/name 与一次性 CSPRNG 配对码，拒绝明文长期 JWT）。
// 扫到 → session.startFromQr（安全解析 + 落自建中继配置 + 建连）→ 回 work 屏看连接状态。
export default function ScanScreen() {
  const th = useNibiTheme();
  const { pick } = useI18n();
  const insets = useSafeAreaInsets();
  const bodyStyle = useResponsiveBodyStyle({
    paddingTop: insets.top + space(6),
    paddingBottom: insets.bottom + space(6),
    gap: space(4),
  });
  const styles = useMemo(() => makeStyles(th), [th]);
  const { session } = useSession();
  const [permission, requestPermission] = useCameraPermissions();
  const [scanned, setScanned] = useState(false);

  if (!permission) return <View style={styles.root} />;

  if (!permission.granted) {
    return (
      <View style={styles.root}>
        <View style={[styles.container, bodyStyle]}>
          <Text style={styles.text}>
            {pick(
              "需要相机权限来扫描桌面端二维码。",
              "Camera permission is required to scan the desktop QR code.",
            )}
          </Text>
          <PillButton
            label={pick("授权相机", "Allow Camera")}
            buttonSize="lg"
            onPress={() => void requestPermission()}
          />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <View style={[styles.container, bodyStyle]}>
        <CameraView
          style={styles.camera}
          barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
          onBarcodeScanned={
            scanned
              ? undefined
              : ({ data }) => {
                  setScanned(true);
                  void session
                    .startFromQr(data)
                    .finally(() => router.back());
                }
          }
        />
        <PillButton
          label={pick("取消", "Cancel")}
          variant="secondary"
          onPress={() => router.back()}
        />
      </View>
    </View>
  );
}

const makeStyles = (th: NibiTheme) =>
  StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: th.bg,
    },
    container: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
    },
    camera: {
      width: "100%",
      flex: 1,
      borderRadius: radius.card,
      overflow: "hidden",
    },
    text: { ...text("body"), color: th.inkSub, textAlign: "center" },
  });
