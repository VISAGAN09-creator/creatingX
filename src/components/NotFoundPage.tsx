import { ArrowLeft, ArrowUpRight } from 'lucide-react';
import { Button } from './ui/button';

export function NotFoundPage() {
  return (
    <main className="relative z-[1] grid min-h-screen min-h-dvh place-items-center bg-white px-5 py-10 text-black sm:px-8">
      <section className="w-full max-w-3xl" aria-labelledby="not-found-title">
        <a href="/varataaa/#hero" className="inline-block text-sm font-bold tracking-[0.24em]">VARATAAA</a>
        <div className="mt-8 border-y border-metal-mid py-8 sm:mt-12 sm:py-12">
          <p className="text-[clamp(6rem,25vw,15rem)] font-display font-bold leading-[0.8] tracking-[-0.09em] text-metal-off" aria-hidden="true">404</p>
          <h1 id="not-found-title" className="mt-8 font-display text-xl font-bold tracking-[0.08em] sm:text-2xl">
            404 – PAGE NOT FOUND
          </h1>
          <p className="mt-4 max-w-lg text-sm leading-6 text-metal-dark sm:text-base sm:leading-7">
            The page you're looking for doesn't exist or may have been moved.
          </p>
          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <Button asChild size="lg" className="gap-2">
              <a href="/varataaa/#hero">Back to Home <ArrowUpRight size={16} aria-hidden="true" /></a>
            </Button>
            <Button type="button" variant="outline" size="lg" className="gap-2" onClick={() => window.history.back()}>
              <ArrowLeft size={16} aria-hidden="true" /> Go back
            </Button>
          </div>
        </div>
        <p className="mt-5 text-xs uppercase tracking-[0.18em] text-metal-text">Find your way back to the collection.</p>
      </section>
    </main>
  );
}
