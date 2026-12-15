// ============================================
// HomeQuoteOfDay.tsx — small "Quote of the day" line on the home (HOME 2, 2026-11-29)
// ============================================
// Owner: a cheerful daily quote from people nobody argues about (Einstein, Jobs, Lao Tzu,
// Japanese proverbs …), from a small fixed package (lib/home-quotes.json, each with a known
// source). Static import → 0 DB calls. The pick rotates by UTC day; the home is ISR
// (revalidate 86400) so the shown quote changes roughly once a day. Native text + native
// author name per locale; a locale missing a translation shows nothing (never English).
// Reusable later on /best pages (same component, no data cost).
// ============================================

import { getTranslations } from 'next-intl/server';
import data from '@/lib/home-quotes.json';

type L10n = Record<string, string>;
interface Quote { id: string; by: string; text: L10n }

export function pickQuote(locale: string, now: Date = new Date()) {
  const quotes = (data.quotes as Quote[]).filter((q) => q.text[locale]);
  if (quotes.length === 0) return null;
  const day = Math.floor(now.getTime() / 86400000);
  const q = quotes[day % quotes.length];
  const author = (data.authors as Record<string, L10n>)[q.by]?.[locale];
  if (!author) return null;
  return { text: q.text[locale], author };
}

export default async function HomeQuoteOfDay({ locale }: { locale: string }) {
  const q = pickQuote(locale);
  if (!q) return null;
  const t = await getTranslations({ locale, namespace: 'Home' });
  return (
    <section className="bg-amber-50 border-y border-amber-100" aria-label={t('quoteLabel')}>
      <figure className="max-w-4xl mx-auto px-4 py-4 flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-3 text-center sm:text-start">
        <span className="shrink-0 text-xs font-extrabold uppercase tracking-wider text-amber-700">
          <span aria-hidden="true">💡 </span>{t('quoteLabel')}
        </span>
        <blockquote className={`flex-1 text-gray-800 ${locale === 'ja' || locale === 'ar' ? '' : 'italic'}`}>
          {locale === 'ja' ? `「${q.text}」` : locale === 'ar' ? `«${q.text}»` : `“${q.text}”`}
        </blockquote>
        <figcaption className="shrink-0 text-sm font-semibold text-gray-600">— {q.author}</figcaption>
      </figure>
    </section>
  );
}
