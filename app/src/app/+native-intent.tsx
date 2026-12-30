// 自定义 scheme 深链过滤：拦截未注册的 nibigo://login 回调路径避免压出 Unmatched Route 404 屏；
// 其余注册路由（如 nibigo://scan、nibigo://work）原样放行。
export function redirectSystemPath(event: { path: string; initial: boolean }): string | null {
  try {
    // 兼容三种形态：nibigo://login?…（标准）、nibigo:///login?…（无 host 变体）、
    // nibigo://login/…（带尾路径）——Linking 拼装器与外部工具都可能给出后两种。
    if (/^nibigo:\/\/\/?login([/?#]|$)/u.test(event.path)) return null;
    return event.path;
  } catch {
    // 文档要求：此函数抛错可能导致 App 崩溃，一律兜底为不导航
    return null;
  }
}
