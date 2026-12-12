import { SITE, absoluteUrl, type GuideMeta } from '@/config/site';

export interface FaqItem {
  q: string;
  a: string;
}

export function webApplicationSchema(params: {
  name: string;
  path: string;
  description: string;
  featureList?: string[];
}): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: params.name,
    url: absoluteUrl(params.path),
    applicationCategory: 'UtilitiesApplication',
    operatingSystem: 'Any',
    browserRequirements: 'Requires JavaScript. Runs locally in modern browsers.',
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    description: params.description,
    ...(params.featureList ? { featureList: params.featureList } : {}),
  };
}

export function faqPageSchema(items: FaqItem[]): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: items.map((item) => ({
      '@type': 'Question',
      name: item.q,
      acceptedAnswer: { '@type': 'Answer', text: item.a },
    })),
  };
}

export function articleSchema(guide: Pick<GuideMeta, 'href' | 'title' | 'description' | 'datePublished' | 'dateModified'>): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: guide.title,
    description: guide.description,
    url: absoluteUrl(guide.href),
    mainEntityOfPage: absoluteUrl(guide.href),
    datePublished: guide.datePublished,
    dateModified: guide.dateModified,
    image: absoluteUrl('/og-image.png'),
    author: { '@type': 'Organization', name: SITE.brandName, url: absoluteUrl('/about/') },
    publisher: { '@type': 'Organization', name: SITE.brandName, url: absoluteUrl('/') },
  };
}

export function howToSchema(params: {
  name: string;
  path: string;
  steps: Array<{ name: string; text: string }>;
}): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'HowTo',
    name: params.name,
    url: absoluteUrl(params.path),
    step: params.steps.map((step, index) => ({
      '@type': 'HowToStep',
      position: index + 1,
      name: step.name,
      text: step.text,
    })),
  };
}
