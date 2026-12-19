import React, { useRef, useState } from 'react';
import { X, Upload, FileText, Loader2, Film, Mic, Copy, Check } from 'lucide-react';
import type { MeetingProject } from '../types';
import { formatDurationLabel, formatTimecode } from '../utils/meetingMath';
import {
  buildFfmpegShrinkCommand,
  extractAudioFromLargeMp4,
} from '../utils/mp4AudioExtractor';
import { uploadFileInChunks } from '../utils/chunkedUploader';

interface NewMeetingModalProps {
  isOpen: boolean;
  onClose: () => void;
  onProjectCreated: (project: MeetingProject, localVideoFile?: File) => void;
}

type SourceTab = 'video' | 'audio' | 'transcricao';

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const NewMeetingModal: React.FC<NewMeetingModalProps> = ({
  isOpen,
  onClose,
  onProjectCreated,
}) => {
  const [sourceTab, setSourceTab] = useState<SourceTab>('video');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [detectedDurSec, setDetectedDurSec] = useState(0);
  const [transcriptText, setTranscriptText] = useState('');
  const [durationMinutes, setDurationMinutes] = useState('65');
  const [title, setTitle] = useState('');
  const [targetAudience, setTargetAudience] = useState('');
  const [goalCta, setGoalCta] = useState('');
  const [tone, setTone] = useState('Consultivo, direto e seguro');
  const [desiredReels, setDesiredReels] = useState('6');
  const [submitting, setSubmitting] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [progressRatio, setProgressRatio] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [fallbackCmd, setFallbackCmd] = useState('');
  const [cmdCopied, setCmdCopied] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const transcriptFileRef = useRef<HTMLInputElement | null>(null);

  if (!isOpen) return null;

  const isLargeFile = Boolean(selectedFile && selectedFile.size >= 250 * 1024 * 1024);

  const handleFilePick = (file: File | null) => {
    setError('');
    setFallbackCmd('');
    setSelectedFile(file);
    setDetectedDurSec(0);
    if (!file) return;

    if (!title.trim()) {
      setTitle(file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' '));
    }

    // Read real duration locally via HTML media element without loading the whole file
    const url = URL.createObjectURL(file);
    const el = document.createElement(sourceTab === 'video' ? 'video' : 'audio');
    el.preload = 'metadata';
    el.src = url;
    el.onloadedmetadata = () => {
      if (Number.isFinite(el.duration) && el.duration > 0) {
        setDetectedDurSec(Math.round(el.duration));
      }
      URL.revokeObjectURL(url);
    };
    el.onerror = () => URL.revokeObjectURL(url);
  };

  const handleTranscriptFile = async (file: File) => {
    try {
      const content = await file.text();
      setTranscriptText(content);
      if (!title.trim()) {
        setTitle(file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' '));
      }
      setError('');
      setFallbackCmd('');
    } catch {
      setError('Não foi possível ler o arquivo de transcrição.');
    }
  };

  const handleCopyCommand = async () => {
    if (!fallbackCmd) return;
    try {
      await navigator.clipboard.writeText(fallbackCmd);
      setCmdCopied(true);
      setTimeout(() => setCmdCopied(false), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setFallbackCmd('');
    setProgressRatio(null);

    if (sourceTab === 'transcricao') {
      if (transcriptText.trim().length < 80) {
        setError('Cole uma transcrição com pelo menos 80 caracteres para gerar os Reels.');
        return;
      }
    } else if (!selectedFile) {
      setError(
        sourceTab === 'video'
          ? 'Selecione um arquivo de vídeo da sua reunião (MP4, MOV, M4V, WebM ou MKV).'
          : 'Selecione um arquivo de áudio da sua reunião (MP3, WAV, M4A, AAC ou OGG).'
      );
      return;
    }

    setSubmitting(true);
    try {
      if (sourceTab === 'transcricao') {
        setProgressText('Analisando transcrição e selecionando os melhores destaques...');
        const res = await fetch('/api/analyze-transcript', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: title.trim(),
            transcript: transcriptText.trim(),
            targetAudience: targetAudience.trim(),
            goalCta: goalCta.trim(),
            tone: tone.trim(),
            desiredReels: Number(desiredReels),
            durationMinutes: Number(durationMinutes) || 0,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Falha ao analisar a transcrição.');
        }

        const r = data.result;
        const project: MeetingProject = {
          id: `meeting-${Date.now()}`,
          title: r.title || title.trim() || 'Nova reunião',
          clientOrTopic: targetAudience.trim() || 'Captação Instagram',
          createdAt: new Date().toISOString(),
          durationSec: r.durationSec,
          sourceType: 'transcricao',
          sourceFileName: 'transcricao-colada.txt',
          summary: r.summary,
          keyTakeaways: r.keyTakeaways,
          targetAudience: targetAudience.trim() || 'Clientes potenciais no Instagram',
          defaultCta: goalCta.trim() || 'Envie uma mensagem para saber mais.',
          tone: tone.trim(),
          analyzedRangeLabel: `00:00 – ${formatTimecode(r.durationSec)}`,
          reels: r.reels,
        };
        onProjectCreated(project);
        onClose();
        return;
      }

      const file = selectedFile!;
      const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
      const isMp4OrMov = ['.mp4', '.mov', '.m4v'].includes(ext) || /mp4|quicktime/.test(file.type);
      const shouldExtractLocally = sourceTab === 'video' && isMp4OrMov && file.size > 20 * 1024 * 1024;
      const shouldChunkUpload = file.size > 15 * 1024 * 1024;

      if (shouldExtractLocally) {
        // Never upload 25 GB over HTTP! Extract only the compact audio track straight in the browser.
        setProgressRatio(0.02);
        setProgressText(
          `1/3 Extraindo apenas o áudio de ${formatFileSize(file.size)} localmente (sem enviar o vídeo gigante)...`
        );

        let extracted;
        try {
          extracted = await extractAudioFromLargeMp4(file, (p) => {
            setProgressRatio(p.ratio);
            setProgressText(`1/3 ${p.label}`);
          });
        } catch (extractErr) {
          setFallbackCmd(buildFfmpegShrinkCommand(file.name));
          throw extractErr;
        }

        const reducedLabel = `${formatFileSize(file.size)} → ${formatFileSize(extracted.extractedSizeBytes)}`;
        setProgressRatio(0);
        setProgressText(`2/3 Enviando áudio extraído (${reducedLabel})...`);

        const { uploadId } = await uploadFileInChunks(extracted.file, (up) => {
          setProgressRatio(up.ratio);
          setProgressText(`2/3 ${up.label}`);
        });

        setProgressRatio(null);
        setProgressText('3/3 Compactando fala e identificando os melhores destaques para Reels...');

        const analyzeRes = await fetch('/api/analyze-uploaded', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            uploadId,
            title: title.trim(),
            targetAudience: targetAudience.trim(),
            goalCta: goalCta.trim(),
            tone: tone.trim(),
            desiredReels: Number(desiredReels),
            hintDurationSec: extracted.durationSec || detectedDurSec,
            sourceIsVideo: true,
          }),
        });
        const data = await analyzeRes.json();
        if (!analyzeRes.ok) {
          throw new Error(data.error || 'Falha ao analisar o áudio da reunião.');
        }

        const r = data.result;
        const project: MeetingProject = {
          id: `meeting-${Date.now()}`,
          title: r.title || title.trim() || file.name,
          clientOrTopic: targetAudience.trim() || 'Captação Instagram',
          createdAt: new Date().toISOString(),
          durationSec: r.durationSec,
          sourceType: 'video',
          sourceFileName: file.name,
          summary: r.summary,
          keyTakeaways: r.keyTakeaways,
          targetAudience: targetAudience.trim() || 'Clientes potenciais no Instagram',
          defaultCta: goalCta.trim() || 'Envie uma mensagem para saber mais.',
          tone: tone.trim(),
          analyzedRangeLabel: `00:00 – ${formatTimecode(r.durationSec)}`,
          reels: r.reels,
        };
        // Keep the original 25 GB local video linked for instant 9:16 preview & export
        onProjectCreated(project, file);
        onClose();
        return;
      }

      if (sourceTab === 'video' && !isMp4OrMov && file.size > 2 * 1024 * 1024 * 1024) {
        setFallbackCmd(buildFfmpegShrinkCommand(file.name));
        throw new Error(
          `Este arquivo (${formatFileSize(file.size)}) está em formato ${ext.toUpperCase() || 'não-MP4'}. Para não precisar subir gigabytes, converta apenas o áudio com o comando abaixo e envie na aba Áudio.`
        );
      }

      if (shouldChunkUpload) {
        setProgressRatio(0);
        setProgressText(`1/2 Enviando arquivo em partes (${formatFileSize(file.size)})...`);
        const { uploadId } = await uploadFileInChunks(file, (up) => {
          setProgressRatio(up.ratio);
          setProgressText(`1/2 ${up.label}`);
        });

        setProgressRatio(null);
        setProgressText('2/2 Identificando os melhores destaques e gerando Reels...');
        const analyzeRes = await fetch('/api/analyze-uploaded', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            uploadId,
            title: title.trim(),
            targetAudience: targetAudience.trim(),
            goalCta: goalCta.trim(),
            tone: tone.trim(),
            desiredReels: Number(desiredReels),
            hintDurationSec: detectedDurSec,
            sourceIsVideo: false,
          }),
        });
        const data = await analyzeRes.json();
        if (!analyzeRes.ok) {
          throw new Error(data.error || 'Falha ao processar o arquivo da reunião.');
        }

        const r = data.result;
        const project: MeetingProject = {
          id: `meeting-${Date.now()}`,
          title: r.title || title.trim() || file.name,
          clientOrTopic: targetAudience.trim() || 'Captação Instagram',
          createdAt: new Date().toISOString(),
          durationSec: r.durationSec,
          sourceType: sourceTab,
          sourceFileName: file.name,
          summary: r.summary,
          keyTakeaways: r.keyTakeaways,
          targetAudience: targetAudience.trim() || 'Clientes potenciais no Instagram',
          defaultCta: goalCta.trim() || 'Envie uma mensagem para saber mais.',
          tone: tone.trim(),
          sessionVideoId: r.sessionVideoId,
          analyzedRangeLabel: `00:00 – ${formatTimecode(r.durationSec)}`,
          reels: r.reels,
        };
        onProjectCreated(project, sourceTab === 'video' ? file : undefined);
        onClose();
        return;
      }

      // Small files (< 15 MB) direct upload
      setProgressText('Enviando e analisando os melhores cortes da reunião...');
      const formData = new FormData();
      formData.append('file', file);
      formData.append('title', title.trim());
      formData.append('targetAudience', targetAudience.trim());
      formData.append('goalCta', goalCta.trim());
      formData.append('tone', tone.trim());
      formData.append('desiredReels', desiredReels);

      const res = await fetch('/api/analyze-media', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Falha ao processar o vídeo da reunião.');
      }

      const r = data.result;
      const project: MeetingProject = {
        id: `meeting-${Date.now()}`,
        title: r.title || title.trim() || file.name,
        clientOrTopic: targetAudience.trim() || 'Captação Instagram',
        createdAt: new Date().toISOString(),
        durationSec: r.durationSec,
        sourceType: sourceTab,
        sourceFileName: file.name,
        summary: r.summary,
        keyTakeaways: r.keyTakeaways,
        targetAudience: targetAudience.trim() || 'Clientes potenciais no Instagram',
        defaultCta: goalCta.trim() || 'Envie uma mensagem para saber mais.',
        tone: tone.trim(),
        sessionVideoId: r.sessionVideoId,
        analyzedRangeLabel: `00:00 – ${formatTimecode(r.durationSec)}`,
        reels: r.reels,
      };
      onProjectCreated(project, sourceTab === 'video' ? file : undefined);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro inesperado ao analisar a reunião.');
    } finally {
      setSubmitting(false);
      setProgressText('');
      setProgressRatio(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-meeting-title"
    >
      <div className="bg-white border border-[#E4E4E0] rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto shadow-xl">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#EFEFEB]">
          <div>
            <h2 id="new-meeting-title" className="text-lg font-semibold text-[#141413]">
              Analisar nova reunião
            </h2>
            <p className="text-xs text-[#6B6B65] mt-0.5">
              Suporta vídeos pesados (ex.: 25 GB+ MP4/MOV) extraindo o áudio direto no seu computador.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Fechar janela"
            className="p-2 rounded-lg text-[#6B6B65] hover:bg-[#F3F3EF] hover:text-[#141413] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          {/* Input mode selector */}
          <div className="grid grid-cols-3 gap-1 p-1 bg-[#F2F2ED] rounded-lg">
            {(
              [
                { id: 'video', label: 'Vídeo (1h+ / 25GB+)', icon: Film },
                { id: 'audio', label: 'Áudio', icon: Mic },
                { id: 'transcricao', label: 'Transcrição', icon: FileText },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSourceTab(item.id);
                    setError('');
                    setFallbackCmd('');
                  }}
                  className={`flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    sourceTab === item.id
                      ? 'bg-white text-[#141413] shadow-sm'
                      : 'text-[#5E5E59] hover:text-[#141413]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          {sourceTab !== 'transcricao' ? (
            <div className="space-y-2.5">
              <input
                ref={fileInputRef}
                type="file"
                accept={
                  sourceTab === 'video'
                    ? 'video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.m4v,.webm,.mkv'
                    : 'audio/mpeg,audio/wav,audio/mp4,audio/aac,audio/ogg,audio/flac,.mp3,.wav,.m4a,.aac,.ogg,.flac'
                }
                className="hidden"
                onChange={(e) => handleFilePick(e.target.files?.[0] || null)}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full border border-dashed border-[#C9C9C0] hover:border-[#141413] bg-[#FAFAF8] hover:bg-[#F4F4EF] rounded-xl p-6 text-center transition-colors"
              >
                <Upload className="w-6 h-6 mx-auto text-[#5E5E59] mb-2" />
                {selectedFile ? (
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-[#141413]">{selectedFile.name}</p>
                    <p className="text-xs text-[#6B6B65] font-mono tabular-nums">
                      {formatFileSize(selectedFile.size)}
                      {detectedDurSec > 0 ? ` · ${formatDurationLabel(detectedDurSec)}` : ''}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-[#141413]">
                      {sourceTab === 'video'
                        ? 'Clique para selecionar o vídeo da reunião'
                        : 'Clique para selecionar o áudio da reunião'}
                    </p>
                    <p className="text-xs text-[#6B6B65]">
                      {sourceTab === 'video'
                        ? 'MP4, MOV ou M4V de qualquer tamanho (incluindo 25 GB+). O vídeo fica no seu computador e apenas o áudio é enviado.'
                        : 'MP3, WAV, M4A, AAC ou OGG. Arquivos longos sobem automaticamente em partes.'}
                    </p>
                  </div>
                )}
              </button>

              {isLargeFile && sourceTab === 'video' && (
                <p className="text-xs text-[#4B4B46] bg-[#F5F5F0] border border-[#E4E4E0] rounded-lg px-3.5 py-2.5 leading-relaxed">
                  Arquivo grande detectado ({formatFileSize(selectedFile!.size)}). O CorteLab vai extrair apenas a trilha de áudio direto do disco em segundos — sem enviar os gigabytes de vídeo — e manterá o arquivo local conectado para prévia e exportação dos Reels 9:16.
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="meeting-transcript" className="text-xs font-medium text-[#4B4B46]">
                  Cole a transcrição do Meet, Zoom, Teams ou Fireflies
                </label>
                <div>
                  <input
                    ref={transcriptFileRef}
                    type="file"
                    accept=".txt,.srt,.vtt"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleTranscriptFile(f);
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => transcriptFileRef.current?.click()}
                    className="text-xs font-medium text-[#D9381E] hover:underline"
                  >
                    Importar .txt / .srt / .vtt
                  </button>
                </div>
              </div>
              <textarea
                id="meeting-transcript"
                rows={6}
                placeholder="Ex.: [00:12:30] Henrique: O maior erro que vejo nas reuniões de diagnóstico é passar o valor antes de entender o prazo real..."
                value={transcriptText}
                onChange={(e) => setTranscriptText(e.target.value)}
                className="w-full text-sm leading-relaxed bg-[#FAFAF8] border border-[#E0E0D9] rounded-xl px-3.5 py-2.5 text-[#141413] focus:outline-none focus:ring-2 focus:ring-[#141413]/15"
              />
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-[#6B6B65] tabular-nums">
                  {transcriptText.trim().length} caracteres
                </span>
                <label className="flex items-center gap-2 text-xs text-[#5E5E59]">
                  <span>Duração estimada (min):</span>
                  <input
                    type="number"
                    min={1}
                    max={480}
                    value={durationMinutes}
                    onChange={(e) => setDurationMinutes(e.target.value)}
                    className="w-16 font-mono tabular-nums text-xs bg-[#FAFAF8] border border-[#E0E0D9] rounded-md px-2 py-1 text-[#141413]"
                  />
                </label>
              </div>
            </div>
          )}

          {/* Strategy Fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label htmlFor="meeting-title-input" className="block text-xs font-medium text-[#4B4B46] mb-1.5">
                Nome da reunião
              </label>
              <input
                id="meeting-title-input"
                type="text"
                placeholder="Ex.: Reunião comercial com sócios — Dezembro"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full text-sm bg-[#FAFAF8] border border-[#E0E0D9] rounded-lg px-3 py-2 text-[#141413] focus:outline-none focus:ring-2 focus:ring-[#141413]/15"
              />
            </div>

            <div>
              <label htmlFor="meeting-audience" className="block text-xs font-medium text-[#4B4B46] mb-1.5">
                Público que você quer captar
              </label>
              <input
                id="meeting-audience"
                type="text"
                placeholder="Ex.: Donos de clínicas e empresários"
                value={targetAudience}
                onChange={(e) => setTargetAudience(e.target.value)}
                className="w-full text-sm bg-[#FAFAF8] border border-[#E0E0D9] rounded-lg px-3 py-2 text-[#141413] focus:outline-none focus:ring-2 focus:ring-[#141413]/15"
              />
            </div>

            <div>
              <label htmlFor="meeting-reels-count" className="block text-xs font-medium text-[#4B4B46] mb-1.5">
                Quantos Reels extrair
              </label>
              <select
                id="meeting-reels-count"
                value={desiredReels}
                onChange={(e) => setDesiredReels(e.target.value)}
                className="w-full text-sm bg-[#FAFAF8] border border-[#E0E0D9] rounded-lg px-3 py-2 text-[#141413]"
              >
                {[3, 4, 5, 6, 8, 10].map((n) => (
                  <option key={n} value={n}>
                    {n} Reels
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="meeting-cta" className="block text-xs font-medium text-[#4B4B46] mb-1.5">
                CTA principal de captação
              </label>
              <input
                id="meeting-cta"
                type="text"
                placeholder="Ex.: Comente DIAGNÓSTICO para agendar"
                value={goalCta}
                onChange={(e) => setGoalCta(e.target.value)}
                className="w-full text-sm bg-[#FAFAF8] border border-[#E0E0D9] rounded-lg px-3 py-2 text-[#141413] focus:outline-none focus:ring-2 focus:ring-[#141413]/15"
              />
            </div>

            <div>
              <label htmlFor="meeting-tone" className="block text-xs font-medium text-[#4B4B46] mb-1.5">
                Tom das legendas
              </label>
              <input
                id="meeting-tone"
                type="text"
                value={tone}
                onChange={(e) => setTone(e.target.value)}
                className="w-full text-sm bg-[#FAFAF8] border border-[#E0E0D9] rounded-lg px-3 py-2 text-[#141413] focus:outline-none focus:ring-2 focus:ring-[#141413]/15"
              />
            </div>
          </div>

          {error && (
            <div className="space-y-2 text-xs text-[#B42318] bg-[#FEF3F2] border border-[#FECDCA] rounded-lg px-3.5 py-2.5">
              <p>{error}</p>
              {fallbackCmd && (
                <div className="flex items-center gap-2 pt-1">
                  <code className="flex-1 font-mono text-[11px] bg-white text-[#141413] border border-[#E4E4E0] rounded px-2.5 py-1.5 overflow-x-auto whitespace-nowrap">
                    {fallbackCmd}
                  </code>
                  <button
                    type="button"
                    onClick={handleCopyCommand}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-[#141413] text-white text-[11px] font-medium whitespace-nowrap shrink-0"
                  >
                    {cmdCopied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    <span>{cmdCopied ? 'Copiado' : 'Copiar'}</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {submitting && (
            <div className="space-y-2 text-xs text-[#3F3F3B] bg-[#F3F3EF] border border-[#E4E4E0] rounded-lg px-3.5 py-3">
              <div className="flex items-center gap-2.5">
                <Loader2 className="w-4 h-4 animate-spin text-[#D9381E] shrink-0" />
                <span>{progressText || 'Processando reunião...'}</span>
              </div>
              {progressRatio !== null && (
                <div className="w-full h-1.5 bg-[#E0E0D9] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-[#D9381E] transition-all duration-150"
                    style={{ width: `${Math.max(2, Math.min(100, Math.round(progressRatio * 100)))}%` }}
                  />
                </div>
              )}
            </div>
          )}

          <div className="pt-1 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2 text-xs font-medium text-[#5E5E59] hover:text-[#141413] rounded-lg transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold rounded-lg bg-[#141413] text-white hover:bg-[#2A2A27] disabled:opacity-60 transition-colors whitespace-nowrap"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Analisando...</span>
                </>
              ) : (
                <span>Analisar e gerar Reels</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
