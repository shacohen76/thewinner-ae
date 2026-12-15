// ============================================
// HomeTopBest.tsx — homepage "Popular Buying Guides" link grid.
// Server component → every <a href="/best/…"> is in the raw SSR HTML (crawlable,
// no JS needed). Data is a static per-locale snapshot (lib/home-featured) ranked
// by our own click/GSC score; no DB on the hot path. Native anchors per locale.
// ============================================

import { Link } from '@/i18n/navigation';
import type { FeaturedLink } from '@/lib/home-featured';

interface Props {
  title: string;
  sub: string;
  items: FeaturedLink[];
}

export default function HomeTopBest({ title, sub, items }: Props) {
  if (!items || items.length === 0) return null;

  return (
    // HOME 2 2026-11-29 (owner: "less boring, not-symmetric sections"): off-centre layout — a
    // sticky title column on one side, numbered guide tiles on the other, on a tinted band.
    <section className="py-20 bg-gradient-to-br from-blue-50 via-white to-yellow-50 [content-visibility:auto] [contain-intrinsic-size:auto_900px]">
      <div className="max-w-6xl mx-auto px-4 lg:grid lg:grid-cols-[1fr_2fr] lg:gap-12">
        <div className="mb-8 lg:mb-0 lg:sticky lg:top-24 self-start">
          <span aria-hidden="true" className="block text-7xl md:text-8xl font-black text-blue-600/15 leading-none -mb-6">#1</span>
          <h2 className="text-3xl md:text-4xl font-extrabold text-gray-900 mb-4">{title}</h2>
          <p className="text-gray-500 text-lg">{sub}</p>
          <div aria-hidden="true" className="mt-6 h-1.5 w-24 rounded-full bg-gradient-to-r from-blue-600 to-yellow-400" />
        </div>

        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {items.map((it, i) => (
            <li key={it.slug}>
              <Link
                href={`/best/${it.slug}`}
                className="flex items-center justify-between gap-2 bg-white border border-gray-200 rounded-xl px-4 py-3 text-gray-800 hover:border-blue-300 hover:text-blue-700 hover:shadow-sm transition-colors"
              >
                <span className="flex items-center gap-3">
                  <span aria-hidden="true" className={`w-8 h-8 shrink-0 rounded-lg flex items-center justify-center text-xs font-black ${i < 3 ? 'bg-yellow-300 text-gray-900' : 'bg-blue-100 text-blue-700'}`}>{i + 1}</span>
                  <span className="font-medium text-sm leading-snug">{it.name}</span>
                </span>
                <svg className="w-4 h-4 shrink-0 text-gray-400 rtl:rotate-180" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                </svg>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
