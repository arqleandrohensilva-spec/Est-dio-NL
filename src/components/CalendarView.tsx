import React from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { MeetingProject, ReelClip, ReelObjective } from '../types';
import { OBJECTIVE_LABELS, STATUS_LABELS, WEEK_DAYS } from '../types';
import { formatDurationLabel } from '../utils/meetingMath';

interface CalendarViewProps {
  project: MeetingProject;
  onUpdateReel: (reelId: string, patch: Partial<ReelClip>) => void;
  onOpenInStudio: (reelId: string) => void;
}

export const CalendarView: React.FC<CalendarViewProps> = ({
  project,
  onUpdateReel,
  onOpenInStudio,
}) => {
  const countsByObjective = project.reels.reduce<Record<string, number>>((acc, r) => {
    acc[r.objective] = (acc[r.objective] || 0) + 1;
    return acc;
  }, {});

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#141413]">
            Calendário de postagens
          </h1>
          <p className="text-sm text-[#5E5E59] mt-0.5">
            Distribua os Reels de {project.title} ao longo da semana no Instagram.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-[#5E5E59] pt-2 border-t border-[#E8E8E2]">
          {(Object.keys(countsByObjective) as ReelObjective[]).map((obj) => (
            <span key={obj} className="tabular-nums whitespace-nowrap">
              {OBJECTIVE_LABELS[obj]}:{' '}
              <strong className="text-[#141413] font-semibold">
                {countsByObjective[obj]}
              </strong>
            </span>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-7 gap-3">
        {WEEK_DAYS.map((day) => {
          const dayReels = project.reels
            .filter((r) => r.scheduledDay === day)
            .sort((a, b) => a.scheduledTime.localeCompare(b.scheduledTime));

          return (
            <div
              key={day}
              className="bg-white border border-[#E4E4E0] rounded-xl p-3.5 flex flex-col min-h-[240px]"
            >
              <div className="flex items-center justify-between pb-2.5 mb-3 border-b border-[#EFEFEB]">
                <span className="text-sm font-semibold text-[#141413]">{day}</span>
                <span className="font-mono text-[11px] tabular-nums text-[#74746E]">
                  {dayReels.length} {dayReels.length === 1 ? 'post' : 'posts'}
                </span>
              </div>

              {dayReels.length === 0 ? (
                <p className="text-xs text-[#8E8E87] my-auto text-center py-6">
                  Dia livre
                </p>
              ) : (
                <div className="space-y-3">
                  {dayReels.map((reel) => (
                    <div
                      key={reel.id}
                      className="rounded-lg bg-[#FAFAF8] border border-[#E8E8E2] p-2.5 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-1 text-[11px] text-[#6B6B65]">
                        <span className="font-mono tabular-nums text-[#D9381E] font-medium">
                          {reel.scheduledTime}
                        </span>
                        <span>{STATUS_LABELS[reel.status]}</span>
                      </div>

                      <button
                        type="button"
                        onClick={() => onOpenInStudio(reel.id)}
                        className="text-left group w-full"
                      >
                        <p className="text-xs font-semibold text-[#141413] leading-snug group-hover:text-[#D9381E] transition-colors">
                          {reel.title}
                        </p>
                        <p className="text-[11px] text-[#6B6B65] mt-1">
                          {OBJECTIVE_LABELS[reel.objective]} ·{' '}
                          <span className="font-mono tabular-nums">
                            {formatDurationLabel(reel.endSec - reel.startSec)}
                          </span>
                        </p>
                      </button>

                      <div className="pt-1 flex items-center gap-1.5">
                        <select
                          aria-label={`Mover ${reel.title} para outro dia`}
                          value={reel.scheduledDay}
                          onChange={(e) =>
                            onUpdateReel(reel.id, {
                              scheduledDay: e.target.value,
                              recommendedSlot: `${e.target.value} · ${reel.scheduledTime}`,
                            })
                          }
                          className="flex-1 text-[11px] bg-white border border-[#DFDFD8] rounded px-1.5 py-1 text-[#3F3F3B]"
                        >
                          {WEEK_DAYS.map((d) => (
                            <option key={d} value={d}>
                              {d}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() => onOpenInStudio(reel.id)}
                          aria-label={`Abrir ${reel.title} no Estúdio`}
                          className="p-1 text-[#5E5E59] hover:text-[#141413] rounded"
                        >
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
