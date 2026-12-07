export const SITE = {
  brandName: 'ChapterBind',
  siteTitle: 'ChapterBind',
  baseUrl: 'https://html-to-epub-converter.pages.dev',
  contactEmail: 'mayday0064@gmail.com',
  googleSiteVerification: 'wMz2VDeMwD8R6yiCgJIqFD_wM2wSzrSEauzvCtzKHyw',
  lastUpdated: '2026-12-07',
  tagline: 'Browser-based EPUB converter, ebook maker, cover editor, and Kindle format toolkit.',
} as const;

export interface NavLink {
  readonly href: string;
  readonly label: string;
}

export const NAV_LINKS: readonly NavLink[] = [
  { href: '/', label: 'EPUB Tools' },
  { href: '/html-to-epub/', label: 'HTML to EPUB' },
  { href: '/epub-to-mobi/', label: 'EPUB to MOBI' },
  { href: '/epub-cover-converter/', label: 'Cover Converter' },
  { href: '/azw3-converter/', label: 'AZW3 Converter' },
  { href: '/how-to-convert-html-to-epub/', label: 'Guides' },
];

export const FOOTER_LINKS: readonly NavLink[] = [
  { href: '/', label: 'EPUB Studio' },
  { href: '/html-to-epub/', label: 'HTML to EPUB Converter' },
  { href: '/epub-to-mobi/', label: 'EPUB to MOBI Converter' },
  { href: '/epub-cover-converter/', label: 'EPUB Cover Converter' },
  { href: '/azw3-converter/', label: 'AZW3 Converter' },
  { href: '/how-to-convert-html-to-epub/', label: 'How-To Guide' },
  { href: '/html-to-epub-troubleshooting/', label: 'Troubleshooting' },
  { href: '/about/', label: 'About' },
  { href: '/privacy/', label: 'Privacy Policy' },
  { href: '/contact/', label: 'Contact' },
];
