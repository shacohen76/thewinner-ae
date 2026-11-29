// ============================================
// HomeLanguageLinks.tsx — "Explore in other languages" block at the bottom of the home
// ============================================
// HOME 2, 2026-11-29 (owner): every OTHER routed language gets 12 links to its own /best folder,
// popular ones (lib/home-featured snapshot, already ranked + mainstream per locale) and mixed
// across categories (round-robin by category, rank order kept inside each category).
// Replaces the 3-per-language LocaleLinks ON THE HOME ONLY (/best pages keep LocaleLinks).
// Static: 0 DB calls. Server component → all links are in the SSR HTML. Native anchors.
// Only locales this deploy routes are linked (EU locales follow NEXT_PUBLIC_EU_NATIVE_LOCALES),
// so a switched-off language is never linked.
// ============================================

import { getTranslations } from 'next-intl/server';
import { routing } from '@/i18n/routing';
import featured from '@/lib/home-featured.generated.json';

const PER_LANG = 12;

// Category per slug, read from keywords.category_id → categories.slug on 2026-11-29 (read-only).
// 4 slugs sit in "other" in the DB today (AGT 1 is fixing categories); for the MIX only they are
// grouped where they belong (labelled patch, no DB change): airpods, asus-vivobook,
// david-beckham-parfum, dog-food. Unknown slug → its own group, so it still shows.
const CAT: Record<string, string> = {
  'baby-chairs': 'baby-kids', 'instant-cameras': 'cameras', 'tower-fan': 'climate',
  'coffee-machines': 'coffee', 'lavazza-coffee': 'coffee', 'power-bank': 'computer-acc',
  '2-in-1-shampoo-conditioner': 'hair', 'hair-straightener': 'hair', earbuds: 'audio-ear',
  airpods: 'audio-ear', 'air-fryers': 'kitchen', blenders: 'kitchen', kettles: 'kitchen',
  'gaming-laptops': 'laptops', laptops: 'laptops', 'asus-vivobook': 'laptops',
  'steam-irons': 'laundry', 'tefal-iron': 'laundry', 'washing-machines': 'laundry',
  'david-beckham-parfum': 'perfume', 'rasasi-hawas-perfume-for-men': 'perfume', 'dog-food': 'pets',
  'electric-toothbrush': 'personal-care', 'water-flosser': 'personal-care',
  'mobile-phones': 'phones', 'nokia-phone': 'phones', 'nothing-phone': 'phones', 'oppo-phone': 'phones',
  'xiaomi-phones': 'phones', 'xiaomi-tablet': 'phones', 'xiaomi-smartwatch': 'wearables',
  'xiaomi-watches': 'wearables', 'amazfit-watches': 'wearables', 'smart-watches': 'wearables',
  'face-moisturizers': 'skincare', 'portable-speakers': 'speakers', televisions: 'tv',
  'vacuum-cleaners': 'vacuum', 'xiaomi-vacuum-cleaner': 'vacuum',
};

// Product floor (Manager 6.10, 2026-11-29): a homepage pick needs >= 5 products in the locale's
// main market (en/ar→ae, ja→jp, pt→br, de, es, fr, it, nl, pl, sv→se). Measured read-only
// 2026-11-29 over ALL snapshot candidates (keyword_products.marketplace); these were below 5 and
// are skipped, so the round-robin takes the next ranked pick (different category). Re-measure
// when the snapshot is regenerated.
const BELOW_FLOOR: Record<string, string[]> = {
  pl: ['2-in-1-shampoo-conditioner', 'rasasi-hawas-perfume-for-men', 'xiaomi-watches'], // 3 each
  it: ['nothing-phone'], // 4
};

// Native language name, direction and a short native anchor (no fake geo, no grammar traps:
// "<Noun>: top 10" style for the EU languages, like their page headlines).
const META: Record<string, { label: string; dir: 'ltr' | 'rtl'; anchor: (n: string) => string }> = {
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
const ORDER = ['en', 'ar', 'ja', 'pt', 'de', 'es', 'fr', 'it', 'nl', 'pl', 'sv'];

function cap(s: string, lang: string): string {
  const t = s.trim();
  return t ? t.charAt(0).toLocaleUpperCase(lang) + t.slice(1) : t;
}

type Item = { slug: string; name: string };

/** Rank order kept, but categories take turns: 1st of each category, then 2nd of each, … */
export function mixByCategory(items: Item[], n: number): Item[] {
  const groups = new Map<string, Item[]>();
  for (const it of items) {
    const c = CAT[it.slug] || `solo:${it.slug}`;
    if (!groups.has(c)) groups.set(c, []);
    groups.get(c)!.push(it);
  }
  const out: Item[] = [];
  const lists = Array.from(groups.values());
  for (let round = 0; out.length < n; round++) {
    let added = false;
    for (const g of lists) {
      if (g[round] && out.length < n) { out.push(g[round]); added = true; }
    }
    if (!added) break;
  }
  return out;
}

export default async function HomeLanguageLinks({ locale }: { locale: string }) {
  const routed = routing.locales as readonly string[];
  const data = featured as Record<string, Item[]>;
  const targets = ORDER.filter((l) => l !== locale && routed.includes(l) && (data[l] || []).length > 0 && META[l]);
  if (targets.length === 0) return null;
  const t = await getTranslations({ locale, namespace: 'Home' });

  return (
    <nav aria-label={t('otherLanguagesTitle')} className="py-14 bg-gray-50 border-t border-gray-100">
      <div className="max-w-6xl mx-auto px-4">
        <h2 className="text-2xl md:text-3xl font-bold text-gray-800 text-center mb-8">
          <span aria-hidden="true">🌍 </span>{t('otherLanguagesTitle')}
        </h2>
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {targets.map((loc) => {
            const m = META[loc];
            const prefix = loc === routing.defaultLocale ? '' : `/${loc}`;
            return (
              <div key={loc} lang={loc} dir={m.dir} className="bg-white rounded-2xl border border-gray-100 p-5 shadow-sm">
                <div className="text-sm font-bold text-gray-800 mb-3">{m.label}</div>
                <ul className="space-y-1.5 text-sm">
                  {mixByCategory(data[loc].filter((it) => !(BELOW_FLOOR[loc] || []).includes(it.slug)), PER_LANG).map((it) => (
                    <li key={it.slug}>
                      <a href={`${prefix}/best/${it.slug}`} hrefLang={loc} className="text-blue-600 hover:text-blue-800 hover:underline">
                        {m.anchor(it.name)}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </div>
    </nav>
  );
}
