import type { ReelClip } from '../types';
import { getActiveCueText, sanitizeFileSlug } from './meetingMath';

export interface ExportCanvasProgress {
  progress: number; // 0 to 1
  label: string;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function paintOverlays(
  ctx: CanvasRenderingContext2D,
  reel: ReelClip,
  elapsedSec: number,
  clipDuration: number,
  width: number,
  height: number
) {
  // Subtle bottom gradient scrim so subtitles remain crisp
  const grad = ctx.createLinearGradient(0, height * 0.55, 0, height);
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(1, 'rgba(0,0,0,0.78)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, height * 0.55, width, height * 0.45);

  if (reel.showHookBanner && elapsedSec <= Math.min(4.5, clipDuration * 0.45) && reel.hookText) {
    const topGrad = ctx.createLinearGradient(0, 0, 0, height * 0.34);
    topGrad.addColorStop(0, 'rgba(0,0,0,0.78)');
    topGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, width, height * 0.34);

    ctx.font = '700 34px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    const lines = wrapTextLines(ctx, reel.hookText, width - 96);
    const boxH = lines.length * 44 + 34;
    ctx.fillStyle = 'rgba(20, 20, 19, 0.86)';
    drawRoundedRect(ctx, 42, 84, width - 84, boxH, 16);
    ctx.fill();

    ctx.fillStyle = '#FFFFFF';
    lines.forEach((line, idx) => {
      ctx.fillText(line, width / 2, 128 + idx * 44);
    });
  }

  if (reel.showCaptions) {
    const activeCue = getActiveCueText(reel, elapsedSec);
    if (activeCue) {
      const isContraste = reel.captionStyle === 'contraste';
      const isMinimal = reel.captionStyle === 'minimal';
      ctx.font = isMinimal
        ? '600 30px "DM Sans", sans-serif'
        : '700 34px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      const lines = wrapTextLines(ctx, activeCue, width - 108);
      const lineHeight = isMinimal ? 40 : 44;
      const baseY = height - 210 - (lines.length - 1) * lineHeight;

      if (!isMinimal) {
        const padX = 26;
        const padY = 18;
        const blockW = Math.min(width - 72, Math.max(...lines.map((l) => ctx.measureText(l).width)) + padX * 2);
        const blockH = lines.length * lineHeight + padY * 2;
        ctx.fillStyle = isContraste ? '#F7D046' : 'rgba(20, 20, 19, 0.88)';
        drawRoundedRect(ctx, (width - blockW) / 2, baseY - 38 - padY + 8, blockW, blockH, 14);
        ctx.fill();
      }

      ctx.fillStyle = isContraste ? '#141413' : '#FFFFFF';
      lines.forEach((line, idx) => {
        ctx.fillText(line, width / 2, baseY + idx * lineHeight);
      });
    }
  }

  if (reel.showCtaCard && elapsedSec >= Math.max(0, clipDuration - 5) && reel.ctaText) {
    ctx.fillStyle = '#D9381E';
    drawRoundedRect(ctx, 56, height - 138, width - 112, 74, 14);
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 22px "DM Sans", sans-serif';
    ctx.textAlign = 'center';
    const ctaLines = wrapTextLines(ctx, reel.ctaText, width - 148).slice(0, 2);
    const startY = ctaLines.length === 1 ? height - 94 : height - 108;
    ctaLines.forEach((l, i) => ctx.fillText(l, width / 2, startY + i * 26));
  }
}

export async function exportReelViaCanvas(
  videoUrl: string,
  reel: ReelClip,
  onProgress: (p: ExportCanvasProgress) => void
): Promise<void> {
  const width = 720;
  const height = 1280;
  const clipDuration = Math.max(3, reel.endSec - reel.startSec);

  const video = document.createElement('video');
  video.src = videoUrl;
  video.crossOrigin = 'anonymous';
  video.playsInline = true;
  video.preload = 'auto';

  await new Promise<void>((resolve, reject) => {
    video.onloadedmetadata = () => resolve();
    video.onerror = () => reject(new Error('Não foi possível abrir o vídeo para exportação.'));
  });

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Navegador não suporta renderização Canvas.');

  video.currentTime = reel.startSec;
  await new Promise<void>((resolve) => {
    video.onseeked = () => resolve();
  });

  const stream = canvas.captureStream(30);
  // Capture source audio if available
  try {
    const mediaEl = video as HTMLVideoElement & {
      captureStream?: () => MediaStream;
      mozCaptureStream?: () => MediaStream;
    };
    const vStream = mediaEl.captureStream?.() || mediaEl.mozCaptureStream?.();
    if (vStream) {
      vStream.getAudioTracks().forEach((track) => stream.addTrack(track));
    }
  } catch {
    // Silent fallback if browser blocks captureStream audio
  }

  const mimeCandidates = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  const chosenMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';
  const recorder = new MediaRecorder(stream, { mimeType: chosenMime, videoBitsPerSecond: 3_500_000 });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data.size > 0) chunks.push(ev.data);
  };

  const panRatio = (reel.panX + 100) / 200;

  return new Promise<void>((resolve, reject) => {
    recorder.onstop = () => {
      const blob = new Blob(chunks, { type: chosenMime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${sanitizeFileSlug(reel.title)}-9x16.webm`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      video.pause();
      video.removeAttribute('src');
      video.load();
      resolve();
    };
    recorder.onerror = () => reject(new Error('Erro durante a gravação do Reel.'));

    recorder.start();
    video.play().catch(reject);

    const drawFrame = () => {
      const elapsed = Math.max(0, video.currentTime - reel.startSec);
      const ratio = Math.min(1, elapsed / clipDuration);
      onProgress({ progress: ratio, label: `Renderizando ${Math.round(ratio * 100)}%` });

      ctx.fillStyle = '#111110';
      ctx.fillRect(0, 0, width, height);

      const vw = video.videoWidth || 1280;
      const vh = video.videoHeight || 720;

      if (reel.framingMode === 'blur') {
        const bgScale = Math.max(width / vw, height / vh);
        const bw = vw * bgScale;
        const bh = vh * bgScale;
        ctx.save();
        ctx.filter = 'blur(22px) brightness(0.65)';
        ctx.drawImage(video, (width - bw) / 2, (height - bh) / 2, bw, bh);
        ctx.restore();

        const fgScale = Math.min(width / vw, height / vh);
        const fw = vw * fgScale;
        const fh = vh * fgScale;
        ctx.drawImage(video, (width - fw) / 2, (height - fh) / 2, fw, fh);
      } else if (reel.framingMode === 'split') {
        const bgScale = Math.max(width / vw, height / vh);
        const bw = vw * bgScale;
        const bh = vh * bgScale;
        ctx.save();
        ctx.filter = 'blur(20px) brightness(0.45)';
        ctx.drawImage(video, (width - bw) / 2, (height - bh) / 2, bw, bh);
        ctx.restore();

        const fgScale = width / vw;
        const fw = width;
        const fh = vh * fgScale;
        ctx.drawImage(video, 0, (height - fh) / 2 - 40, fw, fh);
      } else {
        const scale = Math.max(width / vw, height / vh);
        const sw = vw * scale;
        const sh = vh * scale;
        const dx = (width - sw) * panRatio;
        const dy = (height - sh) / 2;
        ctx.drawImage(video, dx, dy, sw, sh);
      }

      paintOverlays(ctx, reel, elapsed, clipDuration, width, height);

      if (video.ended || elapsed >= clipDuration) {
        onProgress({ progress: 1, label: 'Finalizando arquivo...' });
        recorder.stop();
        return;
      }
      requestAnimationFrame(drawFrame);
    };

    requestAnimationFrame(drawFrame);
  });
}

export function triggerTextDownload(content: string, fileName: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2500);
}
