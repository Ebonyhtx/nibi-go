// BYO-Relay 可选 Bearer Token 凭据管理（已移除中心化 Zitadel OIDC 强拦截与 /remote-gate 门禁）。
//
// 开源版中继连接支持三种零中心化鉴权方式：
//   1. 局域网 / Tailscale 无密码直连（Bearer Token 留空）；
//   2. 扫码或手动输入一次性 CSPRNG 配对凭证（仅驻留内存、单次消费，不落盘）；
//   3. 用户自建中继的可选 Bearer Token（仅存于 Android Keystore 加密的 expo-secure-store，不进日志与 URL query）。
import { tokenStore, type StoredTokenSet } from "./secureStore";

export class NibiAuthProvider {
  private cached?: StoredTokenSet;

  /** 读取可选 Bearer Token（未配置时返回 null，绝不强制跳转外部 OIDC 登录）。 */
  async getBearerToken(): Promise<string | null> {
    const cached = this.cached ?? (await tokenStore.load());
    if (cached) this.cached = cached;
    const token = cached?.accessToken?.trim();
    return token ? token : null;
  }

  /**
   * 返回当前自建中继的 Bearer Token；未配置时返回空字符串以支持局域网/Tailscale 免令牌或一次性配对码连接。
   */
  async getJwt(_signal?: AbortSignal): Promise<string> {
    return (await this.getBearerToken()) ?? "";
  }

  /** 保存或清除可选 Bearer Token（仅写 Keystore，不打印日志）。 */
  async setBearerToken(token: string | null, displayName?: string): Promise<StoredTokenSet | null> {
    const trimmed = token?.trim() ?? "";
    if (!trimmed) {
      await this.logout();
      return null;
    }
    const next: StoredTokenSet = {
      accessToken: trimmed,
      ...(displayName?.trim() ? { displayName: displayName.trim() } : {}),
    };
    this.cached = next;
    await tokenStore.save(next);
    return next;
  }

  /** 清除本机保存的可选 Bearer Token（不影响已配对设备标识，除非调用方另行清除）。 */
  async logout(): Promise<void> {
    this.cached = undefined;
    await tokenStore.clear();
  }
}
