import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutGrid,
  Clapperboard,
  CalendarDays,
  FolderOpen,
  Plus,
  Download,
  Menu,
  X,
} from 'lucide-react';
import type { AppView, MeetingProject, ReelClip } from './types';
import { OBJECTIVE_LABELS, STATUS_LABELS } from './types';
import { SAMPLE_MEETING_PROJECT } from './data/sampleProject';
import {
  buildExportPackageMarkdown,
  formatDurationLabel,
  formatTimecode,
  sanitizeFileSlug,
  summarizeProjectMetrics,
} from './utils/meetingMath';
import { triggerTextDownload } from './utils/canvasExporter';
import { MeetingTimeline } from './components/MeetingTimeline';
import { ReelPreviewPlayer } from './components/ReelPreviewPlayer';
import { ReelInspector } from './components/ReelInspector';
import { NewMeetingModal } from './components/NewMeetingModal';
import { ReelsLibraryView } from './components/ReelsLibraryView';
import { CalendarView } from './components/CalendarView';
import { MeetingsLibraryView } from './components/MeetingsLibraryView';

const STORAGE_KEY = 'cortelab_projects_v1';

function loadInitialProjects(): MeetingProject[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [SAMPLE_MEETING_PROJECT];
    const parsed = JSON.parse(raw) as MeetingProject[];
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return [SAMPLE_MEETING_PROJECT];
}

const NAV_ITEMS: Array<{ id: AppView; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'estudio', label: 'Estúdio', icon: Clapperboard },
  { id: 'reels', label: 'Reels', icon: LayoutGrid },
  { id: 'calendario', label: 'Calendário', icon: CalendarDays },
  { id: 'reunioes', label: 'Reuniões', icon: FolderOpen },
];

export default function App() {
  const [projects, setProjects] = useState<MeetingProject[]>(loadInitialProjects);
  const [activeProjectId, setActiveProjectId] = useState<string>(() => {
    const list = loadInitialProjects();
    return list[0]?.id || SAMPLE_MEETING_PROJECT.id;
  });
  const [activeView, setActiveView] = useState<AppView>('estudio');
  const [activeReelId, setActiveReelId] = useState<string>(() => {
    const list = loadInitialProjects();
    return list[0]?.reels[0]?.id || '';
  });
  const [previewElapsedSec, setPreviewElapsedSec] = useState(0);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Local object URLs per project ID (never persisted in localStorage)
  const [localVideoUrls, setLocalVideoUrls] = useState<Record<string, string>>({});
  const objectUrlsRef = useRef<string[]>([]);

  useEffect(() => {
    return () => {
      objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  useEffect(() => {
    try {
      // Avoid persisting temporary server upload IDs across reloads if invalid
      localStorage.setItem(STORAGE_KEY, JSON.stringify(projects));
    } catch {
      // ignore quota errors
    }
  }, [projects]);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) || projects[0],
    [projects, activeProjectId]
  );

  const activeReel = useMemo(() => {
    if (!activeProject || activeProject.reels.length === 0) return null;
    return (
      activeProject.reels.find((r) => r.id === activeReelId) || activeProject.reels[0]
    );
  }, [activeProject, activeReelId]);

  const metrics = useMemo(
    () => summarizeProjectMetrics(activeProject),
    [activeProject]
  );

  const handleUpdateReel = (reelId: string, patch: Partial<ReelClip>) => {
    setProjects((prev) =>
      prev.map((proj) => {
        if (proj.id !== activeProject.id) return proj;
        return {
          ...proj,
          reels: proj.reels.map((r) => (r.id === reelId ? { ...r, ...patch } : r)),
        };
      })
    );
  };

  const handleAttachVideoFile = (file: File) => {
    const url = URL.createObjectURL(file);
    objectUrlsRef.current.push(url);
    setLocalVideoUrls((prev) => ({ ...prev, [activeProject.id]: url }));
  };

  const handleProjectCreated = (project: MeetingProject, localVideoFile?: File) => {
    setProjects((prev) => [project, ...prev]);
    setActiveProjectId(project.id);
    setActiveReelId(project.reels[0]?.id || '');
    setActiveView('estudio');
    setPreviewElapsedSec(0);
    if (localVideoFile) {
      const url = URL.createObjectURL(localVideoFile);
      objectUrlsRef.current.push(url);
      setLocalVideoUrls((prev) => ({ ...prev, [project.id]: url }));
    }
  };

  const handleSelectProject = (projectId: string) => {
    const target = projects.find((p) => p.id === projectId);
    if (!target) return;
    setActiveProjectId(target.id);
    setActiveReelId(target.reels[0]?.id || '');
    setActiveView('estudio');
    setPreviewElapsedSec(0);
  };

  const handleDeleteProject = (projectId: string) => {
    setProjects((prev) => {
      const remaining = prev.filter((p) => p.id !== projectId);
      if (remaining.length === 0) return [SAMPLE_MEETING_PROJECT];
      if (activeProjectId === projectId) {
        setActiveProjectId(remaining[0].id);
        setActiveReelId(remaining[0].reels[0]?.id || '');
      }
      return remaining;
    });
  };

  const handleOpenInStudio = (reelId: string) => {
    setActiveReelId(reelId);
    setActiveView('estudio');
    setPreviewElapsedSec(0);
  };

  const handleExportPackage = () => {
    const md = buildExportPackageMarkdown(activeProject);
    triggerTextDownload(
      md,
      `${sanitizeFileSlug(activeProject.title)}-pacote-reels.md`,
      'text/markdown;charset=utf-8'
    );
  };

  const currentLocalVideoUrl = localVideoUrls[activeProject.id] || null;

  return (
    <div className="min-h-screen flex bg-[#F6F6F3] text-[#141413]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-60 lg:shrink-0 bg-white border-r border-[#E4E4E0] sticky top-0 h-screen">
        <div className="px-6 py-5 border-b border-[#EFEFEB]">
          <a
            href="#estudio"
            onClick={(e) => {
              e.preventDefault();
              setActiveView('estudio');
            }}
            className="font-display text-xl font-extrabold tracking-tight text-[#141413] whitespace-nowrap shrink-0"
          >
            CorteLab
          </a>
        </div>

        <nav aria-label="Navegação principal" className="px-3 pt-4 space-y-0.5 flex-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveView(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-[#F2F2ED] text-[#141413]'
                    : 'text-[#5E5E59] hover:bg-[#F7F7F4] hover:text-[#141413]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-5 border-t border-[#EFEFEB] text-xs text-[#6B6B65] space-y-1">
          <p className="font-medium text-[#141413] truncate">{activeProject.title}</p>
          <p className="font-mono tabular-nums">
            {formatDurationLabel(activeProject.durationSec)} · {metrics.totalReels} Reels
          </p>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-64 max-w-[82vw] bg-white h-full border-r border-[#E4E4E0] flex flex-col z-10">
            <div className="px-5 py-4 border-b border-[#EFEFEB] flex items-center justify-between">
              <span className="font-display text-lg font-extrabold tracking-tight text-[#141413]">
                CorteLab
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Fechar menu"
                className="p-1.5 rounded-md text-[#5E5E59] hover:bg-[#F3F3EF]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4">
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setIsModalOpen(true);
                }}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-lg bg-[#141413] text-white"
              >
                <Plus className="w-4 h-4" />
                <span>Nova reunião</span>
              </button>
            </div>
            <nav className="px-3 space-y-0.5">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activeView === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveView(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-3 text-sm font-medium rounded-lg ${
                      isActive ? 'bg-[#F2F2ED] text-[#141413]' : 'text-[#5E5E59]'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract */}
        <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 bg-white/95 backdrop-blur-sm border-b border-[#E4E4E0] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Abrir menu de navegação"
              className="lg:hidden p-2 -ml-2 rounded-lg text-[#3F3F3B] hover:bg-[#F3F3EF]"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="hidden sm:inline text-[#6B6B65] whitespace-nowrap shrink-0">
                {NAV_ITEMS.find((n) => n.id === activeView)?.label}
              </span>
              <span className="hidden sm:inline text-[#C4C4BC]" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-[#141413] truncate">
                {activeProject.title}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleExportPackage}
              className="hidden sm:inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-medium rounded-lg border border-[#D8D8D1] text-[#141413] hover:bg-[#F6F6F3] transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar pacote</span>
            </button>
            <button
              type="button"
              onClick={() => setIsModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-[#141413] text-white hover:bg-[#2A2A27] transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Nova reunião</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto space-y-6">
          {activeView === 'estudio' && activeReel && (
            <>
              {/* Quiet Meeting Overview Row */}
              <section className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
                <div className="max-w-2xl">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#6B6B65] mb-1.5">
                    <span>{activeProject.isSample ? 'Reunião de exemplo' : 'Reunião analisada'}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {formatDurationLabel(activeProject.durationSec)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{metrics.totalReels} Reels</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      {metrics.captacaoCount} de captação
                    </span>
                  </div>
                  <h1 className="text-2xl sm:text-[26px] font-bold tracking-tight text-[#141413] [text-wrap:balance]">
                    {activeProject.title}
                  </h1>
                  <p className="text-sm text-[#52524D] mt-1.5 leading-relaxed">
                    {activeProject.summary}
                  </p>
                </div>

                <div className="flex items-center gap-6 shrink-0 border-t lg:border-t-0 lg:border-l border-[#E4E4E0] pt-3 lg:pt-0 lg:pl-6 text-xs">
                  <div>
                    <p className="text-[#74746E]">Duração total</p>
                    <p className="font-mono text-base font-semibold tabular-nums text-[#141413] mt-0.5">
                      {formatTimecode(activeProject.durationSec)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[#74746E]">Prontos</p>
                    <p className="font-mono text-base font-semibold tabular-nums text-[#141413] mt-0.5">
                      {metrics.readyOrPublished}/{metrics.totalReels}
                    </p>
                  </div>
                  <div>
                    <p className="text-[#74746E]">Tempo de corte</p>
                    <p className="font-mono text-base font-semibold tabular-nums text-[#141413] mt-0.5">
                      {formatDurationLabel(metrics.totalClipSec)}
                    </p>
                  </div>
                </div>
              </section>

              {/* Full Meeting Timeline */}
              <MeetingTimeline
                durationSec={activeProject.durationSec}
                reels={activeProject.reels}
                activeReelId={activeReel.id}
                onSelectReel={(id) => {
                  setActiveReelId(id);
                  setPreviewElapsedSec(0);
                }}
              />

              {/* Studio Split: Highlights Rail | 9:16 Monitor | Inspector */}
              <section className="grid grid-cols-1 xl:grid-cols-[290px_360px_1fr] gap-5 items-start">
                {/* Highlights Rail */}
                <div className="bg-white border border-[#E4E4E0] rounded-xl overflow-hidden">
                  <div className="px-4 py-3.5 border-b border-[#EFEFEB] flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-[#141413]">
                      Destaques ({activeProject.reels.length})
                    </h2>
                    <button
                      type="button"
                      onClick={() => setActiveView('reels')}
                      className="text-xs font-medium text-[#5E5E59] hover:text-[#141413] transition-colors"
                    >
                      Ver tabela
                    </button>
                  </div>
                  <div className="divide-y divide-[#EFEFEB] max-h-[600px] overflow-y-auto">
                    {activeProject.reels.map((reel) => {
                      const isActive = reel.id === activeReel.id;
                      return (
                        <button
                          key={reel.id}
                          type="button"
                          onClick={() => {
                            setActiveReelId(reel.id);
                            setPreviewElapsedSec(0);
                          }}
                          aria-pressed={isActive}
                          className={`w-full text-left px-4 py-3.5 transition-colors ${
                            isActive
                              ? 'bg-[#F5F5F0]'
                              : 'hover:bg-[#FAFAF8]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px] mb-1">
                            <span
                              className={`font-mono tabular-nums font-medium ${
                                isActive ? 'text-[#D9381E]' : 'text-[#6B6B65]'
                              }`}
                            >
                              {formatTimecode(reel.startSec)} – {formatTimecode(reel.endSec)}
                            </span>
                            <span className="text-[#6B6B65]">{STATUS_LABELS[reel.status]}</span>
                          </div>
                          <p className="text-[13.5px] font-semibold text-[#141413] leading-snug">
                            {reel.order}. {reel.title}
                          </p>
                          <p className="text-xs text-[#6B6B65] mt-1">
                            {OBJECTIVE_LABELS[reel.objective]} · Retenção{' '}
                            {reel.retentionLevel === 'media' ? 'média' : 'alta'}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 9:16 Monitor Stage */}
                <div className="xl:sticky xl:top-20">
                  <ReelPreviewPlayer
                    reel={activeReel}
                    videoUrl={currentLocalVideoUrl}
                    onAttachVideoFile={handleAttachVideoFile}
                    elapsedSec={previewElapsedSec}
                    onElapsedChange={setPreviewElapsedSec}
                  />
                </div>

                {/* Editor & Instagram Inspector */}
                <div className="min-w-0">
                  <ReelInspector
                    project={activeProject}
                    reel={activeReel}
                    localVideoUrl={currentLocalVideoUrl}
                    onUpdateReel={handleUpdateReel}
                    onSeekPreview={(offset) => setPreviewElapsedSec(offset)}
                  />
                </div>
              </section>

              {/* Key Takeaways Strip */}
              {activeProject.keyTakeaways.length > 0 && (
                <section className="bg-white border border-[#E4E4E0] rounded-xl p-5 sm:p-6">
                  <h2 className="text-sm font-semibold text-[#141413] mb-3">
                    Principais pontos identificados na reunião
                  </h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                    {activeProject.keyTakeaways.map((point, idx) => (
                      <div key={idx} className="space-y-1">
                        <span className="font-mono text-xs tabular-nums text-[#D9381E]">
                          0{idx + 1}.
                        </span>
                        <p className="text-sm text-[#3A3A36] leading-relaxed">{point}</p>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}

          {activeView === 'reels' && (
            <ReelsLibraryView
              project={activeProject}
              onOpenInStudio={handleOpenInStudio}
              onUpdateReel={handleUpdateReel}
            />
          )}

          {activeView === 'calendario' && (
            <CalendarView
              project={activeProject}
              onUpdateReel={handleUpdateReel}
              onOpenInStudio={handleOpenInStudio}
            />
          )}

          {activeView === 'reunioes' && (
            <MeetingsLibraryView
              projects={projects}
              activeProjectId={activeProject.id}
              onSelectProject={handleSelectProject}
              onDeleteProject={handleDeleteProject}
              onOpenNewMeeting={() => setIsModalOpen(true)}
            />
          )}
        </main>
      </div>

      <NewMeetingModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onProjectCreated={handleProjectCreated}
      />
    </div>
  );
}
