import React, { useState } from 'react';
import { Search, Copy, Check, FileText, ArrowUpRight } from 'lucide-react';
import type { MeetingProject, ReelClip, ReelObjective, ReelStatus } from '../types';
import { OBJECTIVE_LABELS, STATUS_LABELS } from '../types';
import {
  buildSrtFromReel,
  filterReels,
  formatDurationLabel,
  formatInstagramCaption,
  formatTimecode,
  sanitizeFileSlug,
} from '../utils/meetingMath';
import { triggerTextDownload } from '../utils/canvasExporter';

interface ReelsLibraryViewProps {
  project: MeetingProject;
  onOpenInStudio: (reelId: string) => void;
  onUpdateReel: (reelId: string, patch: Partial<ReelClip>) => void;
}

export const ReelsLibraryView: React.FC<ReelsLibraryViewProps> = ({
  project,
  onOpenInStudio,
  onUpdateReel,
}) => {
  const [objective, setObjective] = useState<ReelObjective | 'todos'>('todos');
  const [status, setStatus] = useState<ReelStatus | 'todos'>('todos');
  const [query, setQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const filtered = filterReels(project.reels, { objective, status, query });

  const handleCopy = async (reel: ReelClip) => {
    try {
      await navigator.clipboard.writeText(formatInstagramCaption(reel));
      setCopiedId(reel.id);
      setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#141413]">
            Reels extraídos
          </h1>
          <p className="text-sm text-[#5E5E59] mt-0.5">
            {project.reels.length} cortes de {project.title} · {filtered.length} exibidos
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 sm:flex-none sm:w-72">
            <Search className="w-4 h-4 text-[#74746E] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar título ou hashtag"
              aria-label="Buscar Reels"
              className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-[#E0E0D9] rounded-lg text-[#141413] focus:outline-none focus:ring-2 focus:ring-[#141413]/15"
            />
          </div>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value as ReelStatus | 'todos')}
            aria-label="Filtrar por status"
            className="text-sm bg-white border border-[#E0E0D9] rounded-lg px-3 py-2 text-[#141413]"
          >
            <option value="todos">Todos os status</option>
            {(Object.keys(STATUS_LABELS) as ReelStatus[]).map((st) => (
              <option key={st} value={st}>
                {STATUS_LABELS[st]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Interactive objective filter bar */}
      <div className="flex items-center gap-1 p-1 bg-[#EAEAE4] rounded-lg overflow-x-auto w-fit max-w-full">
        <button
          type="button"
          onClick={() => setObjective('todos')}
          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
            objective === 'todos'
              ? 'bg-white text-[#141413] shadow-sm'
              : 'text-[#52524D] hover:text-[#141413]'
          }`}
        >
          Todos
        </button>
        {(Object.keys(OBJECTIVE_LABELS) as ReelObjective[]).map((obj) => (
          <button
            key={obj}
            type="button"
            onClick={() => setObjective(obj)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              objective === obj
                ? 'bg-white text-[#141413] shadow-sm'
                : 'text-[#52524D] hover:text-[#141413]'
            }`}
          >
            {OBJECTIVE_LABELS[obj]}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="bg-white border border-[#E4E4E0] rounded-xl p-10 text-center">
          <p className="text-sm font-medium text-[#141413]">
            Nenhum Reel corresponde aos filtros atuais.
          </p>
          <p className="text-xs text-[#6B6B65] mt-1">
            Limpe a busca ou troque o objetivo para visualizar todos os cortes da reunião.
          </p>
          <button
            type="button"
            onClick={() => {
              setObjective('todos');
              setStatus('todos');
              setQuery('');
            }}
            className="mt-4 px-4 py-2 text-xs font-medium rounded-lg border border-[#D8D8D1] text-[#141413] hover:bg-[#F6F6F3]"
          >
            Limpar filtros
          </button>
        </div>
      ) : (
        <div className="bg-white border border-[#E4E4E0] rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#EFEFEB] text-[12px] font-medium text-[#6B6B65] bg-[#FAFAF8]">
                  <th className="py-3 px-4 w-12">#</th>
                  <th className="py-3 px-4">Corte e gancho</th>
                  <th className="py-3 px-4 whitespace-nowrap">Objetivo</th>
                  <th className="py-3 px-4 whitespace-nowrap">Trecho</th>
                  <th className="py-3 px-4 whitespace-nowrap">Agendamento</th>
                  <th className="py-3 px-4 whitespace-nowrap">Status</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFEFEB] text-sm">
                {filtered.map((reel) => (
                  <tr
                    key={reel.id}
                    className="hover:bg-[#FAFAF8] transition-colors align-middle"
                  >
                    <td className="py-3.5 px-4 font-mono text-xs tabular-nums text-[#74746E]">
                      {String(reel.order).padStart(2, '0')}
                    </td>
                    <td className="py-3.5 px-4 min-w-[260px]">
                      <button
                        type="button"
                        onClick={() => onOpenInStudio(reel.id)}
                        className="text-left group"
                      >
                        <p className="font-semibold text-[#141413] group-hover:text-[#D9381E] transition-colors">
                          {reel.title}
                        </p>
                        <p className="text-xs text-[#6B6B65] mt-0.5 line-clamp-1">
                          {reel.hookText}
                        </p>
                      </button>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-[#3F3F3B] whitespace-nowrap">
                      {OBJECTIVE_LABELS[reel.objective]}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs tabular-nums text-[#52524D] whitespace-nowrap">
                      {formatTimecode(reel.startSec)} – {formatTimecode(reel.endSec)}
                      <span className="text-[#8E8E87] ml-1.5">
                        ({formatDurationLabel(reel.endSec - reel.startSec)})
                      </span>
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs tabular-nums text-[#52524D] whitespace-nowrap">
                      {reel.scheduledDay} · {reel.scheduledTime}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <select
                        value={reel.status}
                        aria-label={`Alterar status de ${reel.title}`}
                        onChange={(e) =>
                          onUpdateReel(reel.id, { status: e.target.value as ReelStatus })
                        }
                        className="text-xs font-medium bg-[#F6F6F3] border border-[#E0E0D9] rounded-md px-2 py-1 text-[#141413]"
                      >
                        {(Object.keys(STATUS_LABELS) as ReelStatus[]).map((st) => (
                          <option key={st} value={st}>
                            {STATUS_LABELS[st]}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-3.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleCopy(reel)}
                          aria-label={`Copiar legenda de ${reel.title}`}
                          title="Copiar legenda"
                          className="p-2 rounded-md text-[#52524D] hover:bg-[#EFEFEB] hover:text-[#141413] transition-colors"
                        >
                          {copiedId === reel.id ? (
                            <Check className="w-4 h-4 text-[#166534]" />
                          ) : (
                            <Copy className="w-4 h-4" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            triggerTextDownload(
                              buildSrtFromReel(reel),
                              `${sanitizeFileSlug(reel.title)}.srt`,
                              'text/plain;charset=utf-8'
                            )
                          }
                          aria-label={`Baixar legenda SRT de ${reel.title}`}
                          title="Baixar .SRT"
                          className="p-2 rounded-md text-[#52524D] hover:bg-[#EFEFEB] hover:text-[#141413] transition-colors"
                        >
                          <FileText className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenInStudio(reel.id)}
                          aria-label={`Editar ${reel.title} no Estúdio`}
                          title="Abrir no Estúdio"
                          className="p-2 rounded-md text-[#141413] hover:bg-[#EFEFEB] transition-colors"
                        >
                          <ArrowUpRight className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
