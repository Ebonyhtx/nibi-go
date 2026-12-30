// 开源去中心化重构：已彻底移除中心化备案服 `/remote-gate` 门禁与 `nibi_client_gate` Cookie 注入。
// 自建中继（BYO-Relay）、局域网与 Tailscale 直连不需要任何父域门禁票据；
// 本文件保留零网络空操作导出以维持历史调用方平滑兼容。

/** 已退役的中心化门禁 ticket 接口：恒返回 null，绝不发起网络请求。 */
export async function fetchWebviewTicket(): Promise<null> {
  return null;
}

/** 已退役的门禁 Cookie 注入脚本：恒返回无副作用脚本。 */
export function gateBootstrapScript(_ticket?: string): string {
  return "true;";
}
