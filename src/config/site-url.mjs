// Single source of truth for the public origin of the site.
// Change this one value (or set SITE_URL in the build environment) when moving
// to a custom domain. No trailing slash.
const fromEnv = typeof process !== 'undefined' ? process.env?.SITE_URL : undefined;

export const SITE_URL = (fromEnv || 'https://html-to-epub-converter.pages.dev').replace(/\/+$/, '');
