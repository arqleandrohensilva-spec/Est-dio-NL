export type ReelObjective =
  | 'captacao'
  | 'autoridade'
  | 'objecao'
  | 'prova_social'
  | 'bastidores';

export type ReelStatus = 'rascunho' | 'pronto' | 'publicado';

export type FramingMode = 'crop' | 'blur' | 'split';

export type CaptionStyle = 'editorial' | 'contraste' | 'minimal';

export interface TranscriptCue {
  startOffsetSec: number;
  endOffsetSec: number;
  text: string;
}

export interface ReelClip {
  id: string;
  order: number;
  title: string;
  objective: ReelObjective;
  status: ReelStatus;
  startSec: number;
  endSec: number;
  hookText: string;
  whyItWorks: string;
  retentionLevel: 'alta' | 'media';
  speaker: string;
  ctaText: string;
  caption: string;
  hashtags: string[];
  recommendedSlot: string; // e.g. "Terça · 19:00"
  scheduledDay: string; // e.g. "Ter"
  scheduledTime: string; // e.g. "19:00"
  previewImageUrl?: string;
  framingMode: FramingMode;
  panX: number; // -100 to 100
  captionStyle: CaptionStyle;
  showCaptions: boolean;
  showHookBanner: boolean;
  showCtaCard: boolean;
  cues: TranscriptCue[];
}

export interface MeetingProject {
  id: string;
  title: string;
  clientOrTopic: string;
  createdAt: string;
  durationSec: number;
  sourceType: 'video' | 'audio' | 'transcricao';
  sourceFileName: string;
  summary: string;
  keyTakeaways: string[];
  targetAudience: string;
  defaultCta: string;
  tone: string;
  posterUrl?: string;
  isSample?: boolean;
  /** Temporary server upload ID for real FFmpeg MP4 9:16 cutting in the active session */
  sessionVideoId?: string;
  /** Number of segments originally analyzed */
  analyzedRangeLabel: string;
  reels: ReelClip[];
}

export type AppView = 'estudio' | 'reels' | 'calendario' | 'reunioes';

export const OBJECTIVE_LABELS: Record<ReelObjective, string> = {
  captacao: 'Captação',
  autoridade: 'Autoridade',
  objecao: 'Quebra de objeção',
  prova_social: 'Prova social',
  bastidores: 'Bastidores',
};

export const STATUS_LABELS: Record<ReelStatus, string> = {
  rascunho: 'Rascunho',
  pronto: 'Pronto',
  publicado: 'Publicado',
};

export const WEEK_DAYS = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'] as const;

export const FRAMING_LABELS: Record<FramingMode, string> = {
  crop: 'Corte central 9:16',
  blur: 'Fundo desfocado',
  split: 'Split com manchete',
};

export const CAPTION_STYLE_LABELS: Record<CaptionStyle, string> = {
  editorial: 'Editorial limpo',
  contraste: 'Alto contraste',
  minimal: 'Minimalista',
};
