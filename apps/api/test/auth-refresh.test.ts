import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { Env } from "../src/env.js";
import { proxyWorkosAuth } from "../src/routes/(api)/auth.js";

function environment(overrides: Partial<Env> = {}): Env {
  return {
    WORKOS_CLIENT_ID: "client_test",
    WORKOS_API_KEY: "sk_test",
    WORKOS_AUTHKIT_DOMAIN: "https://auth.example.test",
    WORKOS_CONNECT_CLIENT_ID: "client_connect",
    AUTH_RATE_LIMITER: { limit: async () => ({ success: true }) },
    ...overrides,
  } as unknown as Env;
}

function authRequest(path: string, body: unknown): Request {
  return new Request(`https://api.test/api/v1/auth/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function refreshRequest(refreshToken: unknown): Request {
  return authRequest("refresh", { refreshToken });
}

function sentRequest(fetchMock: ReturnType<typeof vi.fn>, index: number) {
  const [url, init] = fetchMock.mock.calls[index] as [string | URL | Request, RequestInit];
  const target = url instanceof Request ? url.url : String(url);
  return { target, body: String(init.body) };
}

afterEach(() => vi.unstubAllGlobals());

describe("device login", () => {
  it("starts a Connect device authorization that can refresh", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        device_code: "device-code",
        user_code: "ABCD-EFGH",
        verification_uri: "https://auth.example.test/device",
        verification_uri_complete: "https://auth.example.test/device?user_code=ABCD-EFGH",
        expires_in: 300,
        interval: 5,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await proxyWorkosAuth(authRequest("device", {}), environment(), "device");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ device_code: "device-code" });
    const sent = sentRequest(fetchMock, 0);
    expect(sent.target).toBe("https://auth.example.test/oauth2/device_authorization");
    expect(Object.fromEntries(new URLSearchParams(sent.body))).toEqual({
      client_id: "client_connect",
      scope: "openid offline_access",
    });
  });

  it("passes a pending authorization to the CLI as it is", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ error: "authorization_pending" }, { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await proxyWorkosAuth(
      authRequest("device/token", { deviceCode: "device-code" }),
      environment(),
      "token",
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "authorization_pending" });
    const sent = sentRequest(fetchMock, 0);
    expect(sent.target).toBe("https://auth.example.test/oauth2/token");
    expect(Object.fromEntries(new URLSearchParams(sent.body))).toEqual({
      client_id: "client_connect",
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: "device-code",
    });
  });

  it("reports missing Connect settings as a server misconfiguration", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await proxyWorkosAuth(
      authRequest("device", {}),
      environment({ WORKOS_CONNECT_CLIENT_ID: undefined }),
      "device",
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "server_misconfigured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("refresh token exchange", () => {
  it("returns the rotated Connect token pair in the field names the CLI reads", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        access_token: "rotated-access",
        refresh_token: "rotated-refresh",
        id_token: "id-token",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await proxyWorkosAuth(
      refreshRequest("stored-refresh"),
      environment(),
      "refresh",
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      access_token: "rotated-access",
      refresh_token: "rotated-refresh",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const sent = sentRequest(fetchMock, 0);
    expect(sent.target).toBe("https://auth.example.test/oauth2/token");
    expect(Object.fromEntries(new URLSearchParams(sent.body))).toEqual({
      client_id: "client_connect",
      grant_type: "refresh_token",
      refresh_token: "stored-refresh",
    });
  });

  it("refreshes a login from before Connect through AuthKit", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 400 }))
      .mockResolvedValueOnce(
        Response.json({
          access_token: "authkit-access",
          refresh_token: "authkit-refresh",
          user: { email: "person@acme.test" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const response = await proxyWorkosAuth(
      refreshRequest("authkit-refresh-token"),
      environment(),
      "refresh",
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      access_token: "authkit-access",
      refresh_token: "authkit-refresh",
    });
    const sent = sentRequest(fetchMock, 1);
    expect(sent.target).toBe("https://api.workos.com/user_management/authenticate");
    expect(JSON.parse(sent.body)).toEqual({
      client_id: "client_test",
      client_secret: "sk_test",
      grant_type: "refresh_token",
      refresh_token: "authkit-refresh-token",
    });
  });

  it("reports a token that Connect and AuthKit both reject as invalid_grant", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(async () => Response.json({ error: "invalid_grant" }, { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await proxyWorkosAuth(
      refreshRequest("stale-refresh"),
      environment(),
      "refresh",
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "invalid_grant" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rejects a WorkOS response without both tokens", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ access_token: "rotated-access" })),
    );

    const response = await proxyWorkosAuth(
      refreshRequest("stored-refresh"),
      environment(),
      "refresh",
    );

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({ error: "upstream_error" });
  });

  it("reports a WorkOS outage as upstream_error so the CLI retries", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ error: "internal" }, { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await proxyWorkosAuth(
      refreshRequest("stored-refresh"),
      environment(),
      "refresh",
    );

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({ error: "upstream_error" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not log a user out when the AuthKit fallback has no WORKOS_API_KEY", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ error: "invalid_grant" }, { status: 400 })),
    );

    const response = await proxyWorkosAuth(
      refreshRequest("authkit-refresh-token"),
      environment({ WORKOS_API_KEY: undefined }),
      "refresh",
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "server_misconfigured" });
  });

  it("rejects a request without a refresh token", async () => {
    const response = await proxyWorkosAuth(refreshRequest(""), environment(), "refresh");

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "bad_request" });
  });
});
