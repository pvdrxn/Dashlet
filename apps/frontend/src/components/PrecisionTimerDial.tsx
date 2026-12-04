import { FiPause, FiPlay, FiRotateCcw, FiSkipForward } from 'react-icons/fi';
import { RollingNumber } from './RollingNumber';

export interface PrecisionTimerDialProps {
  progressPct: number;
  timeText: string;
  phase: 'work' | 'break';
  state: 'idle' | 'running' | 'paused' | 'break';
  onToggle: () => void;
  onReset: () => void;
  onSkip?: () => void;
  size?: number;
  stopwatchMode?: boolean;
}

const TOTAL_TICKS = 100;
const START_ANGLE_DEG = -225;
const SWEEP_ANGLE_DEG = 270;
const CX = 90;
const CY = 90;
const R_OUTER = 82;

function polarPoint(deg: number, radius: number) {
  const rad = (deg * Math.PI) / 180;
  return {
    x: CX + Math.cos(rad) * radius,
    y: CY + Math.sin(rad) * radius,
  };
}

export function PrecisionTimerDial({
  progressPct,
  timeText,
  phase,
  state,
  onToggle,
  onReset,
  onSkip,
  size = 204,
  stopwatchMode = false,
}: PrecisionTimerDialProps) {
  const clampedPct = Math.min(100, Math.max(0, Number.isFinite(progressPct) ? progressPct : 0));
  const isRunning = state === 'running';
  const isBreak = phase === 'break';
  const effectivePct = stopwatchMode ? 100 : clampedPct;

  const filledTicks = stopwatchMode
    ? TOTAL_TICKS - 1
    : clampedPct <= 0
      ? -1
      : Math.floor((clampedPct / 100) * (TOTAL_TICKS - 1));

  const needleDeg = START_ANGLE_DEG + (clampedPct / 100) * SWEEP_ANGLE_DEG;
  const needleStart = polarPoint(needleDeg, 65);
  const needleEnd = polarPoint(needleDeg, 85);

  const lastColonIdx = timeText.lastIndexOf(':');
  const hasColon = lastColonIdx !== -1;
  const prefix = hasColon ? timeText.slice(0, lastColonIdx) : timeText;
  const seconds = hasColon ? timeText.slice(lastColonIdx + 1) : '';

  const toggleBtnClass = isRunning
    ? 'text-[#A1A1AA] hover:text-[#EDEDED]'
    : isBreak
      ? 'text-[#EDEDED]/85 hover:text-[#EDEDED] [filter:drop-shadow(0_0_2px_rgba(237,237,237,0.45))_drop-shadow(0_0_5px_rgba(237,237,237,0.2))]'
      : 'text-[#FFC20D] hover:text-[#E6AD05] [filter:drop-shadow(0_0_2px_rgba(255,216,102,0.55))_drop-shadow(0_0_5px_rgba(255,194,13,0.28))]';

  return (
    <div
      className="relative mx-auto flex items-center justify-center select-none"
      style={{ width: size, height: size }}
    >
      <svg
        viewBox="0 0 180 180"
        width={size}
        height={size}
        className={`overflow-visible ${stopwatchMode && isRunning ? 'animate-dial-breathing' : ''}`}
        role="progressbar"
        aria-label="Progreso del temporizador"
        aria-valuenow={Math.round(effectivePct)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        {Array.from({ length: TOTAL_TICKS }, (_, idx) => {
          const angleDeg = START_ANGLE_DEG + (idx / (TOTAL_TICKS - 1)) * SWEEP_ANGLE_DEG;
          const isMajor = idx % 9 === 0;
          const rInner = isMajor ? 69 : 74;
          const p1 = polarPoint(angleDeg, rInner);
          const p2 = polarPoint(angleDeg, R_OUTER);

          const isFilled = idx <= filledTicks;
          let stroke = '#2E2E33';
          let strokeOpacity = 1;

          if (isFilled) {
            if (stopwatchMode) {
              stroke = isRunning ? '#FFC20D' : '#EDEDED';
              strokeOpacity = isRunning ? 1 : 0.35;
            } else if (isBreak) {
              stroke = '#EDEDED';
              strokeOpacity = isRunning ? 0.85 : 0.45;
            } else {
              stroke = isRunning ? '#FFC20D' : '#EDEDED';
              strokeOpacity = isRunning ? 0.95 : 0.45;
            }
          }

          return (
            <line
              key={idx}
              x1={p1.x}
              y1={p1.y}
              x2={p2.x}
              y2={p2.y}
              stroke={stroke}
              strokeOpacity={strokeOpacity}
              strokeWidth={1.5}
              strokeLinecap="round"
            />
          );
        })}

        {!stopwatchMode && (clampedPct > 0 || isRunning) && (
          <line
            x1={needleStart.x}
            y1={needleStart.y}
            x2={needleEnd.x}
            y2={needleEnd.y}
            stroke={!isBreak && isRunning ? '#FFD866' : '#EDEDED'}
            strokeOpacity={isRunning ? 1 : 0.75}
            strokeWidth={2}
            strokeLinecap="round"
            style={{
              filter:
                !isBreak && isRunning
                  ? 'drop-shadow(0 0 2px rgba(255, 216, 102, 0.55)) drop-shadow(0 0 5px rgba(255, 194, 13, 0.28))'
                  : 'drop-shadow(0 0 2px rgba(237, 237, 237, 0.45)) drop-shadow(0 0 5px rgba(237, 237, 237, 0.2))',
            }}
          />
        )}
      </svg>

      {/* Lectura central de reloj */}
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center pb-2">
        <div
          className={`inline-flex items-center font-mono font-bold tracking-tighter tabular-nums text-[#EDEDED] leading-none ${
            stopwatchMode ? 'text-[36px]' : 'text-[44px]'
          }`}
        >
          {hasColon ? (
            <>
              <RollingNumber value={prefix} />
              <span className="text-[#EDEDED]/45">:</span>
              <span>{seconds}</span>
            </>
          ) : (
            <RollingNumber value={timeText} />
          )}
        </div>
      </div>

      {/* Controles encajados en la abertura inferior del arco */}
      <div
        className={`absolute bottom-0 left-1/2 -translate-x-1/2 flex items-center ${
          onSkip ? 'gap-0.5' : 'gap-2'
        }`}
      >
        <button
          type="button"
          onClick={onReset}
          title="Reiniciar"
          aria-label="Reiniciar"
          className="flex h-12 w-10 items-center justify-center bg-transparent text-[#A1A1AA] hover:text-[#EDEDED] active:scale-[0.94] transition-all duration-100 cursor-pointer"
        >
          <FiRotateCcw size={29} />
        </button>
        <button
          type="button"
          onClick={onToggle}
          title={isRunning ? 'Pausar' : 'Iniciar'}
          aria-label={isRunning ? 'Pausar' : 'Iniciar'}
          className={`flex h-12 w-10 items-center justify-center bg-transparent active:scale-[0.94] transition-all duration-100 cursor-pointer ${toggleBtnClass}`}
        >
          {isRunning ? (
            <FiPause size={33} />
          ) : (
            <FiPlay size={33} className="translate-x-[1px]" />
          )}
        </button>
        {onSkip && (
          <button
            type="button"
            onClick={onSkip}
            title={isBreak ? 'Saltar a foco' : 'Saltar a descanso'}
            aria-label={isBreak ? 'Saltar a foco' : 'Saltar a descanso'}
            className="flex h-12 w-10 items-center justify-center bg-transparent text-[#A1A1AA] hover:text-[#EDEDED] active:scale-[0.94] transition-all duration-100 cursor-pointer"
          >
            <FiSkipForward size={29} />
          </button>
        )}
      </div>
    </div>
  );
}
