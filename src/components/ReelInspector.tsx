import React, { useEffect, useState } from 'react';
import {
  Copy,
  Check,
  Download,
  RefreshCw,
  FileText,
  Film,
  Loader2,
} from 'lucide-react';
import type {
  CaptionStyle,
  FramingMode,
  MeetingProject,
  ReelClip,
  ReelObjective,
  ReelStatus,
} from '../types';
import {
  CAPTION_STYLE_LABELS,
  FRAMING_LABELS,
  OBJECTIVE_LABELS,
  STATUS_LABELS,
  WEEK_DAYS,
} from '../types';
import {
  buildSrtFromReel,
  clampSegment,
  formatDurationLabel,
  formatInstagramCaption,
  formatTimecode,
  parseTimecode,
  sanitizeFileSlug,
} from '../utils/meetingMath';
import { exportReelViaCanvas, triggerTextDownload } from '../utils/canvasExporter';

interface ReelInspectorProps {
  project: MeetingProject;
  reel: ReelClip;
  localVideoUrl: string | null;
  onUpdateReel: (reelId: string, patch: Partial<ReelClip>) => void;
  onSeekPreview: (offsetSec: number) => void;
}

type InspectorTab = 'visual' | 'instagram' | 'transcricao';

export const ReelInspector: React.FC<ReelInspectorProps> = ({
  project,
  reel,
  localVideoUrl,
  onUpdateReel,
  onSeekPreview,
}) => {
  const [tab, setTab] = useState<InspectorTab>('instagram');
  const [startInput, setStartInput] = useState(formatTimecode(reel.startSec));
  const [endInput, setEndInput] = useState(formatTimecode(reel.endSec));
  const [trimError, setTrimError] = useState('');
  const [copied, setCopied] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [actionMessage, setActionMessage] = useState('');
  const [actionError, setActionError] = useState('');
  const [exportState, setExportState] = useState<{ active: boolean; label: string }>({
    active: false,
    label: '',
  });
  const [hashtagsText, setHashtagsText] = useState(reel.hashtags.join(' '));

  useEffect(() => {
    setStartInput(formatTimecode(reel.startSec));
    setEndInput(formatTimecode(reel.endSec));
    setHashtagsText(reel.hashtags.join(' '));
    setTrimError('');
    setActionError('');
    setActionMessage('');
  }, [reel.id, reel.startSec, reel.endSec, reel.hashtags]);

  const clipDuration = Math.max(1, reel.endSec - reel.startSec);

  const handleApplyTrim = () => {
    const parsedStart = parseTimecode(startInput);
    const parsedEnd = parseTimecode(endInput);
    if (parsedStart === null || parsedEnd === null) {
      setTrimError('Use o formato mm:ss ou hh:mm:ss válido.');
      return;
    }
    if (parsedEnd <= parsedStart) {
      setTrimError('O tempo final precisa ser maior que o inicial.');
      return;
    }
    const clamped = clampSegment(parsedStart, parsedEnd, project.durationSec, 10, 120);
    setTrimError('');
    onUpdateReel(reel.id, { startSec: clamped.startSec, endSec: clamped.endSec });
    setStartInput(formatTimecode(clamped.startSec));
    setEndInput(formatTimecode(clamped.endSec));
  };

  const handleCopyCaption = async () => {
    try {
      await navigator.clipboard.writeText(formatInstagramCaption(reel));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setActionError('Não foi possível copiar automaticamente. Selecione o texto manualmente.');
    }
  };

  const handleDownloadSrt = () => {
    const srt = buildSrtFromReel(reel);
    triggerTextDownload(srt, `${sanitizeFileSlug(reel.title)}.srt`, 'text/plain;charset=utf-8');
    setActionMessage('Legenda .SRT baixada.');
    setTimeout(() => setActionMessage(''), 2500);
  };

  const handleRegenerateCaption = async () => {
    setRegenerating(true);
    setActionError('');
    setActionMessage('');
    try {
      const response = await fetch('/api/regenerate-caption', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: reel.title,
          hookText: reel.hookText,
          transcriptSnippet: reel.cues.map((c) => c.text).join(' '),
          objective: reel.objective,
          tone: project.tone,
          goalCta: project.defaultCta,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || 'Falha ao reescrever legenda.');
      }
      const next = data.result;
      onUpdateReel(reel.id, {
        hookText: next.hookText || reel.hookText,
        caption: next.caption || reel.caption,
        ctaText: next.ctaText || reel.ctaText,
        hashtags: Array.isArray(next.hashtags) ? next.hashtags : reel.hashtags,
      });
      setActionMessage('Legenda atualizada.');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Erro ao reescrever legenda.');
    } finally {
      setRegenerating(false);
    }
  };

  const handleExportVideo = async () => {
    setActionError('');
    setActionMessage('');

    // Option 1: Real server-side H.264 MP4 cut via ffmpeg when sessionVideoId exists
    if (project.sessionVideoId) {
      setExportState({ active: true, label: 'Cortando MP4 (9:16) no servidor...' });
      try {
        const res = await fetch('/api/export-reel', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionVideoId: project.sessionVideoId,
            startSec: reel.startSec,
            endSec: reel.endSec,
            framingMode: reel.framingMode,
            panX: reel.panX,
            fileName: reel.title,
          }),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.error || 'Falha ao exportar MP4.');
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${sanitizeFileSlug(reel.title)}-9x16.mp4`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        setActionMessage('Reel MP4 (9:16) exportado com sucesso.');
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Erro ao exportar Reel MP4.');
      } finally {
        setExportState({ active: false, label: '' });
      }
      return;
    }

    // Option 2: Real client-side Canvas + MediaRecorder WebM render when user attached local video
    if (localVideoUrl) {
      setExportState({ active: true, label: 'Preparando renderização...' });
      try {
        await exportReelViaCanvas(localVideoUrl, reel, (p) => {
          setExportState({ active: true, label: p.label });
        });
        setActionMessage('Reel WebM (9:16) com legendas exportado.');
      } catch (err) {
        setActionError(err instanceof Error ? err.message : 'Erro ao exportar vídeo no navegador.');
      } finally {
        setExportState({ active: false, label: '' });
      }
      return;
    }

    // No video attached — guide clearly
    setActionError(
      'Anexe o arquivo de vídeo da reunião abaixo da prévia para exportar o arquivo 9:16, ou baixe a legenda .SRT e o roteiro.'
    );
  };

  return (
    <div className="bg-white border border-[#E4E4E0] rounded-xl flex flex-col h-full">
      {/* Reel header */}
      <div className="p-5 border-b border-[#EFEFEB]">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-2 text-xs text-[#6B6B65]">
            <span className="font-mono tabular-nums">Reel {String(reel.order).padStart(2, '0')}</span>
            <span aria-hidden="true">·</span>
            <span>{OBJECTIVE_LABELS[reel.objective]}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{formatDurationLabel(clipDuration)}</span>
          </div>
          <label className="sr-only" htmlFor={`status-${reel.id}`}>
            Status do Reel
          </label>
          <select
            id={`status-${reel.id}`}
            value={reel.status}
            onChange={(e) => onUpdateReel(reel.id, { status: e.target.value as ReelStatus })}
            className="text-xs font-medium bg-[#F6F6F3] border border-[#DFDFD8] rounded-md px-2.5 py-1 text-[#141413] focus:outline-none focus:ring-2 focus:ring-[#141413]/20"
          >
            {(Object.keys(STATUS_LABELS) as ReelStatus[]).map((st) => (
              <option key={st} value={st}>
                {STATUS_LABELS[st]}
              </option>
            ))}
          </select>
        </div>

        <input
          type="text"
          value={reel.title}
          onChange={(e) => onUpdateReel(reel.id, { title: e.target.value })}
          aria-label="Título do Reel"
          className="w-full text-lg font-semibold font-display text-[#141413] bg-transparent border-0 border-b border-transparent focus:border-[#D9381E] focus:outline-none pb-1"
        />

        <p className="mt-1.5 text-xs text-[#5E5E59] leading-relaxed">
          {reel.whyItWorks}
        </p>

        {/* Segmented tabs */}
        <div
          role="tablist"
          aria-label="Configurações do Reel"
          className="mt-4 inline-flex items-center gap-1 p-1 bg-[#F2F2ED] rounded-lg"
        >
          {(
            [
              { id: 'instagram', label: 'Instagram' },
              { id: 'visual', label: 'Corte e vídeo' },
              { id: 'transcricao', label: 'Transcrição' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => setTab(item.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                tab === item.id
                  ? 'bg-white text-[#141413] shadow-sm'
                  : 'text-[#5E5E59] hover:text-[#141413]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* Tab Content */}
      <div className="p-5 flex-1 overflow-y-auto space-y-5">
        {tab === 'instagram' && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-[1.35fr_0.75fr_0.9fr] gap-2.5">
              <div>
                <label className="block text-xs font-medium text-[#4B4B46] mb-1.5">
                  Objetivo do post
                </label>
                <select
                  value={reel.objective}
                  onChange={(e) =>
                    onUpdateReel(reel.id, { objective: e.target.value as ReelObjective })
                  }
                  className="w-full text-sm bg-[#FAFAF8] border border-[#E0E0D9] rounded-lg px-2.5 py-2 text-[#141413] focus:outline-none focus:ring-2 focus:ring-[#141413]/15"
                >
                  {(Object.keys(OBJECTIVE_LABELS) as ReelObjective[]).map((obj) => (
                    <option key={obj} value={obj}>
                      {OBJECTIVE_LABELS[obj]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#4B4B46] mb-1.5">
                  Dia
                </label>
                <select
                  value={reel.scheduledDay}
                  onChange={(e) =>
                    onUpdateReel(reel.id, {
                      scheduledDay: e.target.value,
                      recommendedSlot: `${e.target.value} · ${reel.scheduledTime}`,
                    })
                  }
                  className="w-full text-sm bg-[#FAFAF8] border border-[#E0E0D9] rounded-lg px-2 py-2 text-[#141413]"
                >
                  {WEEK_DAYS.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#4B4B46] mb-1.5" htmlFor="reel-time">
                  Horário (24h)
                </label>
                <input
                  id="reel-time"
                  type="text"
                  inputMode="numeric"
                  placeholder="19:00"
                  maxLength={5}
                  value={reel.scheduledTime}
                  onChange={(e) =>
                    onUpdateReel(reel.id, {
                      scheduledTime: e.target.value,
                      recommendedSlot: `${reel.scheduledDay} · ${e.target.value}`,
                    })
                  }
                  className="w-full text-sm font-mono tabular-nums bg-[#FAFAF8] border border-[#E0E0D9] rounded-lg px-2.5 py-2 text-[#141413]"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-medium text-[#4B4B46]" htmlFor="reel-hook">
                  Gancho inicial (3 segundos)
                </label>
                <span className="font-mono text-[11px] tabular-nums text-[#74746E]">
                  {reel.hookText.length} caracteres
                </span>
              </div>
              <input
                id="reel-hook"
                type="text"
                value={reel.hookText}
                onChange={(e) => onUpdateReel(reel.id, { hookText: e.target.value })}
                className="w-full text-sm bg-[#FAFAF8] border border-[#E0E0D9] rounded-lg px-3 py-2 text-[#141413] focus:outline-none focus:ring-2 focus:ring-[#141413]/15"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-medium text-[#4B4B46]" htmlFor="reel-caption">
                  Legenda para Instagram
                </label>
                <button
                  type="button"
                  onClick={handleRegenerateCaption}
                  disabled={regenerating}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#D9381E] hover:text-[#B42C16] disabled:opacity-50 transition-colors"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${regenerating ? 'animate-spin' : ''}`} />
                  <span>{regenerating ? 'Reescrevendo...' : 'Reescrever copy'}</span>
                </button>
              </div>
              <textarea
                id="reel-caption"
                rows={5}
                value={reel.caption}
                onChange={(e) => onUpdateReel(reel.id, { caption: e.target.value })}
                className="w-full text-sm leading-relaxed bg-[#FAFAF8] border border-[#E0E0D9] rounded-lg px-3 py-2.5 text-[#141413] focus:outline-none focus:ring-2 focus:ring-[#141413]/15"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#4B4B46] mb-1.5" htmlFor="reel-cta">
                CTA de captação
              </label>
              <input
                id="reel-cta"
                type="text"
                value={reel.ctaText}
                onChange={(e) => onUpdateReel(reel.id, { ctaText: e.target.value })}
                className="w-full text-sm bg-[#FAFAF8] border border-[#E0E0D9] rounded-lg px-3 py-2 text-[#141413] focus:outline-none focus:ring-2 focus:ring-[#141413]/15"
              />
            </div>

            <div>
              <label
                className="block text-xs font-medium text-[#4B4B46] mb-1.5"
                htmlFor="reel-hashtags"
              >
                Hashtags (separadas por espaço)
              </label>
              <input
                id="reel-hashtags"
                type="text"
                value={hashtagsText}
                onChange={(e) => {
                  const val = e.target.value;
                  setHashtagsText(val);
                  const tags = val
                    .split(/\s+/)
                    .map((t) => t.trim())
                    .filter(Boolean);
                  onUpdateReel(reel.id, { hashtags: tags });
                }}
                className="w-full text-sm text-[#4B4B46] bg-[#FAFAF8] border border-[#E0E0D9] rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-[#141413]/15"
              />
            </div>

            <div className="pt-1 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleCopyCaption}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-[#141413] text-white hover:bg-[#2A2A27] transition-colors whitespace-nowrap shrink-0"
              >
                {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Legenda copiada' : 'Copiar legenda completa'}</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadSrt}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-[#D8D8D1] text-[#141413] hover:bg-[#F6F6F3] transition-colors whitespace-nowrap shrink-0"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Baixar legenda .SRT</span>
              </button>
            </div>
          </>
        )}

        {tab === 'visual' && (
          <>
            {/* Trim Controls */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-[#141413]">Intervalo do corte</h3>
                <span className="font-mono text-xs tabular-nums text-[#6B6B65]">
                  Duração: {formatDurationLabel(clipDuration)}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 items-end">
                <div>
                  <label className="block text-[11px] text-[#6B6B65] mb-1" htmlFor="trim-start">
                    Início
                  </label>
                  <input
                    id="trim-start"
                    type="text"
                    value={startInput}
                    onChange={(e) => setStartInput(e.target.value)}
                    className="w-full font-mono tabular-nums text-sm bg-[#FAFAF8] border border-[#E0E0D9] rounded-lg px-2.5 py-2 text-[#141413]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[#6B6B65] mb-1" htmlFor="trim-end">
                    Fim
                  </label>
                  <input
                    id="trim-end"
                    type="text"
                    value={endInput}
                    onChange={(e) => setEndInput(e.target.value)}
                    className="w-full font-mono tabular-nums text-sm bg-[#FAFAF8] border border-[#E0E0D9] rounded-lg px-2.5 py-2 text-[#141413]"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleApplyTrim}
                  className="px-3 py-2 text-xs font-medium rounded-lg border border-[#D8D8D1] text-[#141413] hover:bg-[#F6F6F3] transition-colors whitespace-nowrap"
                >
                  Aplicar corte
                </button>
              </div>
              {trimError && <p className="text-xs text-[#C82D19]">{trimError}</p>}
            </div>

            <div className="h-px bg-[#EFEFEB]" />

            {/* Framing */}
            <div className="space-y-3">
              <h3 className="text-xs font-semibold text-[#141413]">Enquadramento vertical 9:16</h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {(Object.keys(FRAMING_LABELS) as FramingMode[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => onUpdateReel(reel.id, { framingMode: mode })}
                    className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors text-left ${
                      reel.framingMode === mode
                        ? 'border-[#141413] bg-[#141413] text-white'
                        : 'border-[#E0E0D9] bg-[#FAFAF8] text-[#33332F] hover:border-[#B5B5AD]'
                    }`}
                  >
                    {FRAMING_LABELS[mode]}
                  </button>
                ))}
              </div>

              {reel.framingMode !== 'blur' && (
                <div className="pt-1">
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="pan-x" className="text-xs text-[#5E5E59]">
                      Posição horizontal do orador (útil para Zoom/Meet)
                    </label>
                    <span className="font-mono text-xs tabular-nums text-[#141413]">
                      {reel.panX > 0 ? `+${reel.panX}` : reel.panX}%
                    </span>
                  </div>
                  <input
                    id="pan-x"
                    type="range"
                    min={-100}
                    max={100}
                    step={2}
                    value={reel.panX}
                    onChange={(e) => onUpdateReel(reel.id, { panX: Number(e.target.value) })}
                    className="studio-range w-full"
                  />
                </div>
              )}
            </div>

            <div className="h-px bg-[#EFEFEB]" />

            {/* Overlays & Caption Style */}
            <div className="space-y-3">
              <h3 className="text-xs font-semibold text-[#141413]">Elementos na tela</h3>
              <div className="space-y-2">
                <label className="flex items-center justify-between text-sm text-[#2A2A27] cursor-pointer">
                  <span>Exibir legendas sincronizadas</span>
                  <input
                    type="checkbox"
                    checked={reel.showCaptions}
                    onChange={(e) => onUpdateReel(reel.id, { showCaptions: e.target.checked })}
                    className="w-4 h-4 accent-[#141413]"
                  />
                </label>
                <label className="flex items-center justify-between text-sm text-[#2A2A27] cursor-pointer">
                  <span>Exibir gancho nos primeiros 4s</span>
                  <input
                    type="checkbox"
                    checked={reel.showHookBanner}
                    onChange={(e) => onUpdateReel(reel.id, { showHookBanner: e.target.checked })}
                    className="w-4 h-4 accent-[#141413]"
                  />
                </label>
                <label className="flex items-center justify-between text-sm text-[#2A2A27] cursor-pointer">
                  <span>Exibir cartão de CTA no final</span>
                  <input
                    type="checkbox"
                    checked={reel.showCtaCard}
                    onChange={(e) => onUpdateReel(reel.id, { showCtaCard: e.target.checked })}
                    className="w-4 h-4 accent-[#141413]"
                  />
                </label>
              </div>

              {reel.showCaptions && (
                <div className="pt-2">
                  <span className="block text-xs text-[#5E5E59] mb-1.5">Estilo da legenda</span>
                  <div className="grid grid-cols-3 gap-2">
                    {(Object.keys(CAPTION_STYLE_LABELS) as CaptionStyle[]).map((style) => (
                      <button
                        key={style}
                        type="button"
                        onClick={() => onUpdateReel(reel.id, { captionStyle: style })}
                        className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                          reel.captionStyle === style
                            ? 'border-[#141413] bg-[#141413] text-white'
                            : 'border-[#E0E0D9] bg-[#FAFAF8] text-[#33332F] hover:border-[#B5B5AD]'
                        }`}
                      >
                        {CAPTION_STYLE_LABELS[style]}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </>
        )}

        {tab === 'transcricao' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-xs text-[#5E5E59]">
              <span>Clique em um trecho para posicionar a prévia</span>
              <span className="font-mono tabular-nums">{reel.cues.length} blocos</span>
            </div>
            <div className="divide-y divide-[#EFEFEB] border border-[#E6E6E1] rounded-lg overflow-hidden">
              {reel.cues.map((cue, idx) => (
                <div key={idx} className="flex items-start gap-3 p-3 bg-[#FAFAF8] hover:bg-white transition-colors">
                  <button
                    type="button"
                    onClick={() => onSeekPreview(cue.startOffsetSec)}
                    className="font-mono text-[11px] tabular-nums text-[#D9381E] hover:underline pt-1 shrink-0"
                  >
                    {formatTimecode(cue.startOffsetSec)}
                  </button>
                  <textarea
                    rows={2}
                    value={cue.text}
                    aria-label={`Texto da legenda ${idx + 1}`}
                    onChange={(e) => {
                      const nextCues = reel.cues.map((item, i) =>
                        i === idx ? { ...item, text: e.target.value } : item
                      );
                      onUpdateReel(reel.id, { cues: nextCues });
                    }}
                    className="w-full text-sm text-[#141413] bg-transparent resize-none focus:outline-none focus:bg-white rounded px-1 -mx-1"
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {actionError && (
          <p className="text-xs text-[#B42318] bg-[#FEF3F2] border border-[#FECDCA] rounded-lg px-3 py-2">
            {actionError}
          </p>
        )}
        {actionMessage && (
          <p className="text-xs text-[#166534] bg-[#F0FDF4] border border-[#BBF7D0] rounded-lg px-3 py-2">
            {actionMessage}
          </p>
        )}
      </div>

      {/* Persistent Export Footer */}
      <div className="p-4 border-t border-[#EFEFEB] bg-[#FAFAF8] rounded-b-xl flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-[#5E5E59] flex items-center gap-1.5">
          <Film className="w-3.5 h-3.5" />
          <span>
            {project.sessionVideoId
              ? 'Exportação MP4 9:16 via FFmpeg'
              : localVideoUrl
              ? 'Exportação WebM 9:16 no navegador'
              : 'Anexe vídeo local ou exporte SRT'}
          </span>
        </div>
        <button
          type="button"
          onClick={handleExportVideo}
          disabled={exportState.active}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-[#D9381E] text-white hover:bg-[#BE2F18] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
        >
          {exportState.active ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>{exportState.label}</span>
            </>
          ) : (
            <>
              <Download className="w-3.5 h-3.5" />
              <span>Exportar Reel 9:16</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
};
