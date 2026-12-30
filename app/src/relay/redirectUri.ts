// 自定义深链回调地址的唯一构造函数。
//
// 不能直接用 `Linking.createURL("/login")`：在无 dev server 的独立构建里 host 为空，
// expo-linking 会拼出 `nibigo:///login`（三个斜杠）。这里按 `<scheme>://login` 显式构造，
// 保持深链格式稳定一致。
export function buildRedirectUri(scheme: string | readonly string[] | undefined): string {
  const value = Array.isArray(scheme) ? scheme[0] : scheme;
  const resolved = typeof value === "string" ? value.trim() : "";
  return `${resolved || "nibigo"}://login`;
}
