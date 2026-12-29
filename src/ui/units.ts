/** Distances in the unit people expect: miles in the US (and the two other mile countries), km elsewhere. */
export const MILES = typeof navigator !== 'undefined' && /^en-(US|LR|MM)\b/i.test(navigator.language);
export const KM_PER_MI = 1.609344;
export const UNIT = MILES ? 'mi' : 'km';
export const distance = (km: number) => MILES ? `${(km / KM_PER_MI).toFixed(km < 16 ? 1 : 0)} mi` : `${km.toFixed(km < 10 ? 1 : 0)} km`;
