import { SITE_URL } from './site-url.mjs';

export { SITE_URL };

export const SITE = {
  brandName: 'ChapterBind',
  siteTitle: 'ChapterBind',
  /** @deprecated use SITE_URL — kept as an alias so every URL still comes from one place. */
  baseUrl: SITE_URL,
  contactEmail: 'mayday0064@gmail.com',
  googleSiteVerification: 'wMz2VDeMwD8R6yiCgJIqFD_wM2wSzrSEauzvCtzKHyw',
  lastUpdated: '2026-12-25',
  tagline: 'Browser-local EPUB maker, EPUB cover changer, and Kindle format toolkit.',
} as const;

/** Build an absolute URL for a site path. Paths always end in "/" (trailingSlash: 'always'). */
export function absoluteUrl(path: string): string {
  if (/^https?:\/\//.test(path)) return path;
  let clean = path.startsWith('/') ? path : `/${path}`;
  if (!clean.endsWith('/') && !/\.[a-z0-9]+$/i.test(clean)) clean = `${clean}/`;
  return `${SITE_URL}${clean}`;
}

export interface NavLink {
  readonly href: string;
  readonly label: string;
  readonly blurb?: string;
}

// ---------------------------------------------------------------------------
// Route registry: tools, scenario landing pages, guides, info pages
// ---------------------------------------------------------------------------

export const CORE_TOOLS = {
  home: { href: '/', label: 'EPUB Studio', blurb: 'Auto-detect any HTML, EPUB, AZW3 or MOBI file.' },
  htmlToEpub: {
    href: '/html-to-epub/',
    label: 'HTML to EPUB Converter',
    blurb: 'Merge up to 30 HTML chapters and local images into EPUB 3.',
  },
  coverChanger: {
    href: '/epub-cover-changer/',
    label: 'EPUB Cover Changer',
    blurb: 'Add or replace the cover of any EPUB 2 / EPUB 3 book.',
  },
  azw3ToEpub: {
    href: '/azw3-to-epub/',
    label: 'AZW3 to EPUB (DRM-Free)',
    blurb: 'Move DRM-free Kindle AZW3 / KF8 books to EPUB 3.',
  },
  epubToMobi: {
    href: '/epub-to-mobi/',
    label: 'EPUB to MOBI (Older Kindles)',
    blurb: 'Build MOBI files for USB sideloading to legacy Kindles.',
  },
} as const satisfies Record<string, NavLink>;

export const USE_CASES = {
  coverKindle: {
    href: '/change-epub-cover-kindle/',
    label: 'Change EPUB Cover for Kindle',
    blurb: 'Fix covers that vanish after Send to Kindle.',
  },
  coverAo3: {
    href: '/add-cover-to-ao3-epub/',
    label: 'Add Cover to AO3 EPUB',
    blurb: 'Give coverless fanfic downloads real cover art.',
  },
  coverIphone: {
    href: '/change-epub-cover-iphone/',
    label: 'Change EPUB Cover on iPhone',
    blurb: 'Files app → Safari → Books, no app install.',
  },
  coverNoCalibre: {
    href: '/change-epub-cover-without-calibre/',
    label: 'Change Cover Without Calibre',
    blurb: 'Swap only the cover; leave every chapter byte alone.',
  },
  mergeHtml: {
    href: '/merge-html-to-epub/',
    label: 'Merge HTML Files into EPUB',
    blurb: 'Combine many HTML files into one book with a TOC.',
  },
  savedWebpage: {
    href: '/saved-webpage-to-epub/',
    label: 'Saved Webpage to EPUB',
    blurb: 'Convert page.html + page_files/ without losing images.',
  },
} as const satisfies Record<string, NavLink>;

export type GuideCategory = 'Covers & Kindle' | 'HTML to EPUB' | 'Formats & Privacy';

export interface GuideMeta extends NavLink {
  readonly category: GuideCategory;
  readonly title: string;
  readonly description: string;
  readonly datePublished: string;
  readonly dateModified: string;
}

export const GUIDES = {
  kindleCoverNotShowing: {
    href: '/guides/kindle-epub-cover-not-showing/',
    label: 'EPUB Cover Not Showing on Kindle',
    category: 'Covers & Kindle',
    title: 'Why EPUB Covers Don’t Show on Kindle (And How to Fix It)',
    description:
      'The four real reasons a Kindle shows a blank or generic cover after Send to Kindle or USB sideloading, and the exact OPF and cache fixes for each one.',
    datePublished: '2026-12-12',
    dateModified: '2026-12-12',
  },
  coverSize: {
    href: '/guides/epub-cover-size-guide/',
    label: 'EPUB Cover Size Guide',
    category: 'Covers & Kindle',
    title: 'Best EPUB Cover Size for Kindle, Kobo & Apple Books',
    description:
      'Recommended EPUB cover dimensions, aspect ratios, file formats and file sizes for Kindle, Kobo and Apple Books, plus how to resize without stretching your artwork.',
    datePublished: '2026-12-12',
    dateModified: '2026-12-12',
  },
  sendToKindle: {
    href: '/guides/send-epub-to-kindle/',
    label: 'Send EPUB to Kindle',
    category: 'Covers & Kindle',
    title: 'How to Send EPUB Files to Kindle (Web, Email & Mobile App)',
    description:
      'Step-by-step instructions for sending EPUB files to a Kindle via the Send to Kindle website, your Kindle email address, the Kindle mobile app and the desktop app.',
    datePublished: '2026-12-12',
    dateModified: '2026-12-25',
  },
  missingImages: {
    href: '/guides/fix-missing-images-html-to-epub/',
    label: 'Fix Missing Images in HTML to EPUB',
    category: 'HTML to EPUB',
    title: 'How to Fix Missing Images When Converting HTML to EPUB',
    description:
      'Why images disappear when converting HTML to EPUB — remote URLs, broken relative paths, lazy-loaded src attributes, unsupported formats — and how to fix each case.',
    datePublished: '2026-12-12',
    dateModified: '2026-12-12',
  },
  brokenToc: {
    href: '/guides/fix-broken-epub-toc/',
    label: 'Fix Broken EPUB TOC & Duplicate IDs',
    category: 'HTML to EPUB',
    title: 'How to Fix Broken Table of Contents & Duplicate IDs in EPUB',
    description:
      'Diagnose EPUB tables of contents that are empty, flat, out of order or jump to the wrong place, and clean up the duplicate id attributes that cause it.',
    datePublished: '2026-12-12',
    dateModified: '2026-12-12',
  },
  epubVsMobi: {
    href: '/guides/epub-vs-mobi-kindle/',
    label: 'EPUB vs MOBI for Kindle',
    category: 'Formats & Privacy',
    title: 'EPUB vs MOBI for Kindle: Which Format Should You Use?',
    description:
      'When to send EPUB and when you still need MOBI: a device-by-device comparison of Send to Kindle, USB sideloading, older Kindle models and reading apps.',
    datePublished: '2026-12-12',
    dateModified: '2026-12-12',
  },
  azw3ToKobo: {
    href: '/guides/azw3-to-kobo-apple-books/',
    label: 'Move AZW3 Books to Kobo or Apple Books',
    category: 'Formats & Privacy',
    title: 'How to Move DRM-Free Kindle AZW3 Books to Kobo or Apple Books',
    description:
      'Find your DRM-free AZW3 files, check whether they are really DRM-free, convert them to EPUB 3 and load them onto a Kobo or into Apple Books with covers intact.',
    datePublished: '2026-12-12',
    dateModified: '2026-12-25',
  },
  localVsCloud: {
    href: '/guides/browser-local-vs-cloud-epub-converters/',
    label: 'Browser-Local vs Cloud Converters',
    category: 'Formats & Privacy',
    title: 'Why Browser-Local EPUB Conversion Matters for Unpublished Drafts',
    description:
      'What actually happens to a manuscript uploaded to a cloud EPUB converter, how browser-local conversion differs, and how to verify a tool never uploads your file.',
    datePublished: '2026-12-12',
    dateModified: '2026-12-25',
  },
} as const satisfies Record<string, GuideMeta>;

export const GUIDE_HUBS = {
  index: { href: '/guides/', label: 'All Ebook Guides' },
  htmlHowTo: { href: '/how-to-convert-html-to-epub/', label: 'How to Convert HTML to EPUB' },
  troubleshooting: { href: '/html-to-epub-troubleshooting/', label: 'HTML to EPUB Troubleshooting' },
} as const satisfies Record<string, NavLink>;

export const INFO_PAGES = {
  about: { href: '/about/', label: 'About' },
  contact: { href: '/contact/', label: 'Contact' },
  privacy: { href: '/privacy/', label: 'Privacy Policy' },
  terms: { href: '/terms/', label: 'Terms of Use' },
} as const satisfies Record<string, NavLink>;

export const GUIDE_CATEGORIES: readonly GuideCategory[] = ['Covers & Kindle', 'HTML to EPUB', 'Formats & Privacy'];

export const NAV_LINKS: readonly NavLink[] = [
  { href: '/', label: 'EPUB Tools' },
  { href: CORE_TOOLS.htmlToEpub.href, label: 'HTML to EPUB' },
  { href: CORE_TOOLS.coverChanger.href, label: 'Cover Changer' },
  { href: CORE_TOOLS.azw3ToEpub.href, label: 'AZW3 to EPUB' },
  { href: CORE_TOOLS.epubToMobi.href, label: 'EPUB to MOBI' },
  { href: GUIDE_HUBS.index.href, label: 'Guides' },
];

export const FOOTER_COLUMNS: ReadonlyArray<{ heading: string; links: readonly NavLink[] }> = [
  {
    heading: 'Core Tools',
    links: [
      CORE_TOOLS.home,
      CORE_TOOLS.htmlToEpub,
      CORE_TOOLS.coverChanger,
      CORE_TOOLS.azw3ToEpub,
      CORE_TOOLS.epubToMobi,
    ],
  },
  { heading: 'Popular Use Cases', links: Object.values(USE_CASES) },
  {
    heading: 'Guides & Info',
    links: [
      GUIDE_HUBS.index,
      GUIDES.kindleCoverNotShowing,
      GUIDES.sendToKindle,
      GUIDE_HUBS.htmlHowTo,
      GUIDE_HUBS.troubleshooting,
      INFO_PAGES.about,
      INFO_PAGES.contact,
      INFO_PAGES.privacy,
      INFO_PAGES.terms,
    ],
  },
];

/** Last-modified date per route for sitemap.xml; falls back to SITE.lastUpdated. */
export function routeLastModified(route: string): string {
  const guide = Object.values(GUIDES).find((g) => g.href === route);
  return guide?.dateModified ?? SITE.lastUpdated;
}

/** Pages excluded from sitemap.xml (non-indexable). Everything else under src/pages is included. */
export const SITEMAP_EXCLUDE: readonly string[] = ['/404/'];
