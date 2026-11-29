// ============================================
// HomeEventsStrip.tsx — homepage running strip for big events (HOME 2, 2026-11-29)
// ============================================
// Server component: every <a href> is in the raw SSR HTML (crawlable). Lines come from
// Supabase table home_strip_items via lib/home-strip (read only while the ISR home is
// regenerated: ≤ once a day per locale). No client JS: the scroll is CSS, pause = hover,
// keyboard focus, or the ❚❚ toggle (a checkbox); visitors with "reduce motion" get a still,
// swipeable line. Renders nothing when the locale has no live line.
// ============================================

import { Link } from '@/i18n/navigation';
import { getTranslations } from 'next-intl/server';
import { getStripItems, type StripItem } from '@/lib/home-strip';

function Items({ items, hidden }: { items: StripItem[]; hidden?: boolean }) {
  return (
    <ul className="home-strip-list" aria-hidden={hidden || undefined}>
      {items.map((it, i) => (
        <li key={`${it.href}-${i}`} className="flex items-center">
          <Link
            href={it.href}
            tabIndex={hidden ? -1 : undefined}
            className="font-semibold hover:text-yellow-300 focus-visible:text-yellow-300 whitespace-nowrap"
          >
            {it.emoji && <span className="me-1.5" aria-hidden="true">{it.emoji}</span>}
            {it.text}
            <span className="ms-1 inline-block rtl:rotate-180" aria-hidden="true">→</span>
          </Link>
          <span className="text-yellow-300 mx-6" aria-hidden="true">★</span>
        </li>
      ))}
    </ul>
  );
}

export default async function HomeEventsStrip({ locale }: { locale: string }) {
  const items = await getStripItems(locale);
  if (items.length === 0) return null;
  const t = await getTranslations({ locale, namespace: 'Home' });
  // Slower for more text so it stays readable (≈ 4 characters per second … plus a floor).
  const chars = items.reduce((n, it) => n + it.text.length + 6, 0);
  const seconds = Math.max(22, Math.round(chars / 4));

  return (
    <section className="home-strip bg-slate-900 text-white" aria-label={t('stripLabel')}>
      <div className="flex items-center h-10 text-sm">
        <span className="shrink-0 h-full flex items-center px-3 bg-yellow-300 text-gray-900 font-extrabold text-[11px] uppercase tracking-wider">
          {t('stripLabel')}
        </span>
        <input type="checkbox" id="home-strip-pause" className="home-strip-toggle sr-only" />
        <div className="home-strip-viewport flex-1 min-w-0 overflow-hidden">
          <div className="home-strip-track" style={{ animationDuration: `${seconds}s` }}>
            <Items items={items} />
            <Items items={items} hidden />
          </div>
        </div>
        <label
          htmlFor="home-strip-pause"
          className="home-strip-pz shrink-0 h-full flex items-center px-3 cursor-pointer text-gray-300 hover:text-white select-none"
          title={t('stripPause')}
        >
          <span className="sr-only">{t('stripPause')}</span>
          <span className="pz-pause" aria-hidden="true">❚❚</span>
          <span className="pz-play" aria-hidden="true">▶</span>
        </label>
      </div>
    </section>
  );
}
