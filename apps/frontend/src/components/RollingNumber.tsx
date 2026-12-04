import { useEffect, useState } from 'react';

export interface RollingNumberProps {
  value: number | string;
  className?: string;
  durationMs?: number;
}

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;

function RollingDigit({ digit, durationMs }: { digit: number; durationMs: number }) {
  const [canAnimate, setCanAnimate] = useState(false);

  useEffect(() => {
    const rafId = requestAnimationFrame(() => {
      setCanAnimate(true);
    });
    return () => cancelAnimationFrame(rafId);
  }, []);

  return (
    <span
      aria-hidden="true"
      className="inline-flex h-[1.5em] -my-[0.25em] px-[0.06em] -mx-[0.06em] items-start overflow-hidden leading-none"
      style={{
        maskImage:
          'linear-gradient(to bottom, transparent 0%, black 14%, black 86%, transparent 100%)',
        WebkitMaskImage:
          'linear-gradient(to bottom, transparent 0%, black 14%, black 86%, transparent 100%)',
      }}
    >
      <span
        className="flex flex-col shrink-0 leading-none"
        style={{
          transform: `translateY(-${digit * 10}%)`,
          transition: canAnimate
            ? `transform ${durationMs}ms cubic-bezier(0.2, 0.8, 0.4, 1)`
            : 'none',
        }}
      >
        {DIGITS.map((d) => (
          <span
            key={d}
            className="flex h-[1.5em] shrink-0 items-center justify-center leading-none"
          >
            {d}
          </span>
        ))}
      </span>
    </span>
  );
}

/**
 * Renderiza números o cadenas numéricas con animación vertical tipo odómetro
 * por cada dígito (0-9) y caracteres no numéricos estáticos.
 */
export function RollingNumber({
  value,
  className = '',
  durationMs = 240,
}: RollingNumberProps) {
  const text = String(value);
  const chars = Array.from(text);

  return (
    <span className={`inline-flex items-center tabular-nums leading-none ${className}`}>
      <span className="sr-only">{text}</span>
      {chars.map((char, idx) => {
        const posKey = `pos-${chars.length - 1 - idx}`;
        if (char >= '0' && char <= '9') {
          return <RollingDigit key={posKey} digit={Number(char)} durationMs={durationMs} />;
        }
        return (
          <span key={posKey} aria-hidden="true" className="leading-none whitespace-pre">
            {char}
          </span>
        );
      })}
    </span>
  );
}
