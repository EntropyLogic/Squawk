# Squawk — brand SVG assets

Open-source radio programming, reimagined.

These are actual editable SVG vectors **reconstructed from the approved parrot-themed design board**, not embedded PNGs. The original presentation was a raster rendering, so these are a faithful visual recreation rather than source-identical illustrator paths.

## Core files

- `squawk-parrot-full-color.svg` — layered illustrated parrot, scalable; transparent background.
- `squawk-parrot-flat.svg` — reduced gradients/details for small displays, transparent.
- `squawk-logo-horizontal.svg` — primary symbol + wordmark, transparent.
- `squawk-logo-horizontal-white-type.svg` — parrot with white wordmark for dark UI.
- `squawk-logo-stacked.svg` — portrait lockup.
- `squawk-logo-mono-ink.svg` — single-color dark lockup on cloud background.
- `squawk-logo-mono-white.svg` — white mark + wordmark on ink background.
- `squawk-parrot-mono-ink.svg`, `squawk-parrot-mono-white.svg` — single-color symbol.
- `squawk-app-icon-dark.svg`, `squawk-app-icon-light.svg` — dock/app icons; rounded-square backgrounds.
- `squawk-favicon.svg` — compact icon for website/browser contexts.
- `squawk-ui-*.svg` — optional themed starter UI icons.
- `brand-tokens.json` — copyable colors/fonts.

## Colors

Ink `#0B1F2A` · Teal `#00B3B8` · Parrot Green `#22C55E` · Amber `#FBBF24` · Coral `#FF5A3C` · Cloud `#F7F8F5`.

## Use in code

```jsx
// React / Next.js
<img src="/brand/squawk-logo-horizontal.svg" alt="Squawk" width={240} />
```

```html
<link rel="icon" type="image/svg+xml" href="/brand/squawk-favicon.svg" />
```

```css
:root {
  --sq-ink: #0B1F2A;
  --sq-teal: #00B3B8;
  --sq-green: #22C55E;
  --sq-amber: #FBBF24;
  --sq-coral: #FF5A3C;
  --sq-cloud: #F7F8F5;
}
```

Wordmark files contain **outlined letter paths**, so no fonts are required to render the logo. The illustrated logo is made of native paths, circles and optional SVG gradients; no external files. Space Grotesk / Inter / IBM Plex Mono are recommendations for *application typography*, not dependencies of the wordmark assets.

The logo art is newly reconstructed for Squawk; it is not a copy of Parrot OS branding. If you distribute a CHIRP fork, honor upstream GPLv3 terms and attribution notices. Before release, verify Squawk name/trademark availability.
