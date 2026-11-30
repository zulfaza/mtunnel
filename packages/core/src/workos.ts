import { Context, Data, Effect, Layer } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { createRemoteJWKSet, decodeJwt, jwtVerify, type JWTVerifyGetKey } from "jose";
import { CoreConfig, type CoreConfigShape } from "./config.js";

export class WorkosRequestError extends Data.TaggedError("WorkosRequestError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

const WORKOS_API = "https://api.workos.com";

/** An AuthKit grant. The dashboard signs in with these; CLI logins from before Connect refresh with them. */
export type WorkosGrant =
  | { readonly kind: "refresh"; readonly refreshToken: string }
  | {
      readonly kind: "authorization-code";
      readonly code: string;
      readonly codeVerifier?: string;
      readonly ipAddress?: string;
      readonly userAgent?: string;
    };

/**
 * A grant of the public Connect application that the CLI signs in with. Its refresh tokens have
 * no maximum lifetime, unlike AuthKit sessions, so a CLI login does not expire after some days.
 */
export type WorkosConnectGrant =
  | { readonly kind: "device" }
  | { readonly kind: "device-token"; readonly deviceCode: string }
  | { readonly kind: "refresh"; readonly refreshToken: string };

const jwksByUrl = new Map<string, JWTVerifyGetKey>();

function remoteJwks(url: string): JWTVerifyGetKey {
  const existing = jwksByUrl.get(url);
  if (existing !== undefined) return existing;
  const jwks = createRemoteJWKSet(new URL(url));
  jwksByUrl.set(url, jwks);
  return jwks;
}

export type WorkosTokenSettings = Pick<CoreConfigShape, "workosClientId" | "workosConnect">;

/**
 * Returns the user ID of a valid access token, or `null`. It accepts AuthKit tokens (dashboard
 * sessions and CLI logins from before Connect) and tokens of the Connect application that the CLI
 * signs in with. Connect tokens carry the AuthKit client ID in `aud` and the Connect client ID in
 * `client_id`. `jwks` replaces the remote key set in tests.
 */
export async function verifyWorkosAccessToken(
  token: string,
  settings: WorkosTokenSettings,
  jwks?: JWTVerifyGetKey,
): Promise<string | null> {
  try {
    const connect = settings.workosConnect;
    if (connect !== undefined && decodeJwt(token).iss === connect.issuer) {
      const { payload } = await jwtVerify(
        token,
        jwks ?? remoteJwks(`${connect.issuer}/oauth2/jwks`),
        { issuer: connect.issuer, audience: settings.workosClientId },
      );
      // An agent token acts for a user but is not the user, so it must not get the CLI's access.
      if (
        payload.client_id !== connect.clientId ||
        payload.sub_profile === "ai_agent" ||
        typeof payload.sub !== "string"
      )
        return null;
      return payload.sub;
    }
    const clientId = settings.workosClientId;
    const { payload } = await jwtVerify(
      token,
      jwks ?? remoteJwks(`${WORKOS_API}/sso/jwks/${encodeURIComponent(clientId)}`),
      { issuer: `${WORKOS_API}/user_management/${clientId}` },
    );
    if (payload.client_id !== clientId || typeof payload.sub !== "string") return null;
    return payload.sub;
  } catch {
    return null;
  }
}

/** The status and JSON body of a WorkOS response. `body` is `null` when the body is not JSON. */
export interface WorkosReply {
  readonly status: number;
  readonly body: unknown;
}

export function isSuccessfulReply(reply: WorkosReply): boolean {
  return reply.status >= 200 && reply.status < 300;
}

/** A WorkOS management API call. `body` is a JSON string. */
export interface WorkosRequestInit {
  readonly method?: "POST" | "PUT" | "DELETE";
  readonly body?: string;
}

export class Workos extends Context.Service<
  Workos,
  {
    readonly verifyAccessToken: (token: string) => Effect.Effect<string | null>;
    readonly request: (
      path: string,
      init?: WorkosRequestInit,
      allowNotFound?: boolean,
    ) => Effect.Effect<unknown, WorkosRequestError>;
    readonly connect: (grant: WorkosConnectGrant) => Effect.Effect<WorkosReply, WorkosRequestError>;
    readonly authenticate: (grant: WorkosGrant) => Effect.Effect<WorkosReply, WorkosRequestError>;
    readonly revokeSession: (sessionId: string) => Effect.Effect<void, WorkosRequestError>;
  }
>()("@tunnel/core/auth/Workos") {}

export const workosLayer = Layer.effect(
  Workos,
  Effect.gen(function* () {
    const config = yield* CoreConfig;
    const httpClient = yield* HttpClient.HttpClient;
    const send = (request: HttpClientRequest.HttpClientRequest) =>
      httpClient.execute(request).pipe(
        Effect.flatMap((response) =>
          response.json.pipe(
            Effect.orElseSucceed((): null => null),
            Effect.map((body): WorkosReply => ({ status: response.status, body })),
          ),
        ),
        Effect.mapError(
          (cause) => new WorkosRequestError({ message: "WorkOS request failed", cause }),
        ),
      );
    const verifyAccessToken = Effect.fn("workos.verify_access_token")(function* (token: string) {
      return yield* Effect.promise(() => verifyWorkosAccessToken(token, config));
    });
    const request = Effect.fn("workos.request")(function* (
      path: string,
      init?: WorkosRequestInit,
      allowNotFound = false,
    ) {
      if (config.workosApiKey === undefined)
        return yield* Effect.fail(
          new WorkosRequestError({ message: "WORKOS_API_KEY is not configured" }),
        );
      const base = HttpClientRequest.make(init?.method ?? "GET")(`${WORKOS_API}${path}`).pipe(
        HttpClientRequest.bearerToken(config.workosApiKey),
      );
      const reply = yield* send(
        init?.body === undefined
          ? base
          : HttpClientRequest.bodyText(base, init.body, "application/json"),
      );
      if (allowNotFound && reply.status === 404) return null;
      if (!isSuccessfulReply(reply))
        return yield* Effect.fail(
          new WorkosRequestError({
            message: `WorkOS request failed with status ${reply.status}`,
          }),
        );
      return reply.body;
    });
    const connect = Effect.fn("workos.connect")(function* (grant: WorkosConnectGrant) {
      const settings = config.workosConnect;
      if (settings === undefined)
        return yield* Effect.fail(
          new WorkosRequestError({ message: "WorkOS Connect is not configured" }),
        );
      const body = new URLSearchParams({ client_id: settings.clientId });
      if (grant.kind === "device") body.set("scope", "openid offline_access");
      else if (grant.kind === "device-token") {
        body.set("grant_type", "urn:ietf:params:oauth:grant-type:device_code");
        body.set("device_code", grant.deviceCode);
      } else {
        body.set("grant_type", "refresh_token");
        body.set("refresh_token", grant.refreshToken);
      }
      const path = grant.kind === "device" ? "device_authorization" : "token";
      return yield* send(
        HttpClientRequest.post(`${settings.issuer}/oauth2/${path}`).pipe(
          HttpClientRequest.bodyUrlParams(body),
        ),
      );
    });
    const authenticate = Effect.fn("workos.authenticate")(function* (grant: WorkosGrant) {
      if (config.workosApiKey === undefined)
        return yield* Effect.fail(
          new WorkosRequestError({ message: "WORKOS_API_KEY is not configured" }),
        );
      const payload =
        grant.kind === "refresh"
          ? {
              client_id: config.workosClientId,
              client_secret: config.workosApiKey,
              grant_type: "refresh_token",
              refresh_token: grant.refreshToken,
            }
          : {
              client_id: config.workosClientId,
              client_secret: config.workosApiKey,
              grant_type: "authorization_code",
              code: grant.code,
              ...(grant.codeVerifier === undefined ? {} : { code_verifier: grant.codeVerifier }),
              ...(grant.ipAddress === undefined ? {} : { ip_address: grant.ipAddress }),
              ...(grant.userAgent === undefined ? {} : { user_agent: grant.userAgent }),
            };
      return yield* send(
        HttpClientRequest.post(`${WORKOS_API}/user_management/authenticate`).pipe(
          HttpClientRequest.bodyText(JSON.stringify(payload), "application/json"),
        ),
      );
    });
    const revokeSession = Effect.fn("workos.revoke_session")(function* (sessionId: string) {
      if (config.workosApiKey === undefined)
        return yield* Effect.fail(
          new WorkosRequestError({ message: "WORKOS_API_KEY is not configured" }),
        );
      const reply = yield* send(
        HttpClientRequest.post(`${WORKOS_API}/user_management/sessions/revoke`).pipe(
          HttpClientRequest.bearerToken(config.workosApiKey),
          HttpClientRequest.bodyText(JSON.stringify({ session_id: sessionId }), "application/json"),
        ),
      );
      if (!isSuccessfulReply(reply))
        return yield* Effect.fail(
          new WorkosRequestError({
            message: `WorkOS request failed with status ${reply.status}`,
          }),
        );
    });
    return Workos.of({ verifyAccessToken, request, connect, authenticate, revokeSession });
  }),
);
