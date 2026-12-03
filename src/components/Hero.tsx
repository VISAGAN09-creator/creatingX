import { motion, useMotionValue, useReducedMotion } from 'framer-motion';
import { ArrowRight } from 'lucide-react';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { useWebsiteAssets } from '../hooks/useWebsiteAssets';
import { scrollToHash } from '../utils/scroll';
import { MagneticAnchor } from './Magnetic';
import type { Product } from '../types';

const defaultHeroCopy = {
  heroLabel: 'New Collection 2026',
  heroHeadline: 'COMING IN HOT🌶️',
  heroDescription: 'Custom print t-shirts crafted for the bold & designs that redefine STREETWEAR.',
  heroCtaText: 'Explore Latest Drop',
  heroCtaUrl: '#latest-drop',
};

function shouldPreferStillHero() {
  if (typeof window === 'undefined') return false;

  const connection = (navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
  }).connection;

  return (
    connection?.saveData === true ||
    connection?.effectiveType === 'slow-2g' ||
    connection?.effectiveType === '2g'
  );
}

export function Hero({
  products = [],
  onOpenProduct,
  previewContent,
  previewVideo,
  previewPoster,
}: {
  products?: Product[];
  onOpenProduct?: (product: Product) => void;
  previewContent?: Partial<typeof defaultHeroCopy>;
  previewVideo?: string | null;
  previewPoster?: string | null;
}) {
  const shouldReduceMotion = useReducedMotion();
  const { assets, hero } = useWebsiteAssets();
  const copy = { ...defaultHeroCopy, ...hero, ...previewContent };
  const heroVideo = previewVideo === undefined ? assets.heroVideo : previewVideo;
  const heroPoster = previewPoster === undefined ? assets.heroPoster : previewPoster;
  const [videoFailed, setVideoFailed] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const [saleFailed, setSaleFailed] = useState(false);
  const [preferStillHero, setPreferStillHero] = useState(shouldPreferStillHero);
  const mouseX = useMotionValue(0);
  const mouseY = useMotionValue(0);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    setVideoFailed(false);
    setVideoReady(false);
  }, [heroVideo]);
  useEffect(() => setPosterFailed(false), [heroPoster]);
  useEffect(() => setSaleFailed(false), [assets.sale]);

  const showVideo = Boolean(heroVideo) && !videoFailed && !shouldReduceMotion && !preferStillHero;
  const showPoster = Boolean(heroPoster) && !posterFailed;

  useEffect(() => {
    if (!showVideo) return undefined;

    const video = videoRef.current;
    if (!video) return undefined;

    let active = true;
    const attemptPlayback = () => {
      // iOS Safari requires the element to be muted before play() is called.
      video.muted = true;
      video.defaultMuted = true;
      const playback = video.play();
      if (playback) {
        playback
          .then(() => {
            if (active) setVideoReady(true);
          })
          .catch(() => {
            if (active) setVideoFailed(true);
          });
      }
    };

    if (video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) attemptPlayback();
    else video.addEventListener('canplay', attemptPlayback, { once: true });

    return () => {
      active = false;
      video.removeEventListener('canplay', attemptPlayback);
    };
  }, [showVideo, heroVideo]);

  const heroProducts = (products ?? [])
    .filter((p) => p.hero?.toLowerCase() === 'yes')
    .slice(0, 2);

  const handleMouseMove = (event: MouseEvent<HTMLElement>) => {
    if (shouldReduceMotion) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - rect.left - rect.width / 2) / 18;
    const y = (event.clientY - rect.top - rect.height / 2) / 18;
    mouseX.set(x);
    mouseY.set(y);
  };

  const handleMouseLeave = () => {
    mouseX.set(0);
    mouseY.set(0);
  };

  return (
    <section
      id="hero"
      className="relative z-[1] flex min-h-svh items-center overflow-hidden bg-black px-5 pb-16 pt-28 text-white sm:px-8 sm:pb-20 sm:pt-32 lg:px-12"
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
    >
      <div className="absolute inset-0 z-0">
        {showPoster && (
          <img
            src={heroPoster || undefined}
            alt="VARATAAA editorial campaign"
            className="absolute inset-0 h-full w-full object-cover"
            loading="eager"
            onError={() => setPosterFailed(true)}
          />
        )}
        {showVideo && (
          <video
            ref={videoRef}
            className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${videoReady || !showPoster ? 'opacity-100' : 'opacity-0'}`}
            autoPlay
            muted
            loop
            playsInline
            preload="metadata"
            poster={heroPoster || undefined}
            aria-hidden="true"
            onPlaying={() => setVideoReady(true)}
            onError={() => setVideoFailed(true)}
          >
            <source src={heroVideo || undefined} type="video/mp4" />
          </video>
        )}
        <div className="absolute inset-0 bg-black/65" />
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_20%_20%,rgba(255,255,255,0.22),transparent_28%),linear-gradient(90deg,rgba(0,0,0,0.25),rgba(0,0,0,0.78))]" />
      </div>

      {/* Blinking Sale Badges (Blue Boxes) */}
      {heroProducts.length > 0 && assets.sale && !saleFailed && (
        <>
          {/* Centered on mobile, left-aligned on sm+ */}
          <div className="absolute top-28 left-1/2 -translate-x-1/2 sm:left-8 sm:translate-x-0 lg:left-12 z-[2]">
            <motion.img
              src={assets.sale}
              alt="Sale"
              className="h-20 w-20 sm:h-20 sm:w-20 lg:h-24 lg:w-24 object-contain"
              onError={() => setSaleFailed(true)}
              animate={shouldReduceMotion ? undefined : { opacity: [1, 0.15, 1] }}
              transition={{ duration: 1.5, repeat: Infinity, ease: 'easeInOut' }}
            />
          </div>

          {/* Hidden on mobile, right-aligned on sm+ */}
          <div className="absolute top-28 right-5 sm:right-8 lg:right-12 z-[2] hidden sm:block">
            <motion.img
              src={assets.sale}
              alt="Sale"
              className="h-20 w-20 sm:h-20 sm:w-20 lg:h-24 lg:w-24 object-contain"
              onError={() => setSaleFailed(true)}
              animate={shouldReduceMotion ? undefined : { opacity: [1, 0.15, 1] }}
              transition={{ duration: 1.5, repeat: Infinity, ease: 'easeInOut' }}
            />
          </div>
        </>
      )}

      {/* Bottom-Left Hero Product Slot (Green Box) */}
      {heroProducts[0] && (
        <div className="absolute bottom-10 left-5 sm:left-8 lg:left-12 z-[2] max-w-[150px] sm:max-w-[200px]">
          <button
            type="button"
           
            onClick={() => onOpenProduct?.(heroProducts[0])}
            className="group relative flex flex-col overflow-hidden text-left bg-black/45 backdrop-blur-md border border-white/10 p-2 sm:p-3 transition hover:border-white/30 hover:bg-black/60 shadow-[0_8px_32px_rgba(0,0,0,0.3)]"
          >
            <div className="aspect-[3/4] w-full overflow-hidden bg-metal-dark mb-2">
              <img
                src={heroProducts[0].image}
                alt={heroProducts[0].alt}
                className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                loading="lazy"
              />
            </div>
            <h4 className="truncate text-xs font-semibold uppercase tracking-[0.05em] text-white">
              {heroProducts[0].name}
            </h4>
          </button>
        </div>
      )}

      {/* Bottom-Right Hero Product Slot (Green Box) */}
      {heroProducts[1] && (
        <div className="absolute bottom-10 right-5 sm:right-8 lg:right-12 z-[2] max-w-[150px] sm:max-w-[200px]">
          <button
            type="button"
           
            onClick={() => onOpenProduct?.(heroProducts[1])}
            className="group relative flex flex-col overflow-hidden text-left bg-black/45 backdrop-blur-md border border-white/10 p-2 sm:p-3 transition hover:border-white/30 hover:bg-black/60 shadow-[0_8px_32px_rgba(0,0,0,0.3)]"
          >
            <div className="aspect-[3/4] w-full overflow-hidden bg-metal-dark mb-2">
              <img
                src={heroProducts[1].image}
                alt={heroProducts[1].alt}
                className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                loading="lazy"
              />
            </div>
            <h4 className="truncate text-xs font-semibold uppercase tracking-[0.05em] text-white">
              {heroProducts[1].name}
            </h4>
          </button>
        </div>
      )}

      <div className="relative z-[1] mx-auto flex w-full max-w-shell flex-col items-center justify-center text-center">
        <motion.div
          initial={{ opacity: 0, y: 36 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.9, ease: [0.16, 1, 0.3, 1] }}
          className="flex flex-col items-center pt-4"
        >
          <div className="mb-6 flex items-center justify-center gap-3 text-xs font-semibold uppercase tracking-[0.2em] text-metal-mid">
            <span className="h-px w-10 bg-metal-mid" />
            {copy.heroLabel}
            <span className="h-px w-10 bg-metal-mid" />
          </div>
          
          <h1 className="mb-8 font-display text-5xl font-extrabold leading-[0.95] tracking-normal text-[#ff2b2b] sm:text-7xl lg:text-8xl xl:text-[7.5rem]">
            {copy.heroHeadline}
          </h1>
          <p className="mb-10 max-w-[600px] text-base font-light leading-7 text-metal-light sm:text-lg">
            {copy.heroDescription}
          </p>
          <MagneticAnchor
            href={copy.heroCtaUrl}
            onClick={(event) => {
              if (copy.heroCtaUrl.startsWith('#')) {
                event.preventDefault();
                scrollToHash(copy.heroCtaUrl);
              }
            }}
            className={`liquid-metal metal-sheen min-h-14 items-center gap-4 bg-white px-8 py-4 text-sm font-semibold uppercase tracking-[0.05em] text-black shadow-none transition-shadow duration-300 hover:shadow-metal sm:px-10 ${
              heroProducts.length > 0 ? 'hidden sm:inline-flex' : 'inline-flex'
            }`}
          >
            {copy.heroCtaText}
            <ArrowRight size={20} strokeWidth={2} />
          </MagneticAnchor>
        </motion.div>
      </div>
    </section>
  );
}
