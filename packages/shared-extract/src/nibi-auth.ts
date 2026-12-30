/**
 * 自建账号/OIDC 配置常量（开源去中心化口径：默认全部置空，不内置任何官方账号中心）。
 *
 * 模型请求 100% 走用户自有 API Key、自定义 Base URL 或本地模型；
 * 远程连接走用户自建中继（BYO-Relay）、局域网或 Tailscale 直连。
 */

/** 自建账号中心 origin（缺省为空；仅用户显式通过 NIBI_AUTH_ORIGIN 指定时生效）。 */
export const NIBI_AUTH_ORIGIN = "";

/** 可选自建 OIDC 项目 id（缺省为空）。 */
export const NIBI_OIDC_PROJECT_ID = "";

/** 可选自建 OIDC native app client id：桌面端（缺省为空）。 */
export const NIBI_DESKTOP_OIDC_CLIENT_ID = "";

/** 可选自建 OIDC native app client id：CLI/TUI（缺省为空）。 */
export const NIBI_TUI_OIDC_CLIENT_ID = "";

/** 可选自建 OIDC native app client id：移动端（缺省为空）。 */
export const NIBI_GO_OIDC_CLIENT_ID = "";

/** 可选自建 OIDC SPA client id：自建远控 Web 页（缺省为空）。 */
export const NIBI_WEB_OIDC_CLIENT_ID = "";

/** 标准 OIDC scope（不绑定任何托管项目 audience）。 */
export const NIBI_OIDC_SCOPE = ["openid", "profile", "email", "offline_access"].join(" ");

/** 读环境变量覆盖（自建认证服务用；空值或未设置返回空字符串，不回退官服）。 */
export function resolveNibiAuthOrigin(
  env: Record<string, string | undefined> = {},
): string {
  const configured = env.NIBI_AUTH_ORIGIN?.trim();
  let origin = configured || NIBI_AUTH_ORIGIN;
  while (origin.endsWith("/")) origin = origin.slice(0, -1);
  return origin;
}
