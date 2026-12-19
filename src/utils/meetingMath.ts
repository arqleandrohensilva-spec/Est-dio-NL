import type {
  MeetingProject,
  ReelClip,
  ReelObjective,
  ReelStatus,
} from '../types';

export function formatTimecode(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

export function formatDurationLabel(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  }
  return `${seconds}s`;
}

export function parseTimecode(input: string): number | null {
  const cleaned = input.trim();
  if (!cleaned) return null;
  const parts = cleaned.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) {
    const [m, s] = parts;
    if (s >= 60) return null;
    return Math.floor(m * 60 + s);
  }
  if (parts.length === 3) {
    const [h, m, s] = parts;
    if (m >= 60 || s >= 60) return null;
    return Math.floor(h * 3600 + m * 60 + s);
  }
  return null;
}

export function clampSegment(
  startSec: number,
  endSec: number,
  meetingDurationSec: number,
  minClipSec = 10,
  maxClipSec = 120
): { startSec: number; endSec: number } {
  const maxDur = Math.max(minClipSec, Math.floor(meetingDurationSec));
  let start = Math.max(0, Math.min(Math.floor(startSec), maxDur - minClipSec));
  let end = Math.max(start + minClipSec, Math.min(Math.floor(endSec), maxDur));
  if (end - start > maxClipSec) {
    end = start + maxClipSec;
  }
  if (end > maxDur) {
    end = maxDur;
    start = Math.max(0, end - minClipSec);
  }
  return { startSec: start, endSec: end };
}

export function computeTimelineBounds(
  startSec: number,
  endSec: number,
  meetingDurationSec: number
): { leftPct: number; widthPct: number } {
  if (meetingDurationSec <= 0) {
    return { leftPct: 0, widthPct: 0 };
  }
  const safeStart = Math.max(0, Math.min(startSec, meetingDurationSec));
  const safeEnd = Math.max(safeStart, Math.min(endSec, meetingDurationSec));
  const leftPct = (safeStart / meetingDurationSec) * 100;
  const rawWidthPct = ((safeEnd - safeStart) / meetingDurationSec) * 100;
  return {
    leftPct: Number(leftPct.toFixed(3)),
    widthPct: Number(Math.max(1.2, rawWidthPct).toFixed(3)),
  };
}

function formatSrtTimestamp(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const totalMs = Math.round(safe * 1000);
  const hours = Math.floor(totalMs / 3600000);
  const minutes = Math.floor((totalMs % 3600000) / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${pad(hours)}:${pad(minutes)}:${pad(secs)},${pad(ms, 3)}`;
}

export function buildSrtFromReel(reel: ReelClip): string {
  const clipDuration = Math.max(1, reel.endSec - reel.startSec);
  const cues =
    reel.cues.length > 0
      ? reel.cues
      : [{ startOffsetSec: 0, endOffsetSec: clipDuration, text: reel.hookText }];

  return cues
    .map((cue, idx) => {
      const start = Math.max(0, Math.min(cue.startOffsetSec, clipDuration - 0.2));
      const end = Math.max(start + 0.2, Math.min(cue.endOffsetSec, clipDuration));
      return [
        String(idx + 1),
        `${formatSrtTimestamp(start)} --> ${formatSrtTimestamp(end)}`,
        cue.text.trim(),
      ].join('\n');
    })
    .join('\n\n');
}

export function getActiveCueText(reel: ReelClip, elapsedSec: number): string {
  if (reel.cues.length === 0) return reel.hookText;
  const found = reel.cues.find(
    (cue) => elapsedSec >= cue.startOffsetSec && elapsedSec < cue.endOffsetSec
  );
  if (found) return found.text;
  if (elapsedSec < reel.cues[0].startOffsetSec) return reel.cues[0].text;
  return reel.cues[reel.cues.length - 1].text;
}

export function formatInstagramCaption(reel: ReelClip): string {
  const tags = reel.hashtags
    .map((tag) => (tag.startsWith('#') ? tag : `#${tag.replace(/\s+/g, '')}`))
    .filter(Boolean)
    .join(' ');
  const parts = [reel.caption.trim()];
  if (reel.ctaText.trim()) {
    parts.push('', reel.ctaText.trim());
  }
  if (tags) {
    parts.push('', tags);
  }
  return parts.join('\n');
}

export interface ReelFilterOptions {
  objective: ReelObjective | 'todos';
  status: ReelStatus | 'todos';
  query: string;
}

export function filterReels(reels: ReelClip[], filters: ReelFilterOptions): ReelClip[] {
  const normalizedQuery = filters.query.trim().toLowerCase();
  return reels.filter((reel) => {
    if (filters.objective !== 'todos' && reel.objective !== filters.objective) {
      return false;
    }
    if (filters.status !== 'todos' && reel.status !== filters.status) {
      return false;
    }
    if (!normalizedQuery) return true;
    const haystack = [
      reel.title,
      reel.hookText,
      reel.caption,
      reel.speaker,
      reel.ctaText,
      ...reel.hashtags,
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(normalizedQuery);
  });
}

export function summarizeProjectMetrics(project: MeetingProject): {
  totalReels: number;
  readyOrPublished: number;
  captacaoCount: number;
  totalClipSec: number;
} {
  return project.reels.reduce(
    (acc, reel) => {
      acc.totalReels += 1;
      if (reel.status === 'pronto' || reel.status === 'publicado') {
        acc.readyOrPublished += 1;
      }
      if (reel.objective === 'captacao') {
        acc.captacaoCount += 1;
      }
      acc.totalClipSec += Math.max(0, reel.endSec - reel.startSec);
      return acc;
    },
    { totalReels: 0, readyOrPublished: 0, captacaoCount: 0, totalClipSec: 0 }
  );
}

export function sanitizeFileSlug(value: string): string {
  return (
    value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'reel'
  );
}

export function buildExportPackageMarkdown(project: MeetingProject): string {
  const lines: string[] = [
    `# ${project.title}`,
    `Duração original: ${formatTimecode(project.durationSec)} | Fonte: ${project.sourceFileName}`,
    `Público-alvo: ${project.targetAudience}`,
    '',
    '## Resumo executivo',
    project.summary,
    '',
    '## Principais pontos da reunião',
    ...project.keyTakeaways.map((t) => `- ${t}`),
    '',
    '## Roteiros e legendas de Reels',
  ];

  project.reels.forEach((reel, index) => {
    lines.push(
      '',
      `### ${index + 1}. ${reel.title}`,
      `Trecho: ${formatTimecode(reel.startSec)} – ${formatTimecode(reel.endSec)} (${formatDurationLabel(reel.endSec - reel.startSec)})`,
      `Objetivo: ${reel.objective} | Publicação sugerida: ${reel.scheduledDay} às ${reel.scheduledTime}`,
      `Gancho (3s): ${reel.hookText}`,
      '',
      'Legenda Instagram:',
      formatInstagramCaption(reel)
    );
  });

  return lines.join('\n');
}
