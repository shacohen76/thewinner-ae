// ============================================
// HomeGeoPicks.tsx — "Top picks around the world" (HOME 2, 2026-11-29, owner request)
// ============================================
// Replaces the English-only "More top picks" (RelatedPages) ON THE HOMEPAGES. Owner: when the text
// says "in Poland" the link must go to /pl/, and the country must be named in the anchor in THAT
// language ("… w Polsce", "… في السعودية", "… in Deutschland") so Google ties link text, language
// folder and country together. Each country gets PER_GEO popular, indexable picks of its own
// language (lib/home-featured snapshot, product floor applied). English-speaking countries link to
// the English pages. A country whose language this deploy does not route is skipped (no dead links).
// Static: 0 DB calls. /best pages keep RelatedPages unchanged.
// ============================================

import { getTranslations } from 'next-intl/server';
import { routing } from '@/i18n/routing';
import featured from '@/lib/home-featured.generated.json';
import { BELOW_FLOOR, cap } from '@/lib/home-anchors';

const PER_GEO = 2;

type Geo = { key: string; flag: string; loc: string; anchor: (n: string) => string };

const GEOS: Geo[] = [
  { key: 'us', flag: '🇺🇸', loc: 'en', anchor: (n) => `10 Best ${n} in the USA` },
  { key: 'uk', flag: '🇬🇧', loc: 'en', anchor: (n) => `10 Best ${n} in the UK` },
  { key: 'ae', flag: '🇦🇪', loc: 'ar', anchor: (n) => `أفضل 10 ${n} في الإمارات` },
  { key: 'sa', flag: '🇸🇦', loc: 'ar', anchor: (n) => `أفضل 10 ${n} في السعودية` },
  { key: 'de', flag: '🇩🇪', loc: 'de', anchor: (n) => `${cap(n, 'de')}: Top 10 in Deutschland` },
  { key: 'fr', flag: '🇫🇷', loc: 'fr', anchor: (n) => `${cap(n, 'fr')} : le top 10 en France` },
  { key: 'jp', flag: '🇯🇵', loc: 'ja', anchor: (n) => `日本の${n}おすすめ10選` },
  { key: 'br', flag: '🇧🇷', loc: 'pt', anchor: (n) => `Top 10 de ${n} no Brasil` },
  { key: 'es', flag: '🇪🇸', loc: 'es', anchor: (n) => `${cap(n, 'es')}: los 10 mejores en España` },
  { key: 'it', flag: '🇮🇹', loc: 'it', anchor: (n) => `${cap(n, 'it')}: i 10 migliori in Italia` },
  { key: 'nl', flag: '🇳🇱', loc: 'nl', anchor: (n) => `${cap(n, 'nl')}: de top 10 in Nederland` },
  { key: 'be', flag: '🇧🇪', loc: 'fr', anchor: (n) => `${cap(n, 'fr')} : le top 10 en Belgique` },
  { key: 'pl', flag: '🇵🇱', loc: 'pl', anchor: (n) => `${cap(n, 'pl')}: top 10 w Polsce` },
  { key: 'se', flag: '🇸🇪', loc: 'sv', anchor: (n) => `${cap(n, 'sv')}: topp 10 i Sverige` },
  { key: 'ca', flag: '🇨🇦', loc: 'en', anchor: (n) => `10 Best ${n} in Canada` },
  { key: 'au', flag: '🇦🇺', loc: 'en', anchor: (n) => `10 Best ${n} in Australia` },
  { key: 'ie', flag: '🇮🇪', loc: 'en', anchor: (n) => `10 Best ${n} in Ireland` },
  { key: 'sg', flag: '🇸🇬', loc: 'en', anchor: (n) => `10 Best ${n} in Singapore` },
];
const DIR: Record<string, 'rtl' | 'ltr'> = { ar: 'rtl' };

type Item = { slug: string; name: string };

export default async function HomeGeoPicks({ locale }: { locale: string }) {
  const routed = routing.locales as readonly string[];
  const data = featured as Record<string, Item[]>;
  const used: Record<string, number> = {}; // next pick index per language, so countries of one language get different guides
  const rows = GEOS.filter((g) => routed.includes(g.loc) && (data[g.loc] || []).length > 0).map((g) => {
    const pool = data[g.loc].filter((it) => !(BELOW_FLOOR[g.loc] || []).includes(it.slug));
    const start = used[g.loc] ?? 0;
    used[g.loc] = start + PER_GEO;
    const picks = Array.from({ length: PER_GEO }, (_, i) => pool[(start + i) % pool.length]);
    const prefix = g.loc === routing.defaultLocale ? '' : `/${g.loc}`;
    return { g, prefix, picks };
  });
  if (rows.length === 0) return null;
  const t = await getTranslations({ locale, namespace: 'Home' });

  return (
    <nav aria-label={t('geoPicksTitle')} className="relative bg-indigo-950 text-white py-14 overflow-hidden [content-visibility:auto] [contain-intrinsic-size:auto_1200px]">
      {/* soft glows as plain radial gradients (2026-11-30: blur-3xl filters caused a ~1 s scroll hitch, measured) */}
      <div aria-hidden="true" className="absolute inset-0 bg-[radial-gradient(circle_at_100%_0%,rgba(236,72,153,0.22),transparent_40%),radial-gradient(circle_at_0%_100%,rgba(34,211,238,0.2),transparent_40%)]" />
      <div className="relative max-w-6xl mx-auto px-4">
        <h2 className="text-2xl md:text-4xl font-extrabold mb-8">
          <span aria-hidden="true">🌍 </span>{t('geoPicksTitle')}
        </h2>
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {rows.map(({ g, prefix, picks }) => (
            <li key={g.key} lang={g.loc} dir={DIR[g.loc] || 'ltr'} className="rounded-2xl bg-white/5 ring-1 ring-white/10 px-4 py-3 flex gap-3">
              <span className="text-2xl leading-none mt-0.5" aria-hidden="true">{g.flag}</span>
              <span className="flex flex-col gap-1 text-sm">
                {picks.map((p) => (
                  <a key={p.slug} href={`${prefix}/best/${p.slug}`} hrefLang={g.loc} className="text-indigo-100 hover:text-yellow-300 hover:underline">
                    {g.anchor(p.name)}
                  </a>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}
