import React from 'react';
import type { ReelClip } from '../types';
import { OBJECTIVE_LABELS } from '../types';
import { computeTimelineBounds, formatDurationLabel, formatTimecode } from '../utils/meetingMath';

interface MeetingTimelineProps {
  durationSec: number;
  reels: ReelClip[];
  activeReelId: string;
  onSelectReel: (reelId: string) => void;
}

export const MeetingTimeline: React.FC<MeetingTimelineProps> = ({
  durationSec,
  reels,
  activeReelId,
  onSelectReel,
}) => {
  const safeDuration = Math.max(60, durationSec);
  const tickCount = 5;
  const ticks = Array.from({ length: tickCount }, (_, i) =>
    Math.round((safeDuration * i) / (tickCount - 1))
  );

  const activeReel = reels.find((r) => r.id === activeReelId) || reels[0];

  return (
    <section
      aria-label="Linha do tempo completa da reunião"
      className="bg-white border border-[#E4E4E0] rounded-xl p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#5E5E59]">
          <span className="font-semibold text-[#141413] whitespace-nowrap">
            Linha do tempo da reunião
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums whitespace-nowrap">
            {formatDurationLabel(safeDuration)}
          </span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums whitespace-nowrap">
            {reels.length} destaques
          </span>
        </div>
        {activeReel && (
          <div className="text-xs text-[#5E5E59] flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span>Selecionado:</span>
            <span className="font-medium text-[#141413] whitespace-nowrap">
              #{activeReel.order} {OBJECTIVE_LABELS[activeReel.objective]}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums text-[#D9381E] whitespace-nowrap">
              {formatTimecode(activeReel.startSec)} – {formatTimecode(activeReel.endSec)}
            </span>
          </div>
        )}
      </div>

      {/* Track */}
      <div className="relative h-14 bg-[#F3F3EF] rounded-lg border border-[#E6E6E1] overflow-hidden">
        {/* Subtle vertical grid guides */}
        {ticks.slice(1, -1).map((tick) => {
          const pct = (tick / safeDuration) * 100;
          return (
            <div
              key={tick}
              aria-hidden="true"
              className="absolute inset-y-0 w-px bg-[#E3E3DC]"
              style={{ left: `${pct}%` }}
            />
          );
        })}

        {/* Quiet audio-like contour bars using CSS rhythm (purely decorative background texture) */}
        <div
          aria-hidden="true"
          className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-6 flex items-center justify-between px-2 gap-[3px] opacity-35"
        >
          {Array.from({ length: 72 }, (_, idx) => {
            const h = 24 + ((idx * 37) % 62);
            return (
              <span
                key={idx}
                className="flex-1 rounded-full bg-[#B5B5AD]"
                style={{ height: `${h}%` }}
              />
            );
          })}
        </div>

        {/* Highlight clip segments */}
        {reels.map((reel) => {
          const { leftPct, widthPct } = computeTimelineBounds(
            reel.startSec,
            reel.endSec,
            safeDuration
          );
          const isActive = reel.id === activeReelId;
          return (
            <button
              key={reel.id}
              type="button"
              onClick={() => onSelectReel(reel.id)}
              title={`${reel.title} (${formatTimecode(reel.startSec)} – ${formatTimecode(reel.endSec)})`}
              aria-label={`Selecionar corte ${reel.order}: ${reel.title}`}
              aria-pressed={isActive}
              className={`absolute inset-y-1.5 min-w-[22px] rounded-md transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#D9381E] flex items-center justify-center ${
                isActive
                  ? 'bg-[#D9381E] text-white z-20 ring-2 ring-white/90'
                  : 'bg-[#141413]/75 hover:bg-[#141413] text-white z-10'
              }`}
              style={{
                left: `${leftPct}%`,
                width: `${Math.max(widthPct, 2.6)}%`,
              }}
            >
              <span className="font-mono text-[10px] font-semibold tabular-nums leading-none">
                {reel.order}
              </span>
            </button>
          );
        })}
      </div>

      {/* Timecode ruler */}
      <div className="mt-2 flex items-center justify-between font-mono text-[11px] tabular-nums text-[#74746E]">
        {ticks.map((tick, idx) => (
          <span key={`${tick}-${idx}`}>{formatTimecode(tick)}</span>
        ))}
      </div>
    </section>
  );
};
