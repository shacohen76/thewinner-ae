// ============================================
// home-anchors.ts — shared native anchor text + language labels for homepage link blocks
// (HOME 2, 2026-11-29). Used by HomeLanguageLinks, HomeCategoryGuides and HomeGeoPicks.
// Short "<noun>: top 10" style for the EU languages avoids plural/gender traps, like their
// page headlines. Geo phrases are each language's own name of the country.
// ============================================

export function cap(s: string, lang: string): string {
  const t = s.trim();
  return t ? t.charAt(0).toLocaleUpperCase(lang) + t.slice(1) : t;
}

export const LANG_META: Record<string, { label: string; dir: 'ltr' | 'rtl'; anchor: (n: string) => string }> = {
  en: { label: 'English', dir: 'ltr', anchor: (n) => `10 Best ${n}` },
  ar: { label: 'العربية', dir: 'rtl', anchor: (n) => `أفضل 10 ${n}` },
  ja: { label: '日本語', dir: 'ltr', anchor: (n) => `${n}おすすめ10選` },
  pt: { label: 'Português (Brasil)', dir: 'ltr', anchor: (n) => `Top 10 de ${n}` },
  de: { label: 'Deutsch', dir: 'ltr', anchor: (n) => `${cap(n, 'de')}: Top 10 im Vergleich` },
  es: { label: 'Español', dir: 'ltr', anchor: (n) => `${cap(n, 'es')}: los 10 mejores` },
  fr: { label: 'Français', dir: 'ltr', anchor: (n) => `${cap(n, 'fr')} : le top 10` },
  it: { label: 'Italiano', dir: 'ltr', anchor: (n) => `${cap(n, 'it')}: i 10 migliori` },
  nl: { label: 'Nederlands', dir: 'ltr', anchor: (n) => `${cap(n, 'nl')}: de top 10` },
  pl: { label: 'Polski', dir: 'ltr', anchor: (n) => `${cap(n, 'pl')}: top 10` },
  sv: { label: 'Svenska', dir: 'ltr', anchor: (n) => `${cap(n, 'sv')}: topp 10` },
};

export const LANG_ORDER = ['en', 'ar', 'ja', 'pt', 'de', 'es', 'fr', 'it', 'nl', 'pl', 'sv'];

// Product floor (Manager 6.10, 2026-11-29): a homepage pick needs >= 5 products in the locale's main
// market. Measured read-only 2026-11-29 over all lib/home-featured candidates; these were below 5.
// Re-measure when the snapshot is regenerated. (home-categories applies the floor in its generator.)
export const BELOW_FLOOR: Record<string, string[]> = {
  pl: ['2-in-1-shampoo-conditioner', 'rasasi-hawas-perfume-for-men', 'xiaomi-watches'], // 3 each
  it: ['nothing-phone'], // 4
};
