import { Context, Effect, Layer, Option } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { CoreConfig } from "./config.js";

export type AnalyticsProperties = Readonly<Record<string, string | number | boolean | undefined>>;

export interface AnalyticsEvent {
  readonly event: string;
  readonly distinctId?: string;
  readonly organizationId?: string;
  readonly properties?: AnalyticsProperties;
}

const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";

export class Analytics extends Context.Service<
  Analytics,
  { readonly capture: (input: AnalyticsEvent) => Effect.Effect<void> }
>()("@tunnel/core/analytics/Analytics") {}

export const analyticsLayer = Layer.effect(
  Analytics,
  Effect.gen(function* () {
    const config = yield* CoreConfig;
    const httpClient = yield* HttpClient.HttpClient;
    const capture = Effect.fn("analytics.capture")(function* (input: AnalyticsEvent) {
      if (config.posthogApiKey === undefined || config.posthogApiKey === "") return;
      const properties = Object.fromEntries(
        Object.entries(input.properties ?? {}).filter(
          (entry): entry is [string, string | number | boolean] => entry[1] !== undefined,
        ),
      );
      const host = (config.posthogHost ?? DEFAULT_POSTHOG_HOST).replace(/\/+$/u, "");
      const body = JSON.stringify({
        api_key: config.posthogApiKey,
        event: input.event,
        properties: {
          ...properties,
          distinct_id: input.distinctId ?? crypto.randomUUID(),
          ...(input.organizationId === undefined
            ? { $process_person_profile: false }
            : {
                organization_id: input.organizationId,
                $groups: { organization: input.organizationId },
              }),
          $geoip_disable: true,
        },
      });
      yield* httpClient
        .execute(
          HttpClientRequest.post(`${host}/capture/`).pipe(
            HttpClientRequest.bodyText(body, "application/json"),
          ),
        )
        .pipe(
          Effect.flatMap((response) =>
            Effect.tryPromise(async () => {
              // The response body is not used, so release the connection now.
              await Option.getOrUndefined(HttpClientResponse.toWeb(response))?.body?.cancel();
              if (response.status < 200 || response.status >= 300)
                console.warn("PostHog rejected analytics event", response.status);
            }),
          ),
          Effect.catch((error) =>
            Effect.sync(() => console.warn("Failed to deliver PostHog analytics event", error)),
          ),
        );
    });
    return Analytics.of({ capture });
  }),
);
