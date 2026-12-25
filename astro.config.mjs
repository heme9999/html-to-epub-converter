import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import tailwindcss from '@tailwindcss/vite';
import { writeFile } from 'node:fs/promises';
import { SITE_URL } from './src/config/site-url.mjs';
import { adsTxtContent } from './src/config/ads.mjs';

/** Writes dist/ads.txt only when AdSense is configured for a custom domain; otherwise /ads.txt 404s. */
function adsTxt() {
  return {
    name: 'chapterbind-ads-txt',
    hooks: {
      'astro:build:done': async ({ dir }) => {
        const body = adsTxtContent();
        if (body) await writeFile(new URL('ads.txt', dir), body, 'utf8');
      },
    },
  };
}

export default defineConfig({
  output: 'static',
  site: SITE_URL,
  trailingSlash: 'always',
  build: {
    format: 'directory',
  },
  integrations: [react(), adsTxt()],
  vite: {
    plugins: [tailwindcss()],
  },
});
