// ============================================
// Homepage — thewinner.ae
// ============================================
// Created: 2026-03-20
// Adapted from KSP: English LTR, Amazon UAE market
// ============================================

import { Link } from '@/i18n/navigation';
import { setRequestLocale, getTranslations } from 'next-intl/server';
import type { Metadata } from 'next';
import { routing } from '@/i18n/routing';
import { EU_NATIVE_LOCALES } from '@/lib/native-locales';
import { PT_POPULAR_SEARCHES, PT_POPULAR_COMPARISONS } from '@/lib/pt-featured';
import { useTranslations } from 'next-intl';
import SearchBox from '@/components/SearchBox';
// 2026-09-29 (owner): homepage gets the same internal-link navs as the /best pages.
import { CONFIG, getCurrentYear } from '@/lib/utils';
// 2026-11-28 (homepage magazine): extra crawlable link sections (top guides / blog / videos).
import HomeTopBest from '@/components/HomeTopBest';
import HomeFromBlog from '@/components/HomeFromBlog';
import { getTopBest, HOME_TOP_POSTS } from '@/lib/home-featured';
// 2026-11-29 (HOME 2): events strip (Supabase rows, read once a day) + quote of the day (static).
import HomeEventsStrip from '@/components/HomeEventsStrip';
import HomeQuoteOfDay from '@/components/HomeQuoteOfDay';
import HomeLanguageLinks from '@/components/HomeLanguageLinks';
import HomeVideoSlot from '@/components/HomeVideoSlot';
import HomeCategoryGuides from '@/components/HomeCategoryGuides';
import HomeGeoPicks from '@/components/HomeGeoPicks';

// 2026-11-29 (HOME 2): the home is now ISR, regenerated at most once a day per locale (was
// built only at deploy). That one regeneration is the ONLY time the strip rows are read:
// <= 11 locales x 2 sites = 22 small reads + 22 ISR writes a day, 0 DB calls per visitor.
export const revalidate = 86400;

// Categories data — 8 main groups
const categories = [
  { name: 'Home Appliances', slug: 'appliances-main', icon: '🏠', color: 'from-green-500 to-green-600' },
  { name: 'Kitchen & Coffee', slug: 'kitchen-main', icon: '☕', color: 'from-amber-700 to-amber-800' },
  { name: 'Computers & Phones', slug: 'computers-main', icon: '💻', color: 'from-blue-500 to-blue-600' },
  { name: 'TV & Audio', slug: 'entertainment-main', icon: '📺', color: 'from-purple-500 to-purple-600' },
  { name: 'Beauty, Care & Family', slug: 'care-main', icon: '✨', color: 'from-pink-500 to-pink-600' },
  { name: 'Hobbies & Leisure', slug: 'hobbies-main', icon: '🎮', color: 'from-red-500 to-red-600' },
  { name: 'Home & Garden', slug: 'home-main', icon: '🏡', color: 'from-teal-500 to-teal-600' },
  { name: 'Fashion & Accessories', slug: 'fashion-main', icon: '👜', color: 'from-fuchsia-500 to-fuchsia-600' }, // 2026-10-11
  { name: 'More', slug: 'other-main', icon: '📦', color: 'from-gray-500 to-gray-600' },
];

// Popular comparisons
const popularComparisons = [
  { title: '10 Best Portable Speakers', slug: 'portable-speakers', icon: '🔊', gradient: 'from-purple-500 to-indigo-600', description: 'Comprehensive comparison of Bluetooth portable speakers for every budget' },
  { title: '10 Best Coffee Machines', slug: 'coffee-machines', icon: '☕', gradient: 'from-amber-500 to-orange-600', description: 'From capsule to professional espresso machines for your home' },
  { title: '10 Best Washing Machines', slug: 'washing-machines', icon: '🧺', gradient: 'from-blue-500 to-cyan-600', description: 'Recommended washing machines for every budget and need' },
  { title: '10 Best Televisions', slug: 'televisions', icon: '📺', gradient: 'from-rose-500 to-red-600', description: '4K, OLED, QLED — all the leading technologies compared' },
  { title: '10 Best Earbuds', slug: 'earbuds', icon: '🎧', gradient: 'from-green-500 to-teal-600', description: 'Wireless earbuds for music, calls, and active lifestyles' },
  { title: '10 Best Hair Straighteners', slug: 'hair-straightener', icon: '💇', gradient: 'from-gray-600 to-gray-800', description: 'Professional-grade hair straighteners for salon results at home' },
];

// Popular search keywords
const popularSearches = [
  { text: 'Portable Speakers', slug: 'portable-speakers' },
  { text: 'Perfumes', slug: 'my-perfume-perfume-100ml' },
  { text: 'Roborock Cleaners', slug: 'roborock-vacuum-cleaners' },
  { text: 'Earbuds', slug: 'earbuds' },
];

// 2026-09-26 (BR 1): /pt home gets its own Portuguese <title>/description (the layout's
// static metadata is English). Other locales return {} → layout default, unchanged.
// 2026-11-29 (HOME 2, owner "show them in google … elegantly"): every home gets reciprocal
// hreflang alternates for all routed homes + x-default. Localized homes additionally get a
// SELF canonical (the layout default canonical is '/', which pointed every /<locale> home at
// the EN home), explicit index/follow (middleware no longer noindexes exactly /<locale>), and a
// native <title>/description built from the already-native hero strings (Home.heroTitle /
// Home.heroSub) — no new copy. /pt keeps its own Meta.homeTitle/homeDesc.
const HOME_HREFLANG: Record<string, string> = {
  en: 'en-AE', ar: 'ar', ja: 'ja', pt: 'pt-BR', // en-AE = same English code as /best (lib/seo-alternates.ts)
  ...Object.fromEntries(EU_NATIVE_LOCALES.map((l) => [l.code, l.htmlLang])),
};

function homeAlternates(): Record<string, string> {
  const langs: Record<string, string> = {};
  for (const loc of routing.locales as readonly string[]) {
    const tag = HOME_HREFLANG[loc];
    if (tag) langs[tag] = loc === routing.defaultLocale ? '/' : `/${loc}`;
  }
  langs['x-default'] = '/';
  return langs;
}

export async function generateMetadata({ params }: { params: { locale: string } }): Promise<Metadata> {
  const locale = params.locale;
  const languages = homeAlternates();
  if (locale === routing.defaultLocale) {
    return { alternates: { canonical: '/', languages } };
  }
  const self = `/${locale}`;
  let title: string;
  let description: string;
  if (locale === 'pt') {
    const tm = await getTranslations({ locale: 'pt', namespace: 'Meta' });
    title = tm('homeTitle');
    description = tm('homeDesc');
  } else {
    const th = await getTranslations({ locale, namespace: 'Home' });
    const headline = th.raw('heroTitle').toString().replace(/<\/?hl>/g, '').trim();
    title = `The Winners — ${headline}`;
    description = th('heroSub');
  }
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: self, languages },
    robots: { index: true, follow: true },
    openGraph: { title, description, url: self },
  };
}

export default function HomePage({ params }: { params: { locale: string } }) {
  setRequestLocale(params.locale);
  // BR 1: /pt links only to BR pages (lib/pt-featured) and hides the search box
  // (search covers English keywords only today). en/ar/ja unchanged.
  const isPt = params.locale === 'pt';
  const searches = isPt ? PT_POPULAR_SEARCHES.map((slug) => ({ slug })) : popularSearches;
  const comparisons = isPt ? PT_POPULAR_COMPARISONS : popularComparisons;
  const tc = useTranslations('Categories');
  // INTL1 page-copy: localize the home page body (hero, sections, cards, features).
  const t = useTranslations('Home');
  // 2026-11-28 (homepage magazine): top /best guides for this locale. en/ar/ja have a
  // curated, score-ranked static snapshot (lib/home-featured); other locales get [] and
  // keep their existing sections unchanged. hasMagazine gates the new headings so no
  // message key is requested for a locale that doesn't have one.
  const topBest = getTopBest(params.locale);
  const hasMagazine = topBest.length > 0;

  return (
    <>
      {/* HOME 2: big-events strip (hidden when the locale has no live line). */}
      <HomeEventsStrip locale={params.locale} />

      {/* Hero Section with Smart Search */}
      <section className="bg-gradient-to-r from-blue-600 via-blue-700 to-indigo-800 text-white py-16 md:py-24">
        <div className="max-w-4xl mx-auto px-4 text-center">
          <h1 className="text-3xl md:text-5xl lg:text-6xl font-bold mb-6 leading-tight">
            {t.rich('heroTitle', { hl: (chunks) => <span className="text-yellow-300">{chunks}</span> })}
          </h1>
          <p className="text-blue-100 text-lg md:text-xl mb-10 max-w-2xl mx-auto">
            {t('heroSub')}
          </p>

          {/* Smart Search Box */}
          {!isPt && <SearchBox className="max-w-2xl mx-auto" />}

          {/* Popular Searches */}
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <span className="text-blue-200 text-sm">{t('popularSearchesLabel')}</span>
            {searches.map((search) => (
              <Link
                key={search.slug}
                href={`/best/${search.slug}`}
                className="bg-white/10 hover:bg-white/20 px-4 py-1.5 rounded-full text-sm transition-colors"
              >
                {t(`searches.${search.slug}`)}
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* HOME 2 2026-11-29 (owner): video spot under the hero search — placeholder until VID 1's
          clip exists. VID 1 makes the video only; HOME 2 puts the player in this same spot. */}
      <HomeVideoSlot locale={params.locale} />

      {/* HOME 2: quote of the day (static package, rotates daily). */}
      <HomeQuoteOfDay locale={params.locale} />

      {/* Categories Grid */}
      <section className="py-16 bg-white">
        <div className="max-w-6xl mx-auto px-4">
          <div className="text-center mb-12">
            <h2 className="text-3xl md:text-4xl font-bold text-gray-800 mb-4">{t('browseByCategory')}</h2>
            <p className="text-gray-500 text-lg">{t('browseByCategorySub')}</p>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 md:gap-6">
            {categories.map((cat) => (
              <Link
                key={cat.slug}
                href={`/category/${cat.slug}`}
                className="bg-white border-2 border-gray-100 rounded-2xl p-6 text-center group transition-all duration-300 hover:-translate-y-1 hover:shadow-lg hover:border-blue-200"
              >
                <div className={`w-16 h-16 mx-auto mb-4 bg-gradient-to-br ${cat.color} rounded-2xl flex items-center justify-center`}>
                  <span className="text-3xl">{cat.icon}</span>
                </div>
                <h3 className="font-bold text-gray-800 group-hover:text-blue-600 transition-colors">
                  {tc(cat.slug)}
                </h3>
              </Link>
            ))}
          </div>
        </div>
      </section>

      {/* Popular Comparisons */}
      <section className="py-16 bg-gray-50">
        <div className="max-w-6xl mx-auto px-4">
          <div className="text-center mb-12">
            <h2 className="text-3xl md:text-4xl font-bold text-gray-800 mb-4">{t('popularComparisons')}</h2>
            <p className="text-gray-500 text-lg">{t('popularComparisonsSub')}</p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {comparisons.map((comparison) => (
              <Link
                key={comparison.slug}
                href={`/best/${comparison.slug}`}
                className="bg-white rounded-2xl shadow-md hover:shadow-xl transition-shadow overflow-hidden group"
              >
                <div className={`h-40 bg-gradient-to-br ${comparison.gradient} flex items-center justify-center`}>
                  <span className="text-6xl">{comparison.icon}</span>
                </div>
                <div className="p-6">
                  <h3 className="font-bold text-xl text-gray-800 mb-2 group-hover:text-blue-600 transition-colors">
                    {t(`comparisons.${comparison.slug}.title`)}
                  </h3>
                  <p className="text-gray-500 text-sm mb-4">{t(`comparisons.${comparison.slug}.desc`)}</p>
                  <div className="flex items-center text-blue-600 font-medium text-sm">
                    {t('viewComparison')}
                    <svg className="w-4 h-4 ms-1 rtl:rotate-180" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                    </svg>
                  </div>
                </div>
              </Link>
            ))}
          </div>

          {/* View All Button */}
          <div className="text-center mt-10">
            <Link
              href="/category/appliances-main"
              className="inline-flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-8 py-4 rounded-xl font-bold transition-colors shadow-lg"
            >
              {t('viewAllComparisons')}
              <svg className="w-5 h-5 rtl:rotate-180" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
              </svg>
            </Link>
          </div>
        </div>
      </section>

      {/* Popular Buying Guides — data-driven /best link grid (crawlable SSR links). */}
      {hasMagazine && (
        <HomeTopBest title={t('topBestTitle')} sub={t('topBestSub')} items={topBest} />
      )}

      {/* HOME 2 2026-11-29 (owner): buying guides by shopping theme (baby, sports, garden …), 7 each. */}
      <HomeCategoryGuides locale={params.locale} />

      {/* From Our Blog — English home only (the blog is served in English today). */}
      {params.locale === 'en' && (
        <HomeFromBlog
          title={t('fromBlogTitle')}
          sub={t('fromBlogSub')}
          cta={t('readArticle')}
          posts={HOME_TOP_POSTS}
        />
      )}

      {/* Videos ("Watch & Learn") section is owned by the VID 1 lane and added once
          lib/videos + the on-site video pages exist (no videos recorded yet). */}

      {/* Why Choose Us — HOME 2 2026-11-29: bold yellow band with a slanted top (colour break). */}
      <section className="relative py-20 bg-yellow-300 [clip-path:polygon(0_6%,100%_0,100%_100%,0_100%)]">
        <div className="max-w-6xl mx-auto px-4">
          <div className="text-center mb-12">
            <h2 className="text-3xl md:text-5xl font-extrabold text-gray-900 mb-4">{t('whyChooseUs')}</h2>
            <p className="text-gray-800 text-lg">{t('whyChooseUsSub')}</p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            <div className="text-center p-6 bg-white rounded-3xl shadow-lg odd:-rotate-1 even:rotate-1 hover:rotate-0 transition-transform">
              <div className="w-16 h-16 bg-blue-100 rounded-2xl flex items-center justify-center mx-auto mb-5">
                <span className="text-3xl">🔍</span>
              </div>
              <h3 className="font-bold text-xl text-gray-800 mb-3">{t('features.research.title')}</h3>
              <p className="text-gray-500">
                {t('features.research.desc')}
              </p>
            </div>

            <div className="text-center p-6 bg-white rounded-3xl shadow-lg odd:-rotate-1 even:rotate-1 hover:rotate-0 transition-transform">
              <div className="w-16 h-16 bg-green-100 rounded-2xl flex items-center justify-center mx-auto mb-5">
                <span className="text-3xl">⚖️</span>
              </div>
              <h3 className="font-bold text-xl text-gray-800 mb-3">{t('features.objective.title')}</h3>
              <p className="text-gray-500">
                {t('features.objective.desc')}
              </p>
            </div>

            <div className="text-center p-6 bg-white rounded-3xl shadow-lg odd:-rotate-1 even:rotate-1 hover:rotate-0 transition-transform">
              <div className="w-16 h-16 bg-purple-100 rounded-2xl flex items-center justify-center mx-auto mb-5">
                <span className="text-3xl">💰</span>
              </div>
              <h3 className="font-bold text-xl text-gray-800 mb-3">{t('features.savings.title')}</h3>
              <p className="text-gray-500">
                {t('features.savings.desc')}
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 2026-09-29: "More top picks" (own language) + 3 links per other language —
          same navs as the /best pages, seeded 'home' (deterministic, ISR-safe). */}
      {/* HOME 2 2026-11-29 (owner): homepages show HomeGeoPicks (country named in each language, link
          to that language folder) instead of the English-only RelatedPages; /best pages keep it. */}
      <HomeGeoPicks locale={params.locale} />
      {/* HOME 2 2026-11-29 (owner): 12 popular, category-mixed links for EVERY other routed
          language (was 3 per language via LocaleLinks; /best pages keep LocaleLinks). */}
      <HomeLanguageLinks locale={params.locale} />
    </>
  );
}
