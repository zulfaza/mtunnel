import { Effect, Schema } from "effect";
import { Errors, Previews, Schemas, type Runtime } from "@tunnel/core";
import { authenticateUser, authErrorResponse } from "../../auth/workos.js";
import type { Env } from "../../env.js";
import { jsonError, jsonResponse } from "../../utils/json.js";
import { runCore } from "../../runtime.js";

const decodePreviewUpdateRequest = Schema.decodeUnknownOption(Schemas.PreviewUpdateRequest);

function respond<A>(
  env: Env,
  effect: Effect.Effect<A, Errors.CoreError, Runtime.CoreServices>,
  status: number,
): Promise<Response> {
  return runCore(
    env,
    effect.pipe(
      Effect.match({
        onFailure: (error) => jsonError(error.status, error.code),
        onSuccess: (value) => jsonResponse(value, status),
      }),
    ),
  );
}

async function jsonBody(request: Request): Promise<{ readonly value: unknown } | null> {
  try {
    return { value: await request.json() };
  } catch {
    return null;
  }
}

export async function handlePreviewCreate(request: Request, env: Env): Promise<Response> {
  const auth = await authenticateUser(request, env);
  if (!auth.ok) return authErrorResponse(auth);
  const body = await jsonBody(request);
  if (body === null) return jsonError(400, "bad_request");
  return respond(
    env,
    Effect.gen(function* () {
      const previews = yield* Previews.Previews;
      return yield* previews.create({
        organizationId: auth.organizationId,
        userId: auth.userId,
        request: body.value,
      });
    }),
    201,
  );
}

export async function handlePreviewUpdate(
  request: Request,
  env: Env,
  id: string,
): Promise<Response> {
  const auth = await authenticateUser(request, env);
  if (!auth.ok) return authErrorResponse(auth);
  const body = await jsonBody(request);
  const decoded = body === null ? null : decodePreviewUpdateRequest(body.value);
  if (decoded === null || decoded._tag === "None") return jsonError(400, "bad_request");
  const update = decoded.value;
  return respond(
    env,
    Effect.gen(function* () {
      const previews = yield* Previews.Previews;
      return yield* previews.update({
        organizationId: auth.organizationId,
        userId: auth.userId,
        id,
        visibility: update.visibility,
        ...(update.accessCode === undefined ? {} : { accessCode: update.accessCode }),
      });
    }),
    200,
  );
}

export async function handlePreviewUpload(
  request: Request,
  env: Env,
  id: string,
  path: string,
): Promise<Response> {
  const auth = await authenticateUser(request, env);
  if (!auth.ok) return authErrorResponse(auth);
  const body = request.body;
  if (body === null) return jsonError(400, "bad_request");
  return runCore(
    env,
    Effect.gen(function* () {
      const previews = yield* Previews.Previews;
      return yield* previews.upload({
        organizationId: auth.organizationId,
        userId: auth.userId,
        id,
        path,
        body,
        contentLength: request.headers.get("content-length"),
      });
    }).pipe(
      Effect.match({
        onFailure: (error) => jsonError(error.status, error.code),
        onSuccess: () => new Response(null, { status: 204 }),
      }),
    ),
  );
}

export async function handlePreviewList(request: Request, env: Env): Promise<Response> {
  const auth = await authenticateUser(request, env);
  if (!auth.ok) return authErrorResponse(auth);
  return respond(
    env,
    Effect.gen(function* () {
      const previews = yield* Previews.Previews;
      return { previews: yield* previews.list(auth.organizationId) };
    }),
    200,
  );
}

export async function handlePreviewDelete(
  request: Request,
  env: Env,
  id: string,
): Promise<Response> {
  const auth = await authenticateUser(request, env);
  if (!auth.ok) return authErrorResponse(auth);
  return respond(
    env,
    Effect.gen(function* () {
      const previews = yield* Previews.Previews;
      return yield* previews.delete({
        organizationId: auth.organizationId,
        userId: auth.userId,
        id,
      });
    }),
    200,
  );
}

export function previewUploadPath(
  pathname: string,
): { readonly id: string; readonly path: string } | null {
  const match = /^\/api\/v1\/previews\/([a-z2-7]{26})\/files\/(.+)$/u.exec(pathname);
  if (match?.[1] === undefined || match[2] === undefined) return null;
  try {
    const path = decodeURIComponent(match[2]);
    return Schemas.isPreviewPath(path) ? { id: match[1], path } : null;
  } catch {
    return null;
  }
}

export function previewIDFromPath(pathname: string): string | null {
  const match = /^\/api\/v1\/previews\/([a-z2-7]{26})$/u.exec(pathname);
  return match?.[1] ?? null;
}

export async function cleanupExpiredPreviews(env: Env): Promise<void> {
  await runCore(
    env,
    Effect.gen(function* () {
      const previews = yield* Previews.Previews;
      yield* previews.cleanupExpired();
    }),
  );
  const now = Date.now();
  await env.DOMAINS.batch([
    env.DOMAINS.prepare("DELETE FROM preview_access_grants WHERE expires_at <= ?").bind(now),
    env.DOMAINS.prepare(
      "DELETE FROM preview_access_codes WHERE NOT EXISTS (SELECT 1 FROM previews WHERE previews.document_id = preview_access_codes.document_id)",
    ),
    env.DOMAINS.prepare(
      "DELETE FROM preview_access_grants WHERE NOT EXISTS (SELECT 1 FROM previews WHERE previews.document_id = preview_access_grants.document_id)",
    ),
  ]);
}
