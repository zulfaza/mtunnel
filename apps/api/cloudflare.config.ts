import { bindings, defineConfig, exports, triggers, type WorkerConfig } from "cf/config";

type WorkerEnv = NonNullable<WorkerConfig["env"]>;

const rateLimiters = {
  AUTH_RATE_LIMITER: bindings.rateLimit({ namespace: "1001", simple: { limit: 30, period: 60 } }),
  PROXY_RATE_LIMITER: bindings.rateLimit({ namespace: "1002", simple: { limit: 300, period: 60 } }),
  PREVIEW_RATE_LIMITER: bindings.rateLimit({
    namespace: "1003",
    simple: { limit: 10, period: 60 },
  }),
  API_RATE_LIMITER: bindings.rateLimit({ namespace: "1004", simple: { limit: 60, period: 60 } }),
};

// Unlike Wrangler, `cf dev` fills only declared secrets from `.dev.vars`, so local modes declare
// every key that `.dev.vars.example` sets. Production secrets: AUTH_SECRET, WORKOS_API_KEY,
// CLOUDFLARE_API_TOKEN, CLOUDFLARE_ZONE_ID, POSTHOG_API_KEY.
const localSecrets = {
  AUTH_SECRET: bindings.secret(),
  AUTH_MODE: bindings.secret(),
  DEV_AUTH_SECRET: bindings.secret(),
  WORKOS_CLIENT_ID: bindings.secret(),
  WORKOS_API_KEY: bindings.secret(),
  DEV_ROUTING: bindings.secret(),
  TUNNEL_DOMAIN: bindings.secret(),
};

function apiWorker(name: string, env: WorkerEnv) {
  return {
    name,
    compatibilityDate: "2026-07-01",
    entrypoint: "src/index.ts",
    env: {
      ...env,
      TUNNELS: bindings.durableObject({ worker: name, exportName: "TunnelDO" }),
      REGISTRY: bindings.durableObject({ worker: name, exportName: "RegistryDO" }),
      ...rateLimiters,
    },
    exports: {
      TunnelDO: exports.durableObject({ storage: "sqlite" }),
      RegistryDO: exports.durableObject({ storage: "sqlite" }),
    },
  };
}

export default defineConfig(({ mode }) => {
  // Vitest evaluates this file in `test` mode by default; the e2e script passes `--mode test`.
  // That Worker runs only locally, so it has no account, routes, or remote resources.
  if (mode === "test") {
    return {
      worker: apiWorker("mtunnel-api-test", {
        PREVIEW_DOMAIN: bindings.text("preview.worker.test"),
        CUSTOM_DOMAIN_CNAME: bindings.text("cname.worker.test"),
        REQUEST_TIMEOUT_MS: bindings.text("500"),
        MAX_PENDING_REQUESTS: bindings.text("100"),
        // scripts/e2e.mjs applies migrations to this ID.
        DOMAINS: bindings.d1({
          name: "mtunnel-domains",
          id: "15dd4ce4-cbb0-4d6d-b6a1-0c39aef6dbc9",
        }),
        PREVIEWS: bindings.r2({ name: "mtunnel-previews" }),
        mtunnel_previews: bindings.r2({ name: "mtunnel-previews" }),
        ...localSecrets,
      }),
    };
  }

  const env: WorkerEnv = {
    TUNNEL_DOMAIN: bindings.text("makarima.xyz"),
    PREVIEW_DOMAIN: bindings.text("preview.makarima.xyz"),
    CUSTOM_DOMAIN_CNAME: bindings.text("cname.makarima.xyz"),
    WORKOS_CLIENT_ID: bindings.text("client_01K65Z0KMSGX9H9XQDN5TECBYD"),
    WORKOS_AUTHKIT_DOMAIN: bindings.text("https://dazzling-jungle-25.authkit.app"),
    WORKOS_CONNECT_CLIENT_ID: bindings.text("client_01M8N9MNA2WVPT9ZWDH9QSF0H9"),
    DEV_ROUTING: bindings.text("false"),
    REQUEST_TIMEOUT_MS: bindings.text("30000"),
    MAX_PENDING_REQUESTS: bindings.text("100"),
    MAX_REQUEST_BYTES: bindings.text("52428800"),
    MAX_RESPONSE_BYTES: bindings.text("104857600"),
    MAX_PREVIEW_FILE_BYTES: bindings.text("104857600"),
    MAX_PREVIEW_FILES: bindings.text("500"),
    PREVIEW_TTL_SECONDS: bindings.text("604800"),
    HEARTBEAT_INTERVAL_MS: bindings.text("20000"),
    HEARTBEAT_TIMEOUT_MS: bindings.text("60000"),
    POSTHOG_HOST: bindings.text("https://eu.i.posthog.com"),
    DOMAINS: bindings.d1({
      name: "mtunnel-domains",
      id: "d73b0447-a7ec-47c8-a804-30578f053b7c",
      dev: { remote: true },
    }),
    PREVIEWS: bindings.r2({ name: "mtunnel-previews" }),
    mtunnel_previews: bindings.r2({ name: "mtunnel-previews", dev: { remote: true } }),
  };
  return {
    accountId: "d208f39f5e99d9721643730ff43b738b",
    worker: {
      // `cf dev` runs in `development` mode; `cf build` and `cf deploy` run in `production` mode.
      ...apiWorker("mtunnel-api", mode === "development" ? { ...env, ...localSecrets } : env),
      observability: { enabled: true, headSamplingRate: 0.1 },
      domains: ["api.makarima.xyz", "cname.makarima.xyz"],
      triggers: [
        triggers.fetch({ pattern: "*.makarima.xyz/*", zone: "3a5b618dd10571f2c8b61df91aca11ee" }),
        triggers.scheduled({ schedule: "23 * * * *" }),
      ],
    },
  };
});
