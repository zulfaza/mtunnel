import { Context, Data, Effect, Layer } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { CoreConfig } from "./config.js";

export class WorkosRequestError extends Data.TaggedError("WorkosRequestError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export type WorkosGrant =
  | { readonly kind: "device" }
  | { readonly kind: "device-token"; readonly deviceCode: string }
  | { readonly kind: "refresh"; readonly refreshToken: string }
  | {
      readonly kind: "authorization-code";
      readonly code: string;
      readonly codeVerifier?: string;
      readonly ipAddress?: string;
      readonly userAgent?: string;
    };

const jwksByClientId = new Map<string, JWTVerifyGetKey>();

function jwksForClient(clientId: string): JWTVerifyGetKey {
  const existing = jwksByClientId.get(clientId);
  if (existing !== undefined) return existing;
  const jwks = createRemoteJWKSet(
    new URL(`https://api.workos.com/sso/jwks/${encodeURIComponent(clientId)}`),
  );
  jwksByClientId.set(clientId, jwks);
  return jwks;
}

export async function verifyWorkosAccessToken(
  token: string,
  clientId: string,
  jwks: JWTVerifyGetKey = jwksForClient(clientId),
): Promise<string | null> {
  try {
    const result = await jwtVerify(token, jwks, {
      issuer: `https://api.workos.com/user_management/${clientId}`,
    });
    if (result.payload.client_id !== clientId || typeof result.payload.sub !== "string")
      return null;
    return result.payload.sub;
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
    readonly form: (
      path: string,
      params: URLSearchParams,
    ) => Effect.Effect<WorkosReply, WorkosRequestError>;
    readonly authenticate: (grant: WorkosGrant) => Effect.Effect<WorkosReply, WorkosRequestError>;
    readonly revokeSession: (sessionId: string) => Effect.Effect<void, WorkosRequestError>;
  }
>()("@tunnel/core/auth/Workos") {}

const WORKOS_API = "https://api.workos.com";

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
      return yield* Effect.promise(() => verifyWorkosAccessToken(token, config.workosClientId));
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
    const form = Effect.fn("workos.form")(function* (path: string, params: URLSearchParams) {
      return yield* send(
        HttpClientRequest.post(`${WORKOS_API}/user_management/${path}`).pipe(
          HttpClientRequest.bodyUrlParams(params),
        ),
      );
    });
    const authenticate = Effect.fn("workos.authenticate")(function* (grant: WorkosGrant) {
      const body = new URLSearchParams({ client_id: config.workosClientId });
      if (grant.kind === "device") return yield* form("authorize/device", body);
      if (grant.kind === "device-token") {
        body.set("device_code", grant.deviceCode);
        body.set("grant_type", "urn:ietf:params:oauth:grant-type:device_code");
        return yield* form("authenticate", body);
      }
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
    return Workos.of({ verifyAccessToken, request, form, authenticate, revokeSession });
  }),
);
