export declare const IS_CUSTOM_DOMAIN: boolean;
export declare const ADSENSE_VERIFY_ENABLED: boolean;
export declare const ADS_SLOTS_ENABLED: boolean;
export declare const ADSENSE_CLIENT_ID: string;
export declare const AD_SLOTS: {
  readonly guideBottom: string;
  readonly toolBelowFold: string;
  readonly homeBelowTools: string;
};
export type AdSlotName = keyof typeof AD_SLOTS;
export declare function adsTxtContent(): string | null;
