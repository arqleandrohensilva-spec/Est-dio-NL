import React from 'react';
import { Trash2, ArrowUpRight, Film } from 'lucide-react';
import type { MeetingProject } from '../types';
import { formatDurationLabel, summarizeProjectMetrics } from '../utils/meetingMath';

interface MeetingsLibraryViewProps {
  projects: MeetingProject[];
  activeProjectId: string;
  onSelectProject: (projectId: string) => void;
  onDeleteProject: (projectId: string) => void;
  onOpenNewMeeting: () => void;
}

export const MeetingsLibraryView: React.FC<MeetingsLibraryViewProps> = ({
  projects,
  activeProjectId,
  onSelectProject,
  onDeleteProject,
  onOpenNewMeeting,
}) => {
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#141413]">
            Biblioteca de reuniões
          </h1>
          <p className="text-sm text-[#5E5E59] mt-0.5">
            {projects.length}{' '}
            {projects.length === 1
              ? 'gravação analisada salva neste navegador.'
              : 'gravações analisadas salvas neste navegador.'}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {projects.map((proj) => {
          const metrics = summarizeProjectMetrics(proj);
          const isActive = proj.id === activeProjectId;
          return (
            <article
              key={proj.id}
              className={`bg-white border rounded-xl overflow-hidden flex flex-col transition-colors ${
                isActive ? 'border-[#141413]' : 'border-[#E4E4E0]'
              }`}
            >
              <div className="aspect-[16/9] bg-[#1D1D1B] relative overflow-hidden">
                {proj.posterUrl ? (
                  <img
                    src={proj.posterUrl}
                    alt={proj.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center bg-gradient-to-br from-[#232320] to-[#141413] text-neutral-300">
                    <Film className="w-7 h-7 mb-2 text-neutral-500" />
                    <span className="text-xs font-mono tabular-nums text-neutral-400">
                      {formatDurationLabel(proj.durationSec)}
                    </span>
                  </div>
                )}
              </div>

              <div className="p-5 flex-1 flex flex-col">
                <div className="flex items-center gap-2 text-xs text-[#6B6B65] mb-1.5">
                  <span className="font-mono tabular-nums">
                    {formatDurationLabel(proj.durationSec)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{metrics.totalReels} Reels</span>
                  {proj.isSample && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>Exemplo</span>
                    </>
                  )}
                </div>

                <h2 className="text-base font-semibold text-[#141413] leading-snug">
                  {proj.title}
                </h2>
                <p className="text-xs text-[#5E5E59] mt-2 line-clamp-3 leading-relaxed">
                  {proj.summary}
                </p>

                <div className="mt-auto pt-5 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onSelectProject(proj.id)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-[#141413] text-white hover:bg-[#2A2A27] transition-colors whitespace-nowrap"
                  >
                    <span>{isActive ? 'Abrir Estúdio' : 'Selecionar reunião'}</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>

                  {projects.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onDeleteProject(proj.id)}
                      aria-label={`Remover reunião ${proj.title}`}
                      className="p-2 text-[#74746E] hover:text-[#B42318] hover:bg-[#FEF3F2] rounded-lg transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
};
