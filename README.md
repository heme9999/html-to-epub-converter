# ChapterBind — HTML to EPUB 3 Converter

Static, browser-based HTML to EPUB 3 converter built with **Astro**, **React**, **TypeScript**, **Tailwind CSS**, **DOMPurify**, and **fflate**.

## Local Development & Verification

```bash
npm install
npm run dev          # Local dev server (http://localhost:4321)
npm run typecheck    # Astro & TypeScript checks
npm test             # Run 11 conversion engine test scenarios (Vitest)
npm run build        # Static build to dist/
npm run verify:seo   # Post-build SEO acceptance checks on dist/ (titles, canonicals, sitemap, links, JSON-LD)
```

## Architecture

- `src/lib/epub-engine/`: Pure TypeScript conversion engine decoupled from UI:
  - `file-map.ts`: Relative path resolution, folder normalization, and duplicate image disambiguation
  - `sanitizer.ts`: Offline DOMPurify sanitization, XML NCName normalization, and heading outline extraction
  - `link-rewriter.ts`: Internal anchor and cross-chapter `.xhtml` link rewriting + broken link neutralization
  - `xhtml-serializer.ts`: Strict XML-well-formed XHTML5 serialization
  - `zip-writer.ts`: EPUB OCF ZIP builder (`mimetype` stored uncompressed first with extra field length `0`)
  - `epub-builder.ts`: `META-INF/container.xml`, `EPUB/package.opf`, `EPUB/nav.xhtml`, `EPUB/styles/ebook.css`, and cover packaging
  - `project-manager.ts`: File count/size/pixel limit enforcement and project state helpers
  - `samples.ts`: Built-in bilingual and edge-case sample books
- `src/components/ConverterApp.tsx`: Responsive 3-column desktop studio / stepped mobile UI with sandboxed `<iframe>` preview
- `src/pages/`: SEO landing page (`/`), `/how-to-convert-html-to-epub/`, `/html-to-epub-troubleshooting/`, `/privacy/`, `/about/`, `/contact/`, and `/404`

## Phase 1 Limits & Scope

- Maximum 50 files, 30 HTML chapters, 5 MB per HTML file, 10 MB / 16 MP per image, 50 MB total.
- Supports local HTML/HTM files and JPEG/PNG images (with browser canvas conversion from WebP/GIF/BMP to PNG where supported).
- Remote image URLs (`http://`, `https://`), live URL crawling, DRM removal, PDF/DOCX conversion, and server uploads are intentionally excluded.

## SEO & Routing

- `src/config/site-url.mjs` holds `SITE_URL` (single source of truth; override with the `SITE_URL` env var at build time when moving to a custom domain). Canonicals, `og:url`, JSON-LD, `sitemap.xml` and `robots.txt` all derive from it.
- `src/config/site.ts` is the route registry (core tools, use-case pages, guides, footer columns).
- `/sitemap.xml` and `/robots.txt` are generated at build time by `src/pages/sitemap.xml.ts` and `src/pages/robots.txt.ts`; every page under `src/pages` is included automatically except those in `SITEMAP_EXCLUDE`.
- Renamed routes are 301-redirected in `public/_redirects` (`/epub-cover-converter/` → `/epub-cover-changer/`, `/azw3-converter/` → `/azw3-to-epub/`).

## Advertising (AdSense) — off by default

All ad wiring is build-time gated in `src/config/ads.mjs`; with no env vars the site ships zero ad code and no `ads.txt`. Ads can never turn on for a `*.pages.dev` or localhost `SITE_URL`.

| Stage | Build env (Cloudflare Pages) | Result |
|---|---|---|
| Now | — | No ad code, privacy policy states no ad cookies |
| Applying (custom domain) | `SITE_URL=https://<domain>` `PUBLIC_ADSENSE_CLIENT=ca-pub-XXXXXXXXXXXXXXXX` | `google-adsense-account` meta, `/ads.txt`, Google ad disclosure in `/privacy/` |
| After approval | + `PUBLIC_ADS_ENABLED=true` `PUBLIC_AD_SLOT_GUIDE_BOTTOM` `PUBLIC_AD_SLOT_TOOL_BELOW` `PUBLIC_AD_SLOT_HOME_BELOW` | `adsbygoogle.js` + manual `<AdSlot />` units below the tools / after guide prose |

Pages opt in with `allowAds` on `BaseLayout`; trust pages (privacy, terms, about, contact) and 404 never do. Keep Auto Ads off in the AdSense dashboard and enable its built-in Privacy & messaging CMP for EEA/UK/CH. `X-Frame-Options: DENY` in `public/_headers` is intentional: manual ad units work (ads render in their own child iframes), but the AdSense dashboard's Auto Ads preview cannot frame the site. `npm run verify:seo` fails the build if ad code leaks into a build without ad config or onto a no-ads page, or if `ads.txt` is wrong.
