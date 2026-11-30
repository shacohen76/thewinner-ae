// ============================================
// HomeVideoSlot.tsx — "See how it works (2 min)" placeholder under the hero (HOME 2, 2026-11-29)
// ============================================
// Owner (2026-11-29): show the video spot now as a placeholder, before VID 1's clip exists
// (owner layout A, 11-28: big player right under the hero search). Pure CSS cover, no media file,
// no client JS, 0 DB, no bandwidth cost. Native text per locale (Home.video*).
// Owner (2026-11-29): VID 1 makes the VIDEO only; all website code for it stays in the homepage
// lane (HOME 2). When the final clip exists, HOME 2 renders the player inside this same frame
// (same spot, same 16:9 box) — keep the home free of per-request DB calls.
// ============================================

import { getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { VIDEO_COVER, SITE } from '@/lib/home-images';

export default async function HomeVideoSlot({ locale }: { locale: string }) {
  const t = await getTranslations({ locale, namespace: 'Home' });
  return (
    <section className="bg-white pt-10 pb-4" aria-label={t('videoTitle')}>
      <div className="max-w-4xl mx-auto px-4">
        <Link href="/about" title={`${t('videoTitle')} · ${SITE}`} className="relative block aspect-video rounded-3xl overflow-hidden shadow-xl bg-gradient-to-br from-indigo-500 via-blue-600 to-cyan-500">
          {/* Lifestyle cover photo (public/home/video.jpg, Unsplash License — public/home/CREDITS.md) under a
              blue wash; the play arrow is NOT mirrored in RTL (media-control convention). */}
          {/* Owner image rule (confirmed 2026-11-30): file NAME + ALT + TITLE + CAPTION (<figcaption>) + link. */}
          <figure className="absolute inset-0 m-0">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={VIDEO_COVER} fetchPriority="high" decoding="async" alt={`${t('videoTitle')} · ${SITE}`} title={`${t('videoTitle')} · ${SITE}`} width={800} height={450} className="absolute inset-0 w-full h-full object-cover" />
          <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-indigo-950/70 via-blue-900/30 to-transparent" />
          <div aria-hidden="true" className="hidden sm:block absolute top-8 end-10 text-5xl md:text-6xl opacity-90">🏆</div>

          <figcaption className="absolute inset-0 flex flex-col items-center justify-center text-center text-white px-6">
            <div aria-hidden="true" className="w-16 h-16 md:w-24 md:h-24 rounded-full bg-white/95 shadow-2xl flex items-center justify-center mb-3 md:mb-5">
              <svg className="w-8 h-8 md:w-11 md:h-11 text-blue-600 ml-1" viewBox="0 0 24 24" fill="currentColor">
                <path d="M8 5v14l11-7z" />
              </svg>
            </div>
            <h2 className="text-2xl md:text-4xl font-extrabold drop-shadow-sm">{t('videoTitle')}</h2>
            <div className="mt-3 flex items-center gap-2 text-sm md:text-base">
              <span className="bg-white/20 rounded-full px-3 py-1 font-semibold">⏱ {t('videoLength')}</span>
              <span className="bg-yellow-300 text-gray-900 rounded-full px-3 py-1 font-bold">{t('videoSoon')}</span>
            </div>
          </figcaption>
          </figure>
        </Link>
      </div>
    </section>
  );
}
