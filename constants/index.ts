import type { Country } from '@/types';
export {
  KNOWN_ANCHORS,
  ANCHORS,
  CORRIDORS,
  ANCHOR_HOME_DOMAINS,
  USDC_ASSET,
  registryStats,
  anchorRole,
  roleCounts,
  ANCHOR_ROLE_DESCRIPTIONS,
} from './anchors';
export type { RegistryStats, AnchorRole } from './anchors';

import { env } from '@/lib/env';
export const HORIZON_URL = env.NEXT_PUBLIC_HORIZON_URL;
export const STELLAR_EXPERT_URL = env.NEXT_PUBLIC_STELLAR_EXPERT_URL;
export const STELLAR_NETWORK = env.NEXT_PUBLIC_STELLAR_NETWORK;

export const SUPPORTED_COUNTRIES: Country[] = [
  { code: 'NG', name: 'Nigeria', currency: 'NGN', currencySymbol: '₦', flag: '🇳🇬' },
  { code: 'KE', name: 'Kenya', currency: 'KES', currencySymbol: 'KSh', flag: '🇰🇪' },
  { code: 'GH', name: 'Ghana', currency: 'GHS', currencySymbol: 'GH₵', flag: '🇬🇭' },
  { code: 'PH', name: 'Philippines', currency: 'PHP', currencySymbol: '₱', flag: '🇵🇭' },
  { code: 'MX', name: 'Mexico', currency: 'MXN', currencySymbol: '$', flag: '🇲🇽' },
  { code: 'BR', name: 'Brazil', currency: 'BRL', currencySymbol: 'R$', flag: '🇧🇷' },
  { code: 'DE', name: 'Germany', currency: 'EUR', currencySymbol: '€', flag: '🇩🇪' },
];
