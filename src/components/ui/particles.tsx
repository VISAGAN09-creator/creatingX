import { useEffect, useRef } from 'react';
import { cn } from '../../lib/utils';

type Particle = { x: number; y: number; dx: number; dy: number; size: number; alpha: number };

type ParticlesProps = {
  className?: string;
  quantity?: number;
  ease?: number;
  color?: string;
};

function rgb(value: string) {
  const hex = value.replace('#', '');
  const number = Number.parseInt(hex.length === 3 ? hex.split('').map((part) => part + part).join('') : hex, 16);
  return [(number >> 16) & 255, (number >> 8) & 255, number & 255];
}

export function Particles({ className, quantity = 120, ease = 20, color }: ParticlesProps) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext('2d');
    if (!element || !context || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const dots: Particle[] = [];
    const [red, green, blue] = rgb(color || getComputedStyle(document.documentElement).getPropertyValue('--text-gray').trim());
    let frame = 0;
    const resize = () => {
      const rect = element.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      element.width = rect.width * ratio;
      element.height = rect.height * ratio;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      dots.length = 0;
      for (let index = 0; index < quantity; index += 1) dots.push({ x: Math.random() * rect.width, y: Math.random() * rect.height, dx: (Math.random() - 0.5) / ease, dy: (Math.random() - 0.5) / ease, size: Math.random() + 0.5, alpha: Math.random() * 0.5 + 0.1 });
    };
    const draw = () => {
      const rect = element.getBoundingClientRect();
      context.clearRect(0, 0, rect.width, rect.height);
      dots.forEach((dot) => {
        dot.x = (dot.x + dot.dx + rect.width) % rect.width;
        dot.y = (dot.y + dot.dy + rect.height) % rect.height;
        context.fillStyle = `rgba(${red}, ${green}, ${blue}, ${dot.alpha})`;
        context.beginPath(); context.arc(dot.x, dot.y, dot.size, 0, Math.PI * 2); context.fill();
      });
      frame = window.requestAnimationFrame(draw);
    };
    resize(); draw(); window.addEventListener('resize', resize);
    return () => { window.cancelAnimationFrame(frame); window.removeEventListener('resize', resize); };
  }, [color, ease, quantity]);

  return <div aria-hidden="true" className={cn('pointer-events-none', className)}><canvas ref={canvas} className="size-full" /></div>;
}
