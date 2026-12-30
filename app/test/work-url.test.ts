// WORK 载体与 BYO-Relay / 局域网 / Tailscale 地址解析契约。
import { describe, expect, it } from "vitest";

import {
  RELAY_WS_PATH,
  WORK_WEB_PATH,
  classifyRelayHost,
  isNibiOrigin,
  normalizeManualRelayInput,
  parseByoQrPayload,
  resolveWorkUrl,
} from "../src/relay/workUrl";

describe("resolveWorkUrl", () => {
  it("未配置端点时返回空字符串（零默认官服）", () => {
    expect(resolveWorkUrl("")).toBe("");
    expect(resolveWorkUrl("   ")).toBe("");
    expect(WORK_WEB_PATH).toBe("/remote/v4");
  });

  it("按用户自建中继、局域网或 Tailscale origin 拼 /remote/v4", () => {
    expect(resolveWorkUrl("https://relay.example.com")).toBe(
      "https://relay.example.com/remote/v4",
    );
    expect(resolveWorkUrl("https://relay.example.com///")).toBe(
      "https://relay.example.com/remote/v4",
    );
    expect(resolveWorkUrl("ws://192.168.1.20:8787")).toBe(
      "http://192.168.1.20:8787/remote/v4",
    );
    expect(resolveWorkUrl("wss://desk.tailnet.ts.net/")).toBe(
      "https://desk.tailnet.ts.net/remote/v4",
    );
  });
});

describe("isNibiOrigin", () => {
  it("同源为真，跨源或空端点为假", () => {
    expect(isNibiOrigin("https://relay.example.com/remote/v4", "https://relay.example.com")).toBe(
      true,
    );
    expect(
      isNibiOrigin("https://other.example.com/oauth/v2/authorize", "https://relay.example.com"),
    ).toBe(false);
    expect(isNibiOrigin("https://relay.example.com/remote/v4", "")).toBe(false);
    expect(isNibiOrigin("not a url", "https://relay.example.com")).toBe(false);
  });
});

describe("classifyRelayHost", () => {
  it("准确区分回环、局域网、Tailscale 与公网主机", () => {
    expect(classifyRelayHost("localhost")).toBe("loopback");
    expect(classifyRelayHost("127.0.0.1")).toBe("loopback");
    expect(classifyRelayHost("192.168.1.10")).toBe("lan");
    expect(classifyRelayHost("10.0.0.8")).toBe("lan");
    expect(classifyRelayHost("172.16.5.2")).toBe("lan");
    expect(classifyRelayHost("macbook.local")).toBe("lan");
    expect(classifyRelayHost("100.64.0.1")).toBe("tailscale");
    expect(classifyRelayHost("100.127.255.254")).toBe("tailscale");
    expect(classifyRelayHost("my-desk.tail1234.ts.net")).toBe("tailscale");
    expect(classifyRelayHost("100.63.0.1")).toBe("public");
    expect(classifyRelayHost("relay.example.com")).toBe("public");
  });
});

describe("normalizeManualRelayInput", () => {
  it("接受公网 wss/https、局域网 ws://192.168.x.x 与 Tailscale 100.x.y.z / *.ts.net", () => {
    expect(normalizeManualRelayInput("wss://relay.example.com")).toEqual({
      ok: true,
      target: {
        httpOrigin: "https://relay.example.com",
        wsUrl: `wss://relay.example.com${RELAY_WS_PATH}`,
        workUrl: "https://relay.example.com/remote/v4",
        hostKind: "public",
      },
    });

    expect(normalizeManualRelayInput("ws://192.168.1.25:8787/custom/ws")).toEqual({
      ok: true,
      target: {
        httpOrigin: "http://192.168.1.25:8787",
        wsUrl: "ws://192.168.1.25:8787/custom/ws",
        workUrl: "http://192.168.1.25:8787/remote/v4",
        hostKind: "lan",
      },
    });

    expect(normalizeManualRelayInput("100.88.12.3:8787")).toEqual({
      ok: true,
      target: {
        httpOrigin: "http://100.88.12.3:8787",
        wsUrl: `ws://100.88.12.3:8787${RELAY_WS_PATH}`,
        workUrl: "http://100.88.12.3:8787/remote/v4",
        hostKind: "tailscale",
      },
    });

    expect(normalizeManualRelayInput("desk.tail9a8b.ts.net")).toEqual({
      ok: true,
      target: {
        httpOrigin: "https://desk.tail9a8b.ts.net",
        wsUrl: `wss://desk.tail9a8b.ts.net${RELAY_WS_PATH}`,
        workUrl: "https://desk.tail9a8b.ts.net/remote/v4",
        hostKind: "tailscale",
      },
    });
  });

  it("拒绝公网明文、非法协议与 URL 内嵌敏感令牌", () => {
    expect(normalizeManualRelayInput("").ok).toBe(false);
    expect(normalizeManualRelayInput("ws://relay.example.com").ok).toBe(false);
    expect(normalizeManualRelayInput("http://relay.example.com").ok).toBe(false);
    expect(normalizeManualRelayInput("ftp://relay.example.com").ok).toBe(false);
    expect(normalizeManualRelayInput("wss://user:pass@relay.example.com").ok).toBe(false);
    expect(normalizeManualRelayInput("wss://relay.example.com?jwt=secret").ok).toBe(false);
  });
});

describe("parseByoQrPayload", () => {
  it("解析自建中继 / 局域网 / Tailscale 二维码及一次性配对码", () => {
    expect(
      parseByoQrPayload("https://relay.example.com/remote/v4?sid=d_1&pair_code=otp_abc123&name=WorkPC"),
    ).toEqual({
      httpOrigin: "https://relay.example.com",
      wsUrl: `wss://relay.example.com${RELAY_WS_PATH}`,
      workUrl: "https://relay.example.com/remote/v4",
      hostKind: "public",
      deviceSid: "d_1",
      deviceName: "WorkPC",
      pairCode: "otp_abc123",
    });

    expect(
      parseByoQrPayload("ws://192.168.1.10:8787/api/v1/remote/ws2?sid=d_lan&ticket=otp_lan9"),
    ).toEqual({
      httpOrigin: "http://192.168.1.10:8787",
      wsUrl: "ws://192.168.1.10:8787/api/v1/remote/ws2",
      workUrl: "http://192.168.1.10:8787/remote/v4",
      hostKind: "lan",
      deviceSid: "d_lan",
      pairCode: "otp_lan9",
    });
  });

  it("拒绝明文长期 JWT/token 二维码与公网明文地址", () => {
    expect(
      parseByoQrPayload("https://relay.example.com/remote/v4?sid=d_1&jwt=eyJlonglived"),
    ).toBeNull();
    expect(
      parseByoQrPayload("https://relay.example.com/remote/v4?sid=d_1&access_token=abc"),
    ).toBeNull();
    expect(
      parseByoQrPayload("http://relay.example.com/remote/v4?sid=d_1&pair_code=otp_1"),
    ).toBeNull();
  });
});
