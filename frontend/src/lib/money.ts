/** Round to paise. Used for display-side estimates and the mock adapter only. */
export const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
export const pctOf = (num: number, den: number): number | null => (den ? round2((num / den) * 100) : null);
