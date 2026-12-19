import React, { useEffect, useRef, useState } from 'react';
import { Play, Pause, RotateCcw, Volume2, VolumeX, Upload } from 'lucide-react';
import type { ReelClip } from '../types';
import { OBJECTIVE_LABELS } from '../types';
import { formatTimecode, getActiveCueText } from '../utils/meetingMath';

interface ReelPreviewPlayerProps {
  reel: ReelClip;
  videoUrl: string | null;
  onAttachVideoFile: (file: File) => void;
  elapsedSec: number;
  onElapsedChange: (sec: number) => void;
}

export const ReelPreviewPlayer: React.FC<ReelPreviewPlayerProps> = ({
  reel,
  videoUrl,
  onAttachVideoFile,
  elapsedSec,
  onElapsedChange,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const attachInputRef = useRef<HTMLInputElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [imageError, setImageError] = useState(false);

  const clipDuration = Math.max(1, reel.endSec - reel.startSec);
  const safeElapsed = Math.max(0, Math.min(elapsedSec, clipDuration));
  const panRatio = ((reel.panX + 100) / 200) * 100;

  useEffect(() => {
    setImageError(false);
    setIsPlaying(false);
    onElapsedChange(0);
    if (videoRef.current && videoUrl) {
      videoRef.current.pause();
      videoRef.current.currentTime = reel.startSec;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reel.id, reel.startSec, reel.endSec, videoUrl]);

  // Simulated playback timer when no local video file is attached (e.g., sample project)
  useEffect(() => {
    if (!isPlaying || videoUrl) return;
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dt = (now - lastTs) / 1000;
      lastTs = now;
      onElapsedChange(Math.min(clipDuration, safeElapsed + dt));
      if (safeElapsed + dt >= clipDuration) {
        setIsPlaying(false);
        return;
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, videoUrl, safeElapsed, clipDuration, onElapsedChange]);

  const handleTogglePlay = async () => {
    if (videoUrl && videoRef.current) {
      const v = videoRef.current;
      if (isPlaying) {
        v.pause();
        setIsPlaying(false);
      } else {
        if (v.currentTime < reel.startSec || v.currentTime >= reel.endSec - 0.1) {
          v.currentTime = reel.startSec;
          onElapsedChange(0);
        }
        try {
          await v.play();
          setIsPlaying(true);
        } catch {
          setIsPlaying(false);
        }
      }
      return;
    }

    if (safeElapsed >= clipDuration - 0.1) {
      onElapsedChange(0);
    }
    setIsPlaying((prev) => !prev);
  };

  const handleRestart = () => {
    onElapsedChange(0);
    if (videoUrl && videoRef.current) {
      videoRef.current.currentTime = reel.startSec;
    }
  };

  const handleScrub = (nextSec: number) => {
    const clamped = Math.max(0, Math.min(nextSec, clipDuration));
    onElapsedChange(clamped);
    if (videoUrl && videoRef.current) {
      videoRef.current.currentTime = reel.startSec + clamped;
    }
  };

  const handleVideoTimeUpdate = () => {
    if (!videoRef.current) return;
    const rel = videoRef.current.currentTime - reel.startSec;
    if (rel >= clipDuration) {
      videoRef.current.pause();
      setIsPlaying(false);
      onElapsedChange(clipDuration);
      return;
    }
    onElapsedChange(Math.max(0, rel));
  };

  const activeCue = getActiveCueText(reel, safeElapsed);
  const showHookNow = reel.showHookBanner && safeElapsed <= Math.min(4.5, clipDuration * 0.45);
  const showCtaNow = reel.showCtaCard && safeElapsed >= Math.max(0, clipDuration - 6);

  return (
    <div className="flex flex-col items-center gap-4">
      <div className="w-full max-w-[330px] sm:max-w-[350px] bg-[#111110] rounded-2xl p-3 border border-[#2A2A27]">
        {/* 9:16 Viewport */}
        <div
          className="relative w-full aspect-[9/16] rounded-xl overflow-hidden bg-[#1A1A18] select-none"
          data-testid="reel-preview-stage"
        >
          {videoUrl ? (
            <>
              {(reel.framingMode === 'blur' || reel.framingMode === 'split') && (
                <video
                  src={videoUrl}
                  muted
                  playsInline
                  aria-hidden="true"
                  className="absolute inset-0 w-full h-full object-cover blur-2xl scale-110 opacity-55"
                />
              )}
              <video
                ref={videoRef}
                src={videoUrl}
                muted={isMuted}
                playsInline
                onTimeUpdate={handleVideoTimeUpdate}
                onEnded={() => setIsPlaying(false)}
                className={
                  reel.framingMode === 'blur'
                    ? 'relative z-10 w-full h-full object-contain'
                    : reel.framingMode === 'split'
                    ? 'relative z-10 w-full h-full object-contain pb-16'
                    : 'w-full h-full object-cover'
                }
                style={
                  reel.framingMode === 'crop'
                    ? { objectPosition: `${panRatio}% 50%` }
                    : undefined
                }
              />
            </>
          ) : reel.previewImageUrl && !imageError ? (
            <>
              {(reel.framingMode === 'blur' || reel.framingMode === 'split') && (
                <img
                  src={reel.previewImageUrl}
                  alt=""
                  referrerPolicy="no-referrer"
                  aria-hidden="true"
                  className="absolute inset-0 w-full h-full object-cover blur-2xl scale-110 opacity-55"
                />
              )}
              <img
                src={reel.previewImageUrl}
                alt={reel.title}
                referrerPolicy="no-referrer"
                onError={() => setImageError(true)}
                className={
                  reel.framingMode === 'blur'
                    ? 'relative z-10 w-full h-full object-contain transition-transform duration-300'
                    : reel.framingMode === 'split'
                    ? 'relative z-10 w-full h-full object-contain pb-12 transition-transform duration-300'
                    : 'w-full h-full object-cover transition-transform duration-300'
                }
                style={{
                  objectPosition: `${panRatio}% 50%`,
                  transform: isPlaying ? 'scale(1.03)' : 'scale(1)',
                }}
              />
            </>
          ) : (
            <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-gradient-to-b from-[#232320] to-[#121210] text-neutral-200">
              <p className="text-xs font-medium text-neutral-400 mb-2">
                {OBJECTIVE_LABELS[reel.objective]}
              </p>
              <p className="text-base font-semibold leading-snug">{reel.title}</p>
            </div>
          )}

          {/* Subtle readability scrims */}
          <div className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-black/65 via-black/25 to-transparent z-20" />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-56 bg-gradient-to-t from-black/85 via-black/45 to-transparent z-20" />

          {/* Top quiet overlay metadata */}
          <div className="absolute top-3 inset-x-3 flex items-center justify-between text-[11px] text-white/90 z-30">
            <span className="font-mono tabular-nums">
              {formatTimecode(reel.startSec)} – {formatTimecode(reel.endSec)}
            </span>
            <span>{OBJECTIVE_LABELS[reel.objective]}</span>
          </div>

          {/* 3s Hook Overlay */}
          {showHookNow && reel.hookText && (
            <div className="absolute top-12 inset-x-3 z-30">
              <div className="bg-[#141413]/85 backdrop-blur-sm text-white text-center px-3.5 py-2.5 rounded-xl text-[13px] font-semibold leading-snug">
                {reel.hookText}
              </div>
            </div>
          )}

          {/* Active Subtitle Caption */}
          {reel.showCaptions && activeCue && (
            <div className="absolute bottom-20 inset-x-4 z-30 flex justify-center">
              <p
                className={
                  reel.captionStyle === 'contraste'
                    ? 'bg-[#F7D046] text-[#141413] font-bold text-center text-[13.5px] leading-snug px-3 py-1.5 rounded-lg'
                    : reel.captionStyle === 'minimal'
                    ? 'text-white font-semibold text-center text-[13.5px] leading-snug drop-shadow-[0_2px_6px_rgba(0,0,0,0.9)]'
                    : 'bg-[#141413]/88 text-white font-semibold text-center text-[13px] leading-snug px-3 py-1.5 rounded-lg'
                }
              >
                {activeCue}
              </p>
            </div>
          )}

          {/* Closing CTA Card */}
          {showCtaNow && reel.ctaText && (
            <div className="absolute bottom-4 inset-x-4 z-30">
              <div className="bg-[#D9381E] text-white text-center px-3 py-2 rounded-lg text-[11.5px] font-semibold leading-tight">
                {reel.ctaText}
              </div>
            </div>
          )}

          {/* Play overlay button when paused and clicking center */}
          <button
            type="button"
            onClick={handleTogglePlay}
            aria-label={isPlaying ? 'Pausar prévia do Reel' : 'Reproduzir prévia do Reel'}
            className="absolute inset-0 z-20 flex items-center justify-center group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
          >
            {!isPlaying && (
              <span className="w-12 h-12 rounded-full bg-[#141413]/75 text-white flex items-center justify-center transition-transform duration-150 group-hover:scale-105">
                <Play className="w-5 h-5 ml-0.5" fill="currentColor" />
              </span>
            )}
          </button>
        </div>

        {/* Transport Bar */}
        <div className="mt-3 px-1 flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <input
              type="range"
              min={0}
              max={clipDuration}
              step={0.1}
              value={safeElapsed}
              onChange={(e) => handleScrub(Number(e.target.value))}
              aria-label="Posição de reprodução do Reel"
              className="studio-range-dark flex-1"
            />
          </div>
          <div className="flex items-center justify-between text-neutral-300">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleTogglePlay}
                aria-label={isPlaying ? 'Pausar' : 'Reproduzir'}
                className="p-1.5 rounded-md hover:bg-white/10 text-white transition-colors"
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={handleRestart}
                aria-label="Voltar ao início do corte"
                className="p-1.5 rounded-md hover:bg-white/10 transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
              {videoUrl && (
                <button
                  type="button"
                  onClick={() => setIsMuted((m) => !m)}
                  aria-label={isMuted ? 'Ativar áudio' : 'Silenciar áudio'}
                  className="p-1.5 rounded-md hover:bg-white/10 transition-colors"
                >
                  {isMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                </button>
              )}
            </div>
            <span className="font-mono text-[11px] tabular-nums text-neutral-400">
              {formatTimecode(safeElapsed)} / {formatTimecode(clipDuration)}
            </span>
          </div>
        </div>
      </div>

      {/* Subtle local video attach option */}
      <input
        ref={attachInputRef}
        type="file"
        accept="video/*"
        className="hidden"
        onChange={(e) => {
          const picked = e.target.files?.[0];
          if (picked) {
            onAttachVideoFile(picked);
            e.target.value = '';
          }
        }}
      />
      <button
        type="button"
        onClick={() => attachInputRef.current?.click()}
        className="inline-flex items-center gap-2 text-xs font-medium text-[#52524D] hover:text-[#141413] transition-colors whitespace-nowrap shrink-0"
      >
        <Upload className="w-3.5 h-3.5" />
        <span>{videoUrl ? 'Trocar arquivo de vídeo local' : 'Anexar vídeo local para prévia real'}</span>
      </button>
    </div>
  );
};
