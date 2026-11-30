import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vite-plus/test";
import { verifyWorkosAccessToken } from "../src/auth/workos.js";

async function signedAccessToken(claims: {
  readonly clientId: string;
  readonly issuer: string;
  readonly subject?: string;
  readonly audience?: string;
  readonly subjectProfile?: string;
}) {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const publicJwk = await exportJWK(publicKey);
  const builder = new SignJWT({
    client_id: claims.clientId,
    ...(claims.subjectProfile === undefined ? {} : { sub_profile: claims.subjectProfile }),
  })
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setIssuer(claims.issuer)
    .setSubject(claims.subject ?? "user_01TEST")
    .setExpirationTime("5m");
  const token = await (
    claims.audience === undefined ? builder : builder.setAudience(claims.audience)
  ).sign(privateKey);
  return {
    token,
    jwks: createLocalJWKSet({ keys: [{ ...publicJwk, alg: "RS256", kid: "test-key" }] }),
  };
}

describe("WorkOS access tokens", () => {
  it("accepts a token issued for the configured application", async () => {
    const signed = await signedAccessToken({
      clientId: "client_production",
      issuer: "https://api.workos.com/user_management/client_production",
    });

    await expect(
      verifyWorkosAccessToken(signed.token, { workosClientId: "client_production" }, signed.jwks),
    ).resolves.toBe("user_01TEST");
  });

  it("rejects a token issued for another application", async () => {
    const signed = await signedAccessToken({
      clientId: "client_other",
      issuer: "https://api.workos.com/user_management/client_other",
    });

    await expect(
      verifyWorkosAccessToken(signed.token, { workosClientId: "client_production" }, signed.jwks),
    ).resolves.toBeNull();
  });

  it("rejects a token from an unexpected issuer", async () => {
    const signed = await signedAccessToken({
      clientId: "client_production",
      issuer: "https://example.com/",
    });

    await expect(
      verifyWorkosAccessToken(signed.token, { workosClientId: "client_production" }, signed.jwks),
    ).resolves.toBeNull();
  });

  describe("from the Connect application", () => {
    const settings = {
      workosClientId: "client_production",
      workosConnect: { issuer: "https://auth.example.test", clientId: "client_connect" },
    };

    it("accepts a token issued for the Connect application", async () => {
      const signed = await signedAccessToken({
        clientId: "client_connect",
        issuer: "https://auth.example.test",
        audience: "client_production",
      });

      await expect(verifyWorkosAccessToken(signed.token, settings, signed.jwks)).resolves.toBe(
        "user_01TEST",
      );
    });

    it("still accepts an AuthKit token", async () => {
      const signed = await signedAccessToken({
        clientId: "client_production",
        issuer: "https://api.workos.com/user_management/client_production",
      });

      await expect(verifyWorkosAccessToken(signed.token, settings, signed.jwks)).resolves.toBe(
        "user_01TEST",
      );
    });

    it("rejects a token issued for another Connect application", async () => {
      const signed = await signedAccessToken({
        clientId: "client_other",
        issuer: "https://auth.example.test",
        audience: "client_production",
      });

      await expect(
        verifyWorkosAccessToken(signed.token, settings, signed.jwks),
      ).resolves.toBeNull();
    });

    it("rejects a token for another audience", async () => {
      const signed = await signedAccessToken({
        clientId: "client_connect",
        issuer: "https://auth.example.test",
        audience: "client_other",
      });

      await expect(
        verifyWorkosAccessToken(signed.token, settings, signed.jwks),
      ).resolves.toBeNull();
    });

    it("rejects an agent token", async () => {
      const signed = await signedAccessToken({
        clientId: "client_connect",
        issuer: "https://auth.example.test",
        audience: "client_production",
        subjectProfile: "ai_agent",
      });

      await expect(
        verifyWorkosAccessToken(signed.token, settings, signed.jwks),
      ).resolves.toBeNull();
    });

    it("rejects a Connect token when Connect is not configured", async () => {
      const signed = await signedAccessToken({
        clientId: "client_connect",
        issuer: "https://auth.example.test",
        audience: "client_production",
      });

      await expect(
        verifyWorkosAccessToken(signed.token, { workosClientId: "client_production" }, signed.jwks),
      ).resolves.toBeNull();
    });
  });
});
