import { bindings, defineConfig, triggers } from "cf/config";

// Unlike Wrangler, `cf dev` fills only declared secrets from `.dev.vars`, so development mode
// declares the keys that local auth needs. Production secrets: SESSION_SECRET, WORKOS_API_KEY,
// CLOUDFLARE_API_TOKEN, CLOUDFLARE_ZONE_ID, AUTH_SECRET (must match the API Worker's AUTH_SECRET
// so preview owner tickets verify).
const localSecrets = {
  WORKOS_API_KEY: bindings.secret(),
  SESSION_SECRET: bindings.secret(),
  AUTH_SECRET: bindings.secret(),
};

export default defineConfig(({ mode }) => ({
  accountId: "d208f39f5e99d9721643730ff43b738b",
  worker: {
    name: "mtunnel-dashboard",
    compatibilityDate: "2026-07-31",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "@tanstack/react-start/server-entry",
    triggers: [
      triggers.fetch({ pattern: "app.makarima.xyz/*", zone: "3a5b618dd10571f2c8b61df91aca11ee" }),
    ],
    env: {
      TUNNEL_DOMAIN: bindings.text("makarima.xyz"),
      PREVIEW_DOMAIN: bindings.text("preview.makarima.xyz"),
      CUSTOM_DOMAIN_CNAME: bindings.text("cname.makarima.xyz"),
      WORKOS_CLIENT_ID: bindings.text("client_01K65Z0KMSGX9H9XQDN5TECBYD"),
      DOMAINS: bindings.d1({
        name: "mtunnel-domains",
        id: "d73b0447-a7ec-47c8-a804-30578f053b7c",
        dev: { remote: true },
      }),
      PREVIEWS: bindings.r2({ name: "mtunnel-previews" }),
      TUNNELS: bindings.durableObject({ worker: "mtunnel-api", exportName: "TunnelDO" }),
      REGISTRY: bindings.durableObject({ worker: "mtunnel-api", exportName: "RegistryDO" }),
      // `cf dev` runs in `development` mode; `cf build` and `cf deploy` run in `production` mode.
      ...(mode === "development" ? localSecrets : {}),
    },
  },
}));
