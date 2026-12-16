import { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import Breadcrumbs from '@/components/Breadcrumbs';
import ProductList from '@/components/ProductList';
import ProductGallery from '@/components/ProductGallery';
import BackToTopLink from '@/components/BackToTopLink';
import { unstable_cache } from 'next/cache';
import {
  getKeywordBySlug,
  getProductsForKeyword,
  getKeywordTranslation,
  hasBuyingGuide,
  getKeywordMarketplaceCount,
  getTopKeywordSlugs,
} from '@/lib/supabase';
import {
  generatePageTitle,
  generatePageDescription,
  generateEnglishHeadline,
  generateSubHeadline,
  getCurrentYear,
  toTitleCase,
  CONFIG
} from '@/lib/utils';
import {
  generateArabicHeadline,
  generateArabicSubHeadline,
  generateArabicPageTitle,
  generateArabicPageDescription,
} from '@/lib/title-ar';
import {
  generateJapaneseHeadline,
  generateJapaneseSubHeadline,
  generateJapanesePageTitle,
  generateJapanesePageDescription,
} from '@/lib/title-ja';
import {
  generatePortugueseHeadline,
  generatePortugueseSubHeadline,
  generatePortuguesePageTitle,
  generatePortuguesePageDescription,
} from '@/lib/title-pt';
import { getBrPilotPage } from '@/lib/br-pilot-preview';
import { getProgramConfig, CATALOG_FALLBACK, type GeoProgram } from '@/lib/geo-config';
import { getEuNativeLocale, EU_NATIVE_LOCALES } from '@/lib/native-locales';   // 2026-11-08: EU NATIVE 1 (/pl, /es …)
import { buildAlternates } from '@/lib/seo-alternates';
import { catalogTag, catalogCopyTag } from '@/lib/cache-tags';
import { getIndexAllowlist, isAllowlisted, type Allowlist, type Locale as AllowlistLocale } from '@/lib/index-allowlist';
import RelatedPages from '@/components/RelatedPages';
import RelatedPagesPt from '@/components/RelatedPagesPt';   // 2026-09-29: /pt internal links
import LocaleLinks from '@/components/LocaleLinks';         // 2026-09-29: cross-language links
import BestAuthorByline from '@/components/BestAuthorByline';
import { getTranslations } from 'next-intl/server';
import { getShopeeForPage } from '@/lib/shopee';
import { bfTwinBaseSlug, bfTwinsNoindex, BF_LOCALES, type BfLocale } from '@/lib/bf-twin';   // 2026-11-10 (BF 1): Black Friday twins
import { BF_COPY, BF_HREFLANG } from '@/lib/title-bf';
import { BR_PT_ENABLED } from '@/lib/feature-flags';

// ============================================
// Keyword Page — /best/[slug] (internal route /[locale]/best/[market]/[slug])
// ============================================
// Created: 2026-03-19
// Main product comparison page. Shows top 10 products
// for a keyword with WWL points, buying guide, FAQ schema.
// Adapted from KSP: English LTR, ASIN-based, Amazon links.
//
// 2026-08-26 (feat/per-geo-static-best): the [market] segment was injected between
// best/ and [slug]. The PUBLIC URL stays /best/<slug>; middleware rewrites it to
// /<locale>/best/<market>/<slug> so Next caches one STATIC ISR variant per
// (locale × market × slug). The visitor's catalog now renders server-side in the
// first byte — the client-side GeoCatalog swap (and its flicker) is retired.
// ============================================

// Cache for 7 days (was 24h). With generateStaticParams (top slugs pre-built at
// build time) + dynamicParams (long tail on-demand), crawler/bot hits become CDN
// cache hits instead of cold DB renders — the load pattern that exhausted Disk IO.
// 2026-09-22 (Vercel cost fix): back to 7 days (was 24h since 2026-09-05). With up
// to 19 per-market/locale copies per slug, a 24h timer re-rendered every copy a bot
// or visitor touched EVERY DAY — the top ISR-write cost driver — and bought no
// product freshness (the products read below is unstable_cache'd for 7d anyway).
// Real changes must SIGNAL a refresh (POST /api/revalidate); the timer is only a
// backstop for a missed signal.
export const revalidate = 604800; // 7d (was 86400/24h 2026-09-05 → 7d 2026-09-22)

// Slugs not pre-rendered below still render on first request, then cache.
export const dynamicParams = true;

// Pre-render the hottest English keyword pages at build. BOUNDED + English-only
// (see getTopKeywordSlugs) so build cost stays tiny and constant regardless of
// catalog size; Arabic (/ar) stays on-demand (noindex). Degrades to on-demand on
// any data hiccup — never fails the build.
// 2026-08-26 (feat/per-geo-static-best): with the [market] segment we prebuild ONLY
// the AE variant (market:'ae') of the top English slugs — the indexable catalog
// (bots pin to 'ae'). Every OTHER (market, locale) builds on-demand via
// dynamicParams, so build cost stays 250 pages, not 250×8.
export async function generateStaticParams({ params }: { params: { locale: string } }) {
  if (params.locale !== 'en') return [];
  const slugs = await getTopKeywordSlugs(250);
  return slugs.map((slug) => ({ market: 'ae', slug }));
}

interface PageProps {
  params: { slug: string; locale: string; market: string };
}

// ─── BR 1 (2026-09-26): 'pt' = Brazilian Portuguese, a SINGLE-LANGUAGE market ───
// /pt exists only when NEXT_PUBLIC_BR_PT_ENABLED=1 (lib/feature-flags) and is pinned
// to the 'br' catalog (amazon.com.br). Owner rules (study BR_PT_FOUNDATION_STUDY_v0_2 §0):
//   • never 404 and never show English on /pt:
//       - no pt noun yet        → temporary redirect to the same slug's English page
//       - noun, no BR products  → Portuguese page + amazon.com.br search button (pt noun)
//       - missing BYG / WWL     → Portuguese page, those sections simply hidden
//   • no AE never-empty fallback on /pt (it would show UAE products / English titles)
//   • pt pages are NOINDEX during the pilot (no pt allowlist yet).
// The two read helpers below prefer the LOCAL pilot preview (dev only, env
// BR_PT_PILOT_FILE — lib/br-pilot-preview.ts) and otherwise read Supabase as usual.
async function readTranslation(keywordId: number, locale: string) {
  if (locale === 'pt') {
    const pilot = await getBrPilotPage(keywordId);
    if (pilot) return { keyword_text: pilot.noun, qa_guide: pilot.qa_guide as unknown };
  }
  return getKeywordTranslation(keywordId, locale);
}

// 2026-11-09 (EU NATIVE 1): the enabled EU native locales whose version of this keyword is
// COMPLETE = native noun + native BYG + ≥1 product in the locale's first market (the index gate).
// 2026-11-11 (LOCALE SITE 1 · PR B): AND on its locale's index allowlist (lib/index-allowlist.ts —
// es: open until seeded; pl/fr/it/de/sv/nl: nothing listed = noindex; read error = fail-open).
// The same result drives the page's robots AND the hreflang cluster on every twin.
async function euIndexedCodes(keywordId: number, allow: Allowlist, slugLc: string): Promise<string[]> {
  if (!EU_NATIVE_LOCALES.length) return [];
  const ok = await Promise.all(EU_NATIVE_LOCALES.map(async (l) => {
    if (!isAllowlisted(allow, l.code as AllowlistLocale, slugLc)) return false;   // no DB reads when not listed
    const tr = await getKeywordTranslation(keywordId, l.code);
    return !!tr?.keyword_text?.trim() && hasBuyingGuide(tr?.qa_guide)
      && (await getKeywordMarketplaceCount(keywordId, l.markets[0])) >= 1;
  }));
  return EU_NATIVE_LOCALES.filter((_, i) => ok[i]).map((l) => l.code);
}

// 2026-10-19 (never-empty): last-resort catalogs, in order, for a page whose own market AND
// AE are both empty. English-native stores first (their titles are the English base); 'jp'
// LAST (owner OK 2026-10-19) so JP-only keywords on English URLs (JP ad campaigns) are never
// empty for crawlers — only reached when no English-native store has products. br and the
// EU stores stay out.
const NEVER_EMPTY_FALLBACK_MARKETS = ['us', 'uk', 'ca', 'au', 'ie', 'sg', 'jp'] as const;

async function readProducts(keywordId: number, locale: string, market: string) {
  if (locale === 'pt') {
    const pilot = await getBrPilotPage(keywordId);
    if (pilot) return pilot.products;
  }
  // 2026-11-09 (EU NATIVE 1, owner): /es, /pl … list only products with a native title.
  return getProductsForKeyword(keywordId, locale, market, { nativeOnly: !!getEuNativeLocale(locale) });
}

// 2026-11-10 (BF 1): resolve the page's keyword. A real row for the requested slug always wins;
// only when there is none, an English /best/<base>-black-friday-deals request (flag on) resolves
// to its BASE keyword → bfBase = the base slug (else null). No DB row exists for a twin.
async function getKeywordOrBfTwin(slug: string, locale: string) {
  const keyword = await getKeywordBySlug(slug);
  if (keyword) return { keyword, bfBase: null };
  const base = bfTwinBaseSlug(slug, locale);
  const baseKeyword = base ? await getKeywordBySlug(base) : null;
  return { keyword: baseKeyword, bfBase: baseKeyword ? base : null };
}

// 2026-11-11 (BF 1, non-English twins): a twin exists in a locale only where that locale's BASE
// page is complete — the same gate its own index flag uses: native noun + native BYG, and for
// ja / pt / EU locales ≥1 product in the locale's own store (en: always). Returns the noun the
// BF copy is built from, or null (→ no twin, 404 like any unknown slug).
async function bfTwinNoun(keyword: { id: number; keyword_text: string }, locale: string): Promise<string | null> {
  if (locale === 'en') return keyword.keyword_text;
  const eu = getEuNativeLocale(locale);
  const store = locale === 'ja' ? 'jp' : locale === 'pt' ? 'br' : eu ? eu.markets[0] : null;
  if (locale === 'pt' && !BR_PT_ENABLED) return null;
  if (locale !== 'ar' && !store) return null;
  const tr = await getKeywordTranslation(keyword.id, locale);
  const noun = tr?.keyword_text?.trim();
  if (!noun || !hasBuyingGuide(tr?.qa_guide)) return null;
  if (store && (await getKeywordMarketplaceCount(keyword.id, store)) < 1) return null;
  return noun;
}

// BF locales whose /<locale> URLs exist on this deployment (pt + EU locales sit behind their flags).
function enabledBfLocales(): BfLocale[] {
  return BF_LOCALES.filter((l) => l === 'en' || l === 'ar' || l === 'ja'
    || (l === 'pt' && BR_PT_ENABLED) || !!getEuNativeLocale(l));
}

// Generate metadata for SEO
export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { keyword, bfBase } = await getKeywordOrBfTwin(decodeURIComponent(params.slug), params.locale);

  if (!keyword) {
    return { title: 'Not Found' };
  }

  // BF 1 (owner 2026-11-10): a Black Friday twin is INDEXABLE on its own URL — index,follow,
  // SELF-canonical, allowlist not consulted; it is kept out of the allowlisted sitemaps simply
  // because it has no DB row. BF_TWINS_NOINDEX_AFTER flips it to noindex.
  // 2026-11-11 (non-English twins): copy per locale (lib/title-bf.ts). hreflang between the locale
  // twins ONLY when every enabled BF locale has its twin for this slug; otherwise none (owner rule).
  // 2026-11-15 (owner via 6.9): CHANGED → hreflang among the enabled locales that HAVE the twin (below).
  if (bfBase) {
    const noun = await bfTwinNoun(keyword, params.locale);
    if (noun === null) return { title: 'Not Found' };
    const copy = BF_COPY[params.locale as BfLocale];
    const year = getCurrentYear();
    const twinSlug = decodeURIComponent(params.slug).toLowerCase();
    const twinUrlFor = (l: string) => `${CONFIG.canonicalUrl}${l === 'en' ? '' : `/${l}`}/best/${twinSlug}`;
    const twinUrl = twinUrlFor(params.locale);
    // 2026-11-15 (EU NATIVE 1, owner via 6.9): the cluster = the enabled BF locales that DO have
    // their twin for this slug (was: all-or-nothing — adding pl/fr/it/de/sv/nl would have removed
    // the hreflang from every en/es/pt/ar/ja twin whose new-locale twin does not exist yet). Every
    // member computes the same set (same gate per locale), so the tags stay reciprocal. en always
    // has its twin → x-default = en. A cluster of 1 (only this page) → no hreflang.
    const locales = enabledBfLocales();
    const twinNouns = bfTwinsNoindex() || locales.length < 2 ? [] : await Promise.all(
      locales.map((l) => (l === params.locale ? noun : bfTwinNoun(keyword, l))),
    );
    const withTwin = locales.filter((_, i) => twinNouns[i] != null);
    const languages = withTwin.length > 1
      ? { ...Object.fromEntries(withTwin.map((l) => [BF_HREFLANG[l], twinUrlFor(l)])), 'x-default': twinUrlFor('en') }
      : undefined;
    const title = copy.pageTitle(noun, year, params.market);
    const description = copy.description(noun, year, params.market);
    // 2026-11-26 (BF sitemap, owner "≥1 product only, even without BYG"): a twin is indexable only
    // when its base has ≥1 product in this locale's market. Non-English twins already require that
    // (bfTwinNoun returns null without it); an English base did NOT, so an English twin with 0 AE
    // products was indexable but empty — now noindex. The page still renders (never 404), so a live
    // GAds landing keeps working. 'ae' = the English market.
    const bfHasProduct = params.locale !== 'en' || (await getKeywordMarketplaceCount(keyword.id, 'ae')) >= 1;
    return {
      title: { absolute: title },
      description,
      alternates: languages ? { canonical: twinUrl, languages } : { canonical: twinUrl },
      robots: { index: !bfTwinsNoindex() && bfHasProduct, follow: true },
      openGraph: { title, description, url: twinUrl },
    };
  }

  // BR 1 (2026-09-26): /pt is its own single-language page (BR catalog, no English
  // counterpart) → self-canonical, no hreflang cluster with en/ar/ja.
  // 2026-09-27 (owner): EVERY complete /pt page is INDEXED — complete = pt noun + pt BYG +
  // ≥1 BR product. Intentional exception to the en/ar/ja "keep-best ~1K" allowlist: BR
  // pages are fully localized (API titles, native WWL) and the owner wants them all in
  // Google. Mirrors the 'indexable-pt' sitemap (lib/sitemap-data.ts ptIndexableEntries).
  if (params.locale === 'pt') {
    const ptTr = await readTranslation(keyword.id, 'pt');
    const nounPt = ptTr?.keyword_text?.trim() || null;
    const ptUrl = `${CONFIG.canonicalUrl}/pt/best/${params.slug}`;
    const title = nounPt ? generatePortuguesePageTitle(nounPt, getCurrentYear()) : 'The Winners';
    const description = nounPt ? generatePortuguesePageDescription(nounPt) : '';
    const ptComplete = !!nounPt && hasBuyingGuide(ptTr?.qa_guide)
      && (await getKeywordMarketplaceCount(keyword.id, 'br')) >= 1
      // 2026-11-11 (LOCALE SITE 1 · PR B): + the pt index allowlist (open until seeded; read
      // error = fail-open). Same gate as the 'indexable-pt' sitemap.
      && isAllowlisted(await getIndexAllowlist(), 'pt', decodeURIComponent(params.slug).toLowerCase());
    return {
      title: { absolute: title },
      description,
      alternates: { canonical: ptUrl, languages: { 'pt-BR': ptUrl } },
      robots: { index: ptComplete, follow: true },
      openGraph: { title, description, url: ptUrl, locale: 'pt_BR' },
    };
  }

  // INTL1 (DB-driven auto-index, no allowlist). Translation fills in stages:
  // noun first (qa_guide empty), then BYG, then WWL. A page is READY TO INDEX
  // only once its editorial text is localized = noun AND BYG present (WWL can
  // lag, English bullets fall back). We compute this for EVERY non-English locale
  // (ar, ja) because the reciprocal hreflang cluster is emitted identically on
  // every version of the page; on a localized page the same flag also drives its
  // own robots index/noindex. So a page indexes automatically once noun+BYG are
  // published, no deploy.
  // INTL1 JP Phase 2 (2026-07-06): added the parallel `ja` lookup + generic dispatch.
  const [arTr, jaTr] = await Promise.all([
    getKeywordTranslation(keyword.id, 'ar'),
    getKeywordTranslation(keyword.id, 'ja'),
  ]);
  const nounAr = arTr?.keyword_text?.trim() || null;
  const nounJa = jaTr?.keyword_text?.trim() || null;
  const arComplete = !!nounAr && hasBuyingGuide(arTr?.qa_guide);
  // INTL1 JP (2026-07-09): a /ja page indexes only if it ALSO has a JP catalog.
  // Without JP products a JP visitor gets dead amazon.co.jp links (the AE catalog
  // falls back), so keep those pages out of the index. AE-catalog locales (ar→ae)
  // need no such gate — the AE catalog is always present. Only query when a ja
  // translation exists (the only indexing candidates).
  const jaCatalogCount = nounJa ? await getKeywordMarketplaceCount(keyword.id, 'jp') : 0;
  const jaComplete = !!nounJa && hasBuyingGuide(jaTr?.qa_guide) && jaCatalogCount >= 1;

  // 2026-09-10 (SEO index allowlist — keep-best-~1K recovery): a page indexes
  // only if it is ALSO on its locale's allowlist (seo_index_allowlist), so most
  // thin/low-CTR pages get noindex,follow (they stay live; affiliate clicks
  // unaffected; reversible). Each locale is INDEPENDENT — ar/ja index on their
  // OWN list regardless of the English decision, and vice-versa. FAIL-OPEN: an
  // empty/unavailable allowlist does not restrict (isAllowlisted returns true),
  // so a DB hiccup can never deindex the whole site. The complete-gate (noun+BYG
  // for ar/ja) is still ANDed, so ar/ja never over-index untranslated pages.
  const allow = await getIndexAllowlist();
  const slugLc = decodeURIComponent(params.slug).toLowerCase();
  // 2026-11-26 (all-indexable): in 'allowlist' mode isAllowlisted is the only EN gate (unchanged).
  // In 'all_complete' mode isAllowlisted is unrestricted, so AND a content check — EN has no content
  // gate of its own and empty/blank pages (no BYG / no in-stock AE product) must stay noindex. The
  // extra product read runs ONLY in all_complete mode. ar/ja already AND their own complete-gate, so
  // they need no change: isAllowlisted goes true in all_complete and arComplete/jaComplete decide.
  // 2026-12-14 IDX1 Phase B: a relevance-checked page (allowlist pin = NO_AE_INDEX_PIN) may index without
  // an AE product — it renders its never-empty fallback market (PR #113). Every other page keeps the AE gate.
  const enContentOk = allow.mode.en === 'all_complete'
    ? (hasBuyingGuide(keyword.qa_guide)
        && (allow.enIndexWithoutAe.has(slugLc) || (await getKeywordMarketplaceCount(keyword.id, 'ae')) >= 1))
    : true;
  const enIndexed = enContentOk && isAllowlisted(allow, 'en', slugLc);
  const arIndexed = arComplete && isAllowlisted(allow, 'ar', slugLc);
  const jaIndexed = jaComplete && isAllowlisted(allow, 'ja', slugLc);
  // 2026-11-09 (EU NATIVE 1, owner D-2 "organic visitors from es → es pages"): an enabled EU
  // locale joins the reciprocal hreflang cluster when its page is COMPLETE (same gate as its
  // robots index + indexable-<code> sitemap). Flag off → [] with no DB read → output unchanged.
  // (no await at all when the flag is off → the render has the same async steps as before)
  const euIndexed = EU_NATIVE_LOCALES.length ? await euIndexedCodes(keyword.id, allow, slugLc) : [];
  const indexedLocales = [
    ...(arIndexed ? ['ar'] : []),
    ...(jaIndexed ? ['ja'] : []),
    ...euIndexed,
  ];
  const alternates = buildAlternates(`/best/${params.slug}`, params.locale, indexedLocales, enIndexed);
  const localePrefix = params.locale === 'en' ? '' : `/${params.locale}`;
  const ogUrl = `${CONFIG.canonicalUrl}${localePrefix}/best/${params.slug}`;

  // 2026-11-08 (EU NATIVE 1): EU single-language locales (/pl, /es …) copy the /pt model
  // (owner D-3): self-canonical, INDEX only when complete = native noun + native BYG + ≥1
  // product in the locale's first market. Off unless NEXT_PUBLIC_EU_NATIVE_LOCALES.
  // 2026-11-09 (owner D-2): a COMPLETE page emits the same reciprocal hreflang cluster as its
  // en/ar/ja twins (en-AE ↔ es-ES + x-default, via buildAlternates); an incomplete one stays
  // self-only (never listed as an alternate while noindex). No redirect (localeDetection off).
  const eu = getEuNativeLocale(params.locale);
  if (eu) {
    const euTr = await getKeywordTranslation(keyword.id, eu.code);
    const nounEu = euTr?.keyword_text?.trim() || null;
    const euUrl = `${CONFIG.canonicalUrl}/${eu.code}/best/${params.slug}`;
    const title = nounEu ? eu.pageTitle(nounEu, getCurrentYear(), params.market) : 'The Winners';
    const description = nounEu ? eu.description(nounEu, params.market) : '';   // 2026-11-11: /fr /nl name the rendered market (FR|BE, NL|BE)
    const euComplete = euIndexed.includes(eu.code);
    return {
      title: { absolute: title },
      description,
      alternates: euComplete ? alternates : { canonical: euUrl, languages: { [eu.htmlLang]: euUrl } },
      robots: { index: euComplete, follow: true },
      openGraph: { title, description, url: euUrl, locale: eu.ogLocale },
    };
  }

  // Localized page (any non-English locale) with NO noun yet → English fallback
  // content, NOINDEX (keep an untranslated localized page out of search).
  const englishFallbackNoindex = (): Metadata => ({
    // 2026-08-26: title.absolute bypasses the layout's "%s | The Winners" template.
    // generatePageTitle already appends the brand, so a plain string would double it
    // ("… | The Winners | The Winners"). Mirrors the ar/ja returns.
    title: { absolute: generatePageTitle(keyword.keyword_text) },
    description: generatePageDescription(keyword.keyword_text),
    alternates,
    robots: { index: false, follow: true },
    openGraph: {
      title: generatePageTitle(keyword.keyword_text),
      description: generatePageDescription(keyword.keyword_text),
      url: ogUrl,
    },
  });

  if (params.locale === 'ar') {
    // The Arabic <title>/desc show as soon as the noun exists; but the page is
    // INDEXED only when arIndexed (noun + BYG). title.absolute bypasses the
    // layout's "%s | The Winners" template.
    if (nounAr) {
      const arTitle = generateArabicPageTitle(nounAr, getCurrentYear());
      const arDesc = generateArabicPageDescription(nounAr);
      return {
        title: { absolute: arTitle },
        description: arDesc,
        alternates,
        robots: { index: arIndexed, follow: true },
        openGraph: { title: arTitle, description: arDesc, url: ogUrl },
      };
    }
    return englishFallbackNoindex();
  }

  if (params.locale === 'ja') {
    // Japanese <title>/desc show once the noun exists; INDEXED only when
    // jaIndexed (noun + BYG). Same gate as Arabic — no per-page deploy.
    if (nounJa) {
      const jaTitle = generateJapanesePageTitle(nounJa, getCurrentYear());
      const jaDesc = generateJapanesePageDescription(nounJa);
      return {
        title: { absolute: jaTitle },
        description: jaDesc,
        alternates,
        robots: { index: jaIndexed, follow: true },
        openGraph: { title: jaTitle, description: jaDesc, url: ogUrl },
      };
    }
    return englishFallbackNoindex();
  }

  // English — index gated by the allowlist (2026-09-10 keep-best-~1K). Was
  // "no robots key → layout default index"; now noindex,follow unless the slug
  // is on the English allowlist. follow keeps link equity flowing to the kept
  // winners. enIndexed is fail-open (true when the allowlist is unavailable).
  return {
    // 2026-08-26: title.absolute bypasses the layout's "%s | The Winners" template —
    // generatePageTitle already appends the brand, so a plain string doubled it
    // ("… | The Winners | The Winners"). OG title below keeps the plain value (OG
    // does not use the template). Same treatment as the ar/ja returns.
    title: { absolute: generatePageTitle(keyword.keyword_text) },
    description: generatePageDescription(keyword.keyword_text),
    alternates,
    robots: { index: enIndexed, follow: true },
    openGraph: {
      title: generatePageTitle(keyword.keyword_text),
      description: generatePageDescription(keyword.keyword_text),
      url: ogUrl,
    },
  };
}

export default async function ProductComparisonPage({ params }: PageProps) {
  const slug = decodeURIComponent(params.slug).toLowerCase();
  const { keyword, bfBase } = await getKeywordOrBfTwin(slug, params.locale);

  if (!keyword) {
    notFound();
  }

  // BF 1 (2026-11-10): a Black Friday twin renders its BASE page's data — same products cache
  // entry (key + tags, so every refresh signal of the base also refreshes the twin), base links,
  // byline and related pages. Only the BF texts differ (headline/title/meta, strip, intro, card
  // chip — lib/title-bf.ts). dataSlug === slug otherwise.
  const isBf = !!bfBase;
  const dataSlug = bfBase ?? slug;
  // 2026-11-11: no twin where the base LOCALE page is not complete (see bfTwinNoun).
  const bfNoun = bfBase ? await bfTwinNoun(keyword, params.locale) : null;
  if (isBf && bfNoun === null) notFound();
  const bfCopy = isBf ? BF_COPY[params.locale as BfLocale] : null;

  // BR 1 (2026-09-26): /pt without a Portuguese noun → never English on /pt, never
  // 404 (owner) → temporary redirect to the same slug's English page.
  const isPt = params.locale === 'pt';
  // 2026-11-08 (EU NATIVE 1): EU native locales follow the same single-language rules as /pt.
  const eu = getEuNativeLocale(params.locale);
  const singleLang = isPt || !!eu;
  // 2026-11-13 (LOCALE SITE 1, 6.8 GO): an EU native page's server HTML links to its OWN store
  // (rendered market's domain + that program's default tag: /es → amazon.es) instead of the
  // amazon.ae default, so crawlers (AdsBot) and a failed tag-assign see the page's store.
  // TrackingProvider still swaps to the visitor's store + tag. en/ar/ja/pt: undefined (unchanged).
  const homeProgram = eu ? getProgramConfig(
    (eu.markets.includes(params.market) ? params.market : eu.markets[0]) as GeoProgram) : null;
  // Spread only when set: an explicit `homeStore: undefined` would add a key to the RSC payload of
  // every en/ar/ja page (they must stay byte-identical).
  const homeStoreProp = homeProgram ? { homeStore: { domain: homeProgram.amazonDomain, tag: homeProgram.defaultTag } } : {};
  const translation = await readTranslation(keyword.id, params.locale);
  if (singleLang && !translation?.keyword_text?.trim()) {
    redirect(`/best/${params.slug}`);
  }

  // 2026-08-26 (feat/per-geo-static-best): the product SET is now server-rendered
  // per market (was a client swap). Wrap ONLY the products read in a TAGGED
  // unstable_cache — key includes market+locale so each variant caches separately,
  // and the shared tag `catalog:<slug>` lets /api/revalidate purge EVERY variant of
  // a slug in one call (mirrors app/api/catalog/route.ts). getProductsForKeyword
  // still retry-then-THROWS on a real DB error; a throw is NOT cached (propagates),
  // so the empty-guard below still only fires on a genuine 0-membership render.
  // searchFallback: a non-AE market with no native products falls back to the AE
  // catalog rendered with Amazon SEARCH links (never a dead cross-marketplace /dp).
  const { products, searchFallback } = await unstable_cache(
    async () => {
      let products = await readProducts(keyword.id, params.locale, params.market);
      let searchFallback = false;
      // 2026-11-08 (ML 6.2): per-keyword market fallback (pl → de) BEFORE the AE search fallback —
      // a PL keyword without pl rows keeps the DE list it showed before pl had its own catalog.
      const follow = CATALOG_FALLBACK[params.market];
      if (follow && products.length === 0 && !isPt) {
        products = await getProductsForKeyword(keyword.id, params.locale, follow,
          { nativeOnly: !!getEuNativeLocale(params.locale) });   // 2026-11-09: /pl stays native-only
      }
      // BR 1: no AE fallback on /pt — the UAE catalog would show English titles and
      // products that don't exist on amazon.com.br. /pt renders its own empty state.
      if (params.market !== 'ae' && products.length === 0 && !singleLang) {
        products = await getProductsForKeyword(keyword.id, params.locale, 'ae');
        searchFallback = true;
      }
      // 2026-10-19 (never-empty, SPC investigation — Docs_MD/SPC_..._RESEARCH §5m–5n):
      // a keyword published ONLY to non-AE markets (US-only waves, -spc pages, JA-native
      // keywords on English stores) rendered EMPTY for every crawler — crawlers are pinned
      // to 'ae' (geo-config resolveCatalogMarket) and had no AE rows, so the page hit the
      // notFound() guard below inside a 200. Measured: ~7K Google Ads page-feed URLs
      // DISAPPROVED "DESTINATION_NOT_CRAWLABLE"; random sample 27/40 disapproved vs 1/40
      // approved were empty for AdsBot. Fix: when the page's market AND AE are both empty,
      // fall back to the first English-native market that HAS products, rendered with
      // SEARCH links on the visitor's own store (same safe mode as the AE fallback above).
      // Crawlers keep the AE catalog wherever it exists (SEO unchanged); a keyword with no
      // products in any of these markets still hits the guard below (honest 404).
      // ('jp' is the last entry: English-native stores always win when they have products.)
      if (products.length === 0 && !singleLang) {
        for (const mkt of NEVER_EMPTY_FALLBACK_MARKETS) {
          if (mkt === params.market) continue;
          products = await getProductsForKeyword(keyword.id, params.locale, mkt);
          if (products.length > 0) {
            searchFallback = true;
            break;
          }
        }
      }
      return { products, searchFallback };
    },
    // 2026-09-23 (scoped refresh signals): each copy's data now carries TWO tags —
    // the shared slug tag (unscoped purge, unchanged behaviour) + a per-copy tag, so
    // /api/revalidate can refresh ONE language/market without marking every copy.
    // Key bumped 'catalog' → 'catalog-v2' so all entries are re-created with both tags.
    ['catalog-v2', dataSlug, params.market, params.locale],
    { tags: [catalogTag(dataSlug), catalogCopyTag(dataSlug, params.market, params.locale)], revalidate: 604800 },
  )();

  // English keyword for the searchFallback query (slugs are always English).
  // BR 1: on /pt the search query is the Portuguese noun (amazon.com.br is searched in pt).
  const keywordEn = singleLang ? translation!.keyword_text!.trim() : dataSlug.replace(/-/g, ' ').trim();

  // 2026-08-24 GUARD (post organic-collapse incident, 2026-08-21): never bake an EMPTY
  // English /best page into the 7-day ISR cache. getProductsForKeyword already
  // retry-then-throws on a real DB error, so an empty array here means a genuine
  // 0-membership render. A thin/empty 200 that ISR caches for 7 days is exactly what
  // tanked organic on 2026-08-21 — a mid-migrate empty got baked and Googlebot dropped
  // the mass-changed pages, collapsing impressions ~40K/day -> ~0. 404 the empty page
  // instead: honest for a truly-empty page, and it can never be served as a thin
  // indexable page. Localized (ar/ja) untranslated pages already noindex in
  // generateMetadata, so scope this to the indexable English base. Pairs with
  // amz_revalidate_v1.py GUARD 1 (never revalidate a slug below --min-products).
  // 2026-10-19: reached only when NO fallback market has products either (never-empty above).
  if (params.locale === 'en' && products.length === 0) {
    notFound();
  }

  const currentYear = getCurrentYear();

  // INTL1 Phase 2C slice 4: prefer the translated buying guide for this locale,
  // falling back to the English qa_guide when no localized row exists yet.
  // (translation for params.locale is read at the top — BR 1 needs it for the /pt redirect.)
  // BR 1: /pt never falls back to the English buying guide (section hidden instead).
  const qaGuideSource = singleLang ? translation?.qa_guide : (translation?.qa_guide ?? keyword.qa_guide);

  // Get BYG (Buying Guide) from qa_guide
  // Handle both JSON array and string formats
  let buyingGuide: { q: string; a: string }[] = [];
  if (qaGuideSource) {
    if (Array.isArray(qaGuideSource)) {
      buyingGuide = qaGuideSource;
    } else if (typeof qaGuideSource === 'string') {
      try {
        const parsed = JSON.parse(qaGuideSource);
        if (Array.isArray(parsed)) {
          buyingGuide = parsed;
        }
      } catch (e) {
        console.error('Failed to parse qa_guide:', e);
      }
    }
  }

  // Prepare products data for ProductList. 2026-09-05: cap to the top 10 by rank
  // HERE (catalog can hold up to 15 memberships) so the visible list AND the
  // ItemList schema below both use the same 10 — no "10 Best" page showing 11/12.
  const productsForList = [...products]
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 10)
    .map(p => ({
      asin: p.asin,
      title: p.title,
      description: p.description,
      image_url: p.image_url,
      wwl_points: p.wwl_points,
      bullet_points: p.bullet_points,   // 2026-08-28: feature specs → "…for Nerds"
      rank: p.rank,
      price_at_scrape: p.price_at_scrape,
      is_on_discount: p.is_on_discount || false,
      discount_percentage: p.discount_percentage || null,
      is_prime: false, // TODO: add is_prime to DB schema if needed
    }));

  // Prepare gallery data — 2026-09-05: cap to top 10 by DB rank + renumber the badge
  // sequentially (1..N) so the gallery never shows raw DB-rank holes either.
  const galleryProducts = [...products]
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 10)
    .map((p, i) => ({
      asin: p.asin,
      title: p.title,
      image_url: p.image_url,
      rank: i + 1,
    }));

  // INTL1 slice 5 / JP Phase 2 (2026-07-06): localized hero from the stored noun
  // phrase via the native-confirmed templates, dispatched by locale. English path
  // is unchanged when there's no localized translation (noun stays null → English
  // generators). `translation` above was fetched for params.locale.
  const noun = (params.locale !== 'en' && translation?.keyword_text)
    ? translation.keyword_text
    : null;
  const headingName = noun ?? toTitleCase(keyword.keyword_text);
  let mainHeadline: string;
  let subHeadline: string;
  if (isBf) {
    mainHeadline = bfCopy!.headline(bfNoun!, currentYear);   // BF 1 (per-locale copy, lib/title-bf.ts)
    subHeadline = bfCopy!.subHeadline(bfNoun!, currentYear);
  } else if (noun && isPt) {
    mainHeadline = generatePortugueseHeadline(noun, currentYear);   // BR 1
    subHeadline = generatePortugueseSubHeadline(noun);
  } else if (noun && eu) {
    mainHeadline = eu.headline(noun, currentYear);                  // EU NATIVE 1
    subHeadline = eu.subHeadline(noun);
  } else if (noun && params.locale === 'ja') {
    mainHeadline = generateJapaneseHeadline(noun, currentYear);
    subHeadline = generateJapaneseSubHeadline(noun);
  } else if (noun && params.locale === 'ar') {
    mainHeadline = generateArabicHeadline(noun, currentYear);
    subHeadline = generateArabicSubHeadline(noun);
  } else {
    mainHeadline = generateEnglishHeadline(keyword.keyword_text, currentYear);
    subHeadline = generateSubHeadline(keyword.keyword_text);
  }
  const tBest = await getTranslations({ locale: params.locale, namespace: 'BestPage' });

  // 2026-09-05 E-E-A-T: author byline + freshness. Date is formatted per-locale;
  // the page regenerates within its ISR window so month-granularity is honest.
  const updatedDate = new Date().toLocaleDateString(
    params.locale === 'en' ? 'en-US' : isPt ? 'pt-BR' : eu ? eu.htmlLang : params.locale,
    { month: 'long', year: 'numeric' },
  );
  const bylineBy = tBest('by');
  const bylineRole = tBest('reviewerRole');
  const bylineUpdated = tBest('updated', { date: updatedDate });

  // 2026-09-05: canonical (market-less) URL for this page, used in BreadcrumbList.
  const pageUrl = `${CONFIG.canonicalUrl}${params.locale === 'en' ? '' : '/' + params.locale}/best/${params.slug}`;

  // 2026-09-09 (Shopee test): SEA visitors (market==='sg') get a Shopee CTA in
  // parallel to Amazon. Fails closed → {} when no active link / non-SEA, so this
  // never affects any other geo or the Amazon path.
  const shopee = await getShopeeForPage(dataSlug, params.market);

  return (
    // 2026-08-26 (feat/per-geo-static-best): the product SET is now chosen server-side
    // by params.market (middleware-injected per geo), so there is no client swap and
    // no provider wrapper — the correct catalog is in the SSR HTML. searchFallback +
    // keywordEn are passed to the consumers (was React context from GeoCatalog).
    <>
      {/* Breadcrumbs */}
      <Breadcrumbs items={[{ label: headingName }]} />

      {/* Hero Section */}
      <section id="top" className="bg-gradient-to-r from-blue-600 via-blue-700 to-indigo-800 text-white py-12">
        <div className="max-w-5xl mx-auto px-4 text-center">
          <h1 className="text-3xl md:text-5xl font-bold mb-4">
            {mainHeadline}
          </h1>
          <p className="text-blue-100 text-lg max-w-3xl mx-auto leading-relaxed">
            {subHeadline}
          </p>
        </div>
      </section>

      {/* Author byline + freshness (E-E-A-T, 2026-09-05) */}
      <BestAuthorByline slug={dataSlug} byLabel={bylineBy} role={bylineRole} updatedText={bylineUpdated} />

      {/* Products Section */}
      <main className="max-w-5xl mx-auto px-4 py-8">
        {/* Shopee CTA now renders per-card (under each Amazon button), SEA only. */}
        {/* BF 1: Black Friday strip + intro line — twins only (base pages render nothing here). */}
        {isBf && (
          <div className="mb-6">
            <div className="bg-gray-900 text-white rounded-xl px-5 py-4 mb-4">
              <p className="font-bold text-lg">🛍️ {bfCopy!.strip(currentYear).title}</p>
              <p className="text-gray-200 text-sm mt-1">{bfCopy!.strip(currentYear).body}</p>
            </div>
            <p className="text-gray-700 leading-relaxed">{bfCopy!.intro(bfNoun!)}</p>
          </div>
        )}
        {isPt && productsForList.length === 0 ? (
          // BR 1: noun but no BR products yet → Portuguese empty state with an
          // amazon.com.br search (pt noun, program default tag). Never the AE fallback.
          <div className="text-center py-12">
            <p className="text-gray-700 mb-4">{`Estamos preparando nossa seleção de ${keywordEn}.`}</p>
            <a
              href={`https://www.${getProgramConfig('br').amazonDomain}/s?k=${encodeURIComponent(keywordEn)}&tag=${getProgramConfig('br').defaultTag}`}
              target="_blank"
              rel="noopener noreferrer sponsored"
              className="inline-block bg-yellow-400 hover:bg-yellow-500 text-gray-900 font-semibold px-6 py-3 rounded-lg"
            >
              {`Ver ${keywordEn} na Amazon.com.br`}
            </a>
          </div>
        ) : eu && productsForList.length === 0 ? (
          // EU NATIVE 1: noun but no products in this market yet → native empty state + a search
          // on the market's own store (program default tag). Never the AE / English fallback.
          <div className="text-center py-12">
            <p className="text-gray-700 mb-4">{eu.emptyText(keywordEn)}</p>
            <a
              href={`https://www.${getProgramConfig(params.market as GeoProgram).amazonDomain}/s?k=${encodeURIComponent(keywordEn)}&tag=${getProgramConfig(params.market as GeoProgram).defaultTag}`}
              target="_blank"
              rel="noopener noreferrer sponsored"
              className="inline-block bg-yellow-400 hover:bg-yellow-500 text-gray-900 font-semibold px-6 py-3 rounded-lg"
            >
              {eu.emptyCta(keywordEn)}
            </a>
          </div>
        ) : (
          <ProductList products={productsForList} searchFallback={searchFallback} keywordEn={keywordEn} shopee={shopee} pageSlug={slug} pinMarket={isPt ? 'br' : undefined} {...homeStoreProp} bfBadge={bfCopy ? bfCopy.cardBadge(currentYear) : undefined} />
        )}
      </main>

      {/* Product Gallery Section */}
      <section className="bg-gray-50 border-t">
        <div className="max-w-5xl mx-auto px-4 py-8">
          <h2 className="text-2xl md:text-3xl font-bold text-gray-800 mb-2 text-center">
            {tBest('quickPick')}
          </h2>
          <p className="text-gray-600 text-center mb-6">
            {mainHeadline}
          </p>
        </div>
      </section>
      {/* BR 1: pinMarket 'br' on /pt → owner link rule (BR /dp · amazon.es search · else BR /dp + BR tag) */}
      <ProductGallery products={galleryProducts} searchFallback={searchFallback} keywordEn={keywordEn} pinMarket={isPt ? 'br' : undefined} {...homeStoreProp} />

      {/* Buying Guide Section with TOC */}
      {buyingGuide.length > 0 && (
        <section className="bg-white border-t">
          <div className="max-w-5xl mx-auto px-4 py-12">
            <h2 className="text-2xl md:text-3xl font-bold text-gray-800 mb-8 text-center">
              {tBest('buyingGuide', { keyword: headingName })}
            </h2>

            {/* Table of Contents */}
            <div className="bg-blue-50 rounded-xl p-6 mb-8 max-w-3xl mx-auto">
              <h3 className="font-bold text-gray-800 mb-4 flex items-center gap-2">
                <span>📋</span> {tBest('tableOfContents')}
              </h3>
              <nav>
                <ol className="space-y-2">
                  {buyingGuide.map((item, index) => (
                    <li key={index}>
                      <a
                        href={`#q${index + 1}`}
                        className="text-blue-600 hover:text-blue-800 hover:underline flex items-center gap-2"
                      >
                        <span className="text-gray-400">{index + 1}.</span>
                        {item.q}
                      </a>
                    </li>
                  ))}
                </ol>
              </nav>
            </div>

            {/* Q&A Items */}
            <div className="space-y-6 max-w-3xl mx-auto">
              {buyingGuide.map((item, index) => (
                <div
                  key={index}
                  id={`q${index + 1}`}
                  className="bg-gray-50 rounded-xl p-6 scroll-mt-24"
                >
                  <h3 className="text-lg font-bold text-gray-800 mb-3 flex items-center gap-2">
                    <span className="bg-blue-600 text-white w-7 h-7 rounded-full flex items-center justify-center text-sm">
                      {index + 1}
                    </span>
                    {item.q}
                  </h3>
                  <p className="text-gray-600 leading-relaxed ps-9">{item.a}</p>
                </div>
              ))}
            </div>

            {/* Back to top — geo-aware (GEOS1). Renders "United Arab Emirates"
                in the cached SSR HTML; <BackToTopLink> swaps the geo name
                client-side post-hydration via tw_geo cookie. */}
            <div className="text-center mt-8">
              <BackToTopLink keyword={headingName} />
            </div>
          </div>
        </section>
      )}

      {/* FAQ Schema for SEO */}
      {buyingGuide.length > 0 && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              '@context': 'https://schema.org',
              '@type': 'FAQPage',
              mainEntity: buyingGuide.map((item) => ({
                '@type': 'Question',
                name: item.q,
                acceptedAnswer: {
                  '@type': 'Answer',
                  text: item.a,
                },
              })),
            }),
          }}
        />
      )}

      {/* ItemList schema — a PLAIN list of the ranked product names only.
          2026-09-06: reverted from `@type: Product` per item. Google requires a
          Product to carry offers/review/aggregateRating, but Amazon Associates
          terms bar us from showing prices/reviews, so Product markup only produced
          the "Product snippets" GSC warning (177 items) and could never render a
          rich result for us. A plain ItemList of names is valid + warning-free.
          (Prices/reviews structured data are planned for the future shopping site,
          not this one.) Visible pros ("Why We Love It") + cons line stay as page
          text — they were never dependent on this markup. */}
      {productsForList.length > 0 && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              '@context': 'https://schema.org',
              '@type': 'ItemList',
              name: mainHeadline,
              numberOfItems: productsForList.length,
              itemListElement: productsForList.map((p, i) => ({
                '@type': 'ListItem',
                position: i + 1,
                name: p.title,
              })),
            }),
          }}
        />
      )}

      {/* BreadcrumbList schema — matches the visual breadcrumbs (2026-09-05) */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            '@context': 'https://schema.org',
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: 'Home', item: CONFIG.canonicalUrl },
              { '@type': 'ListItem', position: 2, name: headingName, item: pageUrl },
            ],
          }),
        }}
      />

      {/* How we choose (E-E-A-T methodology) + related internal links (2026-09-05) */}
      <section className="bg-gray-50 border-t">
        <div className="max-w-5xl mx-auto px-4 py-8">
          <h2 className="text-lg font-bold text-gray-800 mb-2">{tBest('howWeChoseTitle')}</h2>
          <p className="text-sm text-gray-600 leading-relaxed max-w-3xl">{tBest('howWeChoseBody')}</p>
        </div>
      </section>
      {/* BR 1: RelatedPages is English-only (lib/related-pages). 2026-09-29: /pt gets its own
          pt-only nav (complete /pt pages, Portuguese anchors) — see lib/related-pages-pt.ts. */}
      {/* EU NATIVE 1: no native related-pages block yet (RelatedPages is English-only) → none. */}
      {/* BF 1: twins use the base slug → links/seed identical to the base page (links to base pages). */}
      {isPt ? <RelatedPagesPt currentSlug={slug} /> : eu ? null : <RelatedPages currentSlug={dataSlug} />}
      {/* 2026-09-29: 3 links per OTHER language (native anchors) — connects en/ja/ar/pt. */}
      <LocaleLinks locale={params.locale} seedKey={dataSlug} />
    </>
  );
}
