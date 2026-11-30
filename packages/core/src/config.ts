import { Context } from "effect";

/**
 * The WorkOS Connect application that the CLI signs in with. `issuer` is the AuthKit domain
 * origin, which is both the `iss` of Connect access tokens and the base of the OAuth endpoints.
 */
export interface WorkosConnectConfig {
  readonly issuer: string;
  readonly clientId: string;
}

/**
 * Parses the Connect settings from their environment variables. Both must be set, or neither:
 * one without the other is a deployment mistake, so it throws instead of silently disabling
 * Connect sign-in.
 */
export function parseWorkosConnectConfig(
  authkitDomain: string | undefined,
  clientId: string | undefined,
): WorkosConnectConfig | undefined {
  if (authkitDomain === undefined && clientId === undefined) return undefined;
  if (authkitDomain === undefined || clientId === undefined || clientId === "")
    throw new Error("Set WORKOS_AUTHKIT_DOMAIN and WORKOS_CONNECT_CLIENT_ID together");
  if (!URL.canParse(authkitDomain)) throw new Error("WORKOS_AUTHKIT_DOMAIN is not a URL");
  const url = new URL(authkitDomain);
  if (url.protocol !== "https:" || url.origin !== authkitDomain.replace(/\/$/u, ""))
    throw new Error("WORKOS_AUTHKIT_DOMAIN must be an https origin");
  return { issuer: url.origin, clientId };
}

export interface CoreConfigShape {
  readonly tunnelDomain: string;
  readonly previewDomain: string;
  readonly customDomainCname: string;
  readonly workosClientId: string;
  readonly workosConnect?: WorkosConnectConfig;
  readonly workosApiKey?: string;
  readonly cloudflareApiToken?: string;
  readonly cloudflareZoneId?: string;
  readonly authSecret?: string;
  readonly authMode?: string;
  readonly devAuthSecret?: string;
  readonly posthogApiKey?: string;
  readonly posthogHost?: string;
  readonly maximumPreviewFileBytes?: number;
  readonly maximumPreviewFiles?: number;
  readonly previewTtlSeconds?: number;
}

export class CoreConfig extends Context.Service<CoreConfig, CoreConfigShape>()(
  "@tunnel/core/config/CoreConfig",
) {}
