import type { APIRoute } from 'astro';
import { SITEMAP_EXCLUDE, absoluteUrl, routeLastModified } from '@/config/site';

/**
 * Generated at build time from every page file under src/pages, so new pages are
 * picked up automatically. <loc> uses absoluteUrl(), the same helper that builds
 * each page's <link rel="canonical">, so the two always match.
 */
const pageModules = import.meta.glob('./**/*.astro');

function routeFromFile(file: string): string | null {
  let route = file.replace(/^\.\//, '/').replace(/\.astro$/, '');
  if (route.includes('[')) return null; // dynamic routes would need getStaticPaths
  route = route.replace(/\/index$/, '/');
  if (!route.endsWith('/')) route = `${route}/`;
  return route;
}

export const GET: APIRoute = () => {
  const routes = Object.keys(pageModules)
    .map(routeFromFile)
    .filter((route): route is string => route !== null && !SITEMAP_EXCLUDE.includes(route))
    .sort((a, b) => (a === '/' ? -1 : b === '/' ? 1 : a.localeCompare(b)));

  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${routes
  .map(
    (route) => `  <url>
    <loc>${absoluteUrl(route)}</loc>
    <lastmod>${routeLastModified(route)}</lastmod>
  </url>`
  )
  .join('\n')}
</urlset>
`;

  return new Response(body, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  });
};
