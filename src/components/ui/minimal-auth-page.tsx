import { ChevronLeftIcon, Grid2x2PlusIcon, MailIcon } from 'lucide-react';
import type { ComponentProps } from 'react';
import { BrandLogo } from '../BrandLogo';
import { policyPagePath } from '../../utils/sitePaths';
import { Button } from './button';
import { Particles } from './particles';

type MinimalAuthPageProps = {
  busy?: boolean;
  error?: string;
  onEmail: () => void;
  onGoogle: () => void;
};

export function MinimalAuthPage({ busy = false, error, onEmail, onGoogle }: MinimalAuthPageProps) {
  return (
    <div className="relative min-h-screen w-full overflow-hidden bg-metal-white text-metal-black">
      <Particles quantity={120} ease={20} className="absolute inset-0" />
      <div aria-hidden className="absolute inset-0 -z-10 bg-[radial-gradient(circle_at_55%_31%,var(--mid-gray),transparent_52%)] opacity-40" />
      <div className="relative mx-auto flex min-h-screen max-w-shell flex-col justify-center px-4">
        <Button variant="ghost" className="absolute left-4 top-4 active:translate-y-px focus-visible:outline focus-visible:outline-2 focus-visible:outline-black disabled:opacity-50" asChild>
          <a href="#hero"><ChevronLeftIcon aria-hidden="true" className="me-1 size-4" />Home</a>
        </Button>
        <div className="mx-auto w-full max-w-sm space-y-4">
          <div className="flex items-center gap-2">
            <BrandLogo
              containerClassName="h-12 w-[140px]"
              imageClassName="h-full w-full object-contain object-left"
              fallbackClassName="flex h-full w-full items-center font-display text-4xl font-semibold tracking-wide text-metal-black"
            />
          </div>
          <div className="flex flex-col space-y-1">
            <h1 className="font-display text-2xl font-bold tracking-wide">Sign in or join now</h1>
            <p className="text-base text-metal-text">Use a connected account to continue.</p>
          </div>
          <div className="space-y-2">
            <Button type="button" size="lg" disabled={busy} onClick={onGoogle} className="w-full active:translate-y-px focus-visible:outline focus-visible:outline-2 focus-visible:outline-black disabled:opacity-50"><GoogleIcon aria-hidden="true" className="me-2 size-4" />Continue with Google</Button>
          </div>
          {error && <p role="alert" className="text-sm text-metal-dark">{error}</p>}
          <p className="mt-8 text-sm text-metal-text">By continuing, you agree to our <a href={policyPagePath('terms-and-conditions')} className="underline underline-offset-4 hover:text-metal-black">Terms of Service</a> and <a href={policyPagePath('privacy-policy')} className="underline underline-offset-4 hover:text-metal-black">Privacy Policy</a>.</p>
        </div>
      </div>
    </div>
  );
}

const GoogleIcon = (props: ComponentProps<'svg'>) => (
  <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" {...props}><path d="M12.479 14.265v-3.279h11.049c.108.571.164 1.247.164 1.979 0 2.46-.672 5.502-2.84 7.669C18.744 22.829 16.051 24 12.483 24 5.869 24 .308 18.613.308 12S5.869 0 12.483 0c3.659 0 6.265 1.436 8.223 3.307L18.392 5.62c-1.404-1.317-3.307-2.341-5.913-2.341C7.65 3.279 3.873 7.171 3.873 12s3.777 8.721 8.606 8.721c3.132 0 4.916-1.258 6.059-2.401.927-.927 1.537-2.251 1.777-4.059l-7.836.004Z" /></svg>
);
