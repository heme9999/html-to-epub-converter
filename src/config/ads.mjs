// AdSense wiring, gated entirely at build time. Nothing ad-related ships unless
// the build environment explicitly opts in, and never on *.pages.dev / localhost.
//
//   State 1 (today):          no env vars              -> zero ad markup, no ads.txt
//   State 2 (applying):       PUBLIC_ADSENSE_CLIENT=ca-pub-XXXXXXXXXXXXXXXX
//                             -> google-adsense-account meta + ads.txt + ad disclosure in privacy policy
//   State 3 (after approval): + PUBLIC_ADS_ENABLED=true and PUBLIC_AD_SLOT_* ids
//                             -> adsbygoogle.js + manual <AdSlot /> units on allowAds pages only
import { SITE_URL } from './site-url.mjs';

const env = typeof process !== 'undefined' && process.env ? process.env : {};

const rawClient = String(env.PUBLIC_ADSENSE_CLIENT ?? '').trim();
const validClient = /^ca-pub-\d{16}$/.test(rawClient) ? rawClient : '';
const host = new URL(SITE_URL).hostname;

export const IS_CUSTOM_DOMAIN =
  !host.endsWith('.pages.dev') && host !== 'localhost' && host !== '127.0.0.1';

/** Custom domain + valid publisher id: ownership meta, ads.txt and the advertising disclosure. */
export const ADSENSE_VERIFY_ENABLED = Boolean(validClient && IS_CUSTOM_DOMAIN);

/** Only after approval: loads adsbygoogle.js and renders manual ad units. */
export const ADS_SLOTS_ENABLED = Boolean(ADSENSE_VERIFY_ENABLED && env.PUBLIC_ADS_ENABLED === 'true');

export const ADSENSE_CLIENT_ID = ADSENSE_VERIFY_ENABLED ? validClient : '';

const slot = (value) => {
  const id = String(value ?? '').trim();
  return /^\d{6,}$/.test(id) ? id : '';
};

export const AD_SLOTS = {
  guideBottom: slot(env.PUBLIC_AD_SLOT_GUIDE_BOTTOM),
  toolBelowFold: slot(env.PUBLIC_AD_SLOT_TOOL_BELOW),
  homeBelowTools: slot(env.PUBLIC_AD_SLOT_HOME_BELOW),
};

/** ads.txt body, or null when it must not be published. */
export function adsTxtContent() {
  if (!ADSENSE_VERIFY_ENABLED) return null;
  return `google.com, ${ADSENSE_CLIENT_ID.replace(/^ca-/, '')}, DIRECT, f08c47fec0942fa0\n`;
}
