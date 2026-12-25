#!/usr/bin/env node
// Post-build SEO acceptance check: scans dist/ and fails (exit 1) on any violation.
// Usage: npm run build && npm run verify:seo
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { JSDOM } from 'jsdom';
import { SITE_URL } from '../src/config/site-url.mjs';
import { AD_SLOTS, ADS_SLOTS_ENABLED, ADSENSE_VERIFY_ENABLED, IS_CUSTOM_DOMAIN, adsTxtContent } from '../src/config/ads.mjs';

const DIST = new URL('../dist/', import.meta.url).pathname;
const NON_INDEXABLE = new Set(['/404/']);
const SKIP_FILES = [/^google[\w-]+\.html$/];
const errors = [];
const warnings = [];
const fail = (msg) => errors.push(msg);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const allFiles = walk(DIST);
const htmlFiles = allFiles.filter((f) => f.endsWith('.html') && !SKIP_FILES.some((re) => re.test(f.split(sep).pop())));

function routeOf(file) {
  const rel = '/' + relative(DIST, file).split(sep).join('/');
  if (rel === '/404.html') return '/404/';
  return rel.replace(/index\.html$/, '');
}

// ---------- sitemap & robots ----------
const sitemapXml = readFileSync(join(DIST, 'sitemap.xml'), 'utf8');
const sitemapLocs = [...sitemapXml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
if (new Set(sitemapLocs).size !== sitemapLocs.length) fail('sitemap.xml has duplicate <loc> entries');
for (const loc of sitemapLocs) {
  if (!loc.startsWith(`${SITE_URL}/`)) fail(`sitemap <loc> not on SITE_URL: ${loc}`);
  if (!loc.endsWith('/')) fail(`sitemap <loc> missing trailing slash: ${loc}`);
  if (/[?#]/.test(loc)) fail(`sitemap <loc> has query/hash: ${loc}`);
}
const robots = readFileSync(join(DIST, 'robots.txt'), 'utf8');
if (!/^User-agent: \*$/m.test(robots) || !/^Allow: \/$/m.test(robots)) fail('robots.txt missing User-agent/Allow lines');
if (!robots.includes(`Sitemap: ${SITE_URL}/sitemap.xml`)) fail('robots.txt Sitemap line does not use SITE_URL');
if (/Disallow:\s*\/\s*$/m.test(robots)) fail('robots.txt disallows everything');

const headersFile = readFileSync(join(DIST, '_headers'), 'utf8');
if (/noindex/i.test(headersFile)) fail('_headers contains noindex');

// ---------- per-page checks ----------
const seen = { title: new Map(), description: new Map(), h1: new Map() };
const canonicals = new Map();
const linkGraph = new Map();
const report = [];

const previewHost = new RegExp(`[a-z0-9-]+\\.${new URL(SITE_URL).host.replace(/\./g, '\\.')}`, 'i');

for (const file of htmlFiles) {
  const route = routeOf(file);
  const html = readFileSync(file, 'utf8');
  const { document } = new JSDOM(html).window;
  const indexable = !NON_INDEXABLE.has(route);

  const title = document.querySelector('title')?.textContent?.trim() ?? '';
  const description = document.querySelector('meta[name="description"]')?.getAttribute('content')?.trim() ?? '';
  const h1s = [...document.querySelectorAll('h1')].map((h) => h.textContent.replace(/\s+/g, ' ').trim());
  const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? '';

  if (!title) fail(`${route}: empty <title>`);
  if (!description) fail(`${route}: empty meta description`);
  if (h1s.length !== 1 || !h1s[0]) fail(`${route}: expected exactly 1 non-empty <h1>, found ${h1s.length}`);
  for (const [key, value] of [['title', title], ['description', description], ['h1', h1s[0] ?? '']]) {
    if (seen[key].has(value)) fail(`${route}: duplicate ${key} (also on ${seen[key].get(value)}): "${value}"`);
    else seen[key].set(value, route);
  }
  if (/noindex/i.test(html)) fail(`${route}: contains "noindex"`);
  if (/EPUB Cover Converter/i.test(html)) fail(`${route}: contains legacy "EPUB Cover Converter"`);
  if (previewHost.test(html)) fail(`${route}: references a preview subdomain`);

  if (indexable) {
    if (!canonical.startsWith(`${SITE_URL}/`)) fail(`${route}: canonical not on SITE_URL: "${canonical}"`);
    if (canonical !== `${SITE_URL}${route}`) fail(`${route}: canonical is not self-referencing: ${canonical}`);
    canonicals.set(canonical, route);
    for (const prop of ['og:title', 'og:description', 'og:type', 'og:url']) {
      const v = document.querySelector(`meta[property="${prop}"]`)?.getAttribute('content');
      if (!v) fail(`${route}: missing ${prop}`);
    }
    const ogUrl = document.querySelector('meta[property="og:url"]')?.getAttribute('content');
    if (ogUrl !== canonical) fail(`${route}: og:url (${ogUrl}) != canonical`);

    // Structured data
    const types = [];
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      let data;
      try { data = JSON.parse(s.textContent); } catch { fail(`${route}: invalid JSON-LD`); continue; }
      types.push(data['@type']);
      const urls = JSON.stringify(data).match(/https?:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+[^\s"]*/gi) ?? [];
      for (const u of urls) if (!u.startsWith(SITE_URL) && !u.startsWith('https://schema.org')) fail(`${route}: JSON-LD URL off-site: ${u}`);
      if (data['@type'] === 'WebApplication') {
        if (data.applicationCategory !== 'UtilitiesApplication' || data.operatingSystem !== 'Any' || data.offers?.price !== '0')
          fail(`${route}: WebApplication schema missing required fields`);
      }
      if (data['@type'] === 'Article' && (!data.datePublished || !data.dateModified)) fail(`${route}: Article missing dates`);
      if (data['@type'] === 'FAQPage') {
        const bodyText = document.body.textContent;
        for (const q of data.mainEntity) if (!bodyText.includes(q.name)) fail(`${route}: FAQ question not rendered in HTML: ${q.name}`);
      }
    }
    if (!types.includes('BreadcrumbList')) fail(`${route}: missing BreadcrumbList`);
    const isTool = types.includes('WebApplication');
    const isGuide = route.startsWith('/guides/') && route !== '/guides/';
    if (isTool && !types.includes('FAQPage')) fail(`${route}: tool page missing FAQPage`);
    if (isGuide && !types.includes('Article')) fail(`${route}: guide missing Article`);

    // Static content sanity: page has real body text without JS
    const words = document.querySelector('main')?.textContent.split(/\s+/).filter(Boolean).length ?? 0;
    if (words < 150) fail(`${route}: only ${words} words of static text (min 150)`);
    if (isGuide) {
      const article = document.querySelector('article');
      const proseWords = [article?.querySelector('header'), article?.querySelector('.guide-prose')]
        .map((el) => el?.textContent ?? '')
        .join(' ')
        .split(/\s+/)
        .filter(Boolean).length;
      if (proseWords < 700 || proseWords > 1100) warnings.push(`${route}: guide body is ${proseWords} words (target 700–1,100)`);
    }
    report.push({ route, titleLen: title.length, descLen: description.length, words, types: types.join('+') });
  }

  // Internal links
  const targets = new Set();
  for (const a of document.querySelectorAll('a[href]')) {
    let href = a.getAttribute('href');
    if (/^(mailto:|tel:|javascript:|#)/.test(href)) continue;
    if (href.startsWith(SITE_URL)) href = href.slice(SITE_URL.length) || '/';
    if (/^https?:\/\//.test(href)) continue;
    const path = href.split(/[?#]/)[0];
    if (!path.startsWith('/')) { fail(`${route}: relative link "${href}"`); continue; }
    const candidate = path.endsWith('/') ? join(DIST, path, 'index.html') : join(DIST, path);
    if (!existsSync(candidate)) fail(`${route}: dead internal link → ${href}`);
    else if (!path.endsWith('/') && !/\.[a-z0-9]+$/i.test(path)) fail(`${route}: link missing trailing slash → ${href}`);
    if (path.endsWith('/')) targets.add(path);
  }
  linkGraph.set(route, targets);
}

// canonical <-> sitemap 1:1
const sitemapSet = new Set(sitemapLocs);
for (const c of canonicals.keys()) if (!sitemapSet.has(c)) fail(`canonical not in sitemap: ${c}`);
for (const loc of sitemapLocs) if (!canonicals.has(loc)) fail(`sitemap <loc> has no matching page canonical: ${loc}`);

// Crawl depth from home
const depth = new Map([['/', 0]]);
const queue = ['/'];
while (queue.length) {
  const r = queue.shift();
  for (const t of linkGraph.get(r) ?? []) if (!depth.has(t)) { depth.set(t, depth.get(r) + 1); queue.push(t); }
}
for (const loc of sitemapLocs) {
  const r = loc.slice(SITE_URL.length);
  const d = depth.get(r);
  if (d === undefined) fail(`${r}: not reachable from home`);
  else if (d > 2) fail(`${r}: ${d} clicks from home (max 2)`);
}

// --- AdSense safety & trust pages -------------------------------------------
const TRUST_PAGES = ['/privacy/', '/terms/', '/about/', '/contact/'];
const NO_ADS_ROUTES = new Set([...TRUST_PAGES, '/404/']);
const AD_MARKERS = /adsbygoogle|pagead2\.googlesyndication\.com/;
const STALE_CLAIMS = [
  /clears when you refresh/i,
  /verified (?:against|with) W3C EPUBCheck/i,
  /funded by ads/i,
];
const homeHtml = readFileSync(join(DIST, 'index.html'), 'utf8');
const homeFooter = new JSDOM(homeHtml).window.document.querySelector('footer');
for (const page of TRUST_PAGES) {
  if (!canonicals.has(`${SITE_URL}${page}`)) fail(`trust page missing or not indexable: ${page}`);
  if (!homeFooter?.querySelector(`a[href="${page}"]`)) fail(`trust page not linked from the home footer: ${page}`);
}
for (const file of htmlFiles) {
  const route = routeOf(file);
  const html = readFileSync(file, 'utf8');
  const hasAds = AD_MARKERS.test(html);
  if (hasAds && !ADS_SLOTS_ENABLED) fail(`${route}: ad code present but ads are not enabled for this build`);
  if (hasAds && NO_ADS_ROUTES.has(route)) fail(`${route}: ad code on a page that must never carry ads`);
  if (/google-adsense-account/.test(html) && route === '/404/') fail('/404/: google-adsense-account meta on the error page');
  if (/google-adsense-account/.test(html) && !ADSENSE_VERIFY_ENABLED) fail(`${route}: google-adsense-account meta without AdSense config`);
  for (const re of STALE_CLAIMS) if (re.test(html)) fail(`${route}: stale/unverifiable claim matches ${re}`);
}
const privacyPath = join(DIST, 'privacy', 'index.html');
const privacyHtml = existsSync(privacyPath) ? readFileSync(privacyPath, 'utf8') : '';
for (const key of ['chapterbind_workspace_db', 'chapterbind_workspace_fallback_v1', 'chapterbind_cover_handoff_db']) {
  if (!privacyHtml.includes(key)) fail(`/privacy/: does not disclose browser storage "${key}"`);
}
if (ADSENSE_VERIFY_ENABLED && !privacyHtml.includes('policies.google.com/technologies/partner-sites')) {
  fail('/privacy/: AdSense enabled but the Google advertising disclosure is missing');
}
if (ADS_SLOTS_ENABLED) {
  for (const [name, id] of Object.entries(AD_SLOTS)) if (!id) fail(`ads enabled but slot "${name}" has no PUBLIC_AD_SLOT_* id`);
}
const adsTxtPath = join(DIST, 'ads.txt');
const expectedAdsTxt = adsTxtContent();
if (existsSync(adsTxtPath)) {
  const body = readFileSync(adsTxtPath, 'utf8');
  if (!IS_CUSTOM_DOMAIN) fail('ads.txt must not be published on a pages.dev / localhost origin');
  if (!/^google\.com, pub-\d{16}, DIRECT, f08c47fec0942fa0$/m.test(body)) fail('ads.txt line is malformed');
  if (body !== expectedAdsTxt) fail('ads.txt does not match the AdSense config');
} else if (expectedAdsTxt) {
  fail('AdSense is configured but dist/ads.txt was not generated');
}

// Legacy copy in client bundles
for (const f of allFiles.filter((f) => f.endsWith('.js'))) {
  if (/EPUB Cover Converter/.test(readFileSync(f, 'utf8'))) fail(`${relative(DIST, f)}: JS bundle contains "EPUB Cover Converter"`);
}

console.table(report);
console.log(`\nPages: ${htmlFiles.length} HTML (${canonicals.size} indexable) · Sitemap URLs: ${sitemapLocs.length} · SITE_URL: ${SITE_URL}`);
for (const w of warnings) console.warn(`WARN  ${w}`);
if (errors.length) {
  for (const e of errors) console.error(`FAIL  ${e}`);
  console.error(`\n${errors.length} SEO check(s) failed.`);
  process.exit(1);
}
console.log('\nAll SEO checks passed ✔');
