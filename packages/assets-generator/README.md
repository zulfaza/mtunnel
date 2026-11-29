# Asset generator

Deterministic HTML and React image templates.

## Use

```sh
pnpm --filter @tunnel/assets-generator dev
pnpm --filter @tunnel/assets-generator generate -- --template og
pnpm --filter @tunnel/assets-generator generate -- --template og --output packages/assets/public/landing/og.png
pnpm --filter @tunnel/assets-generator generate -- --template dashboard-og --output packages/assets/public/dashboard/og.png
```

The default output is `packages/assets-generator/generated/<template>.png`. Chrome or Chromium is required. Register React components or imported HTML files in `src/templates.tsx`.

Run `pnpm --filter @tunnel/assets generate:icons` to generate the public icons from
`packages/assets/logo-512x512.png`. This command requires FFmpeg.
