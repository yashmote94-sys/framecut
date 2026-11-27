import React from 'react';

export type StudioView = 'studio' | 'live' | 'editor' | 'templates' | 'exports';

interface TopBarProps {
  activeView: StudioView;
  onNavigate: (view: StudioView) => void;
  onNewProject: () => void;
  exportCount: number;
  hasActiveProject: boolean;
  isLiveMonitoring?: boolean;
}

export const TopBar: React.FC<TopBarProps> = ({
  activeView,
  onNavigate,
  onNewProject,
  exportCount,
  hasActiveProject,
  isLiveMonitoring,
}) => {
  const navItems: { id: StudioView; label: string; disabled?: boolean }[] = [
    { id: 'studio', label: 'Studio' },
    { id: 'live', label: isLiveMonitoring ? 'Capturing (Active)' : 'Auto-Capture' },
    { id: 'editor', label: 'Clip Editor', disabled: !hasActiveProject },
    { id: 'templates', label: 'Templates' },
    { id: 'exports', label: exportCount > 0 ? `Exports (${exportCount})` : 'Exports' },
  ];

  return (
    <header className="sticky top-0 z-30 h-16 border-b border-white/10 bg-[#090A0D]/95 backdrop-blur-md">
      <div className="mx-auto flex h-full max-w-[1520px] items-center justify-between gap-8 px-6">
        {/* Zone 1: Single-element Brand Wordmark */}
        <button
          type="button"
          onClick={() => onNavigate('studio')}
          className="font-display text-xl font-bold tracking-tight text-white whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B8FF3B] rounded"
        >
          FrameCut
        </button>

        {/* Zone 2: Clean single-line text navigation links */}
        <nav aria-label="Primary Navigation" className="hidden md:flex items-center gap-7">
          {navItems.map((item) => {
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                disabled={item.disabled}
                onClick={() => onNavigate(item.id)}
                className={`relative py-2 text-sm font-medium whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#B8FF3B] rounded ${
                  item.disabled
                    ? 'text-slate-600 cursor-not-allowed'
                    : isActive
                    ? 'text-white'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {item.label}
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 -bottom-[17px] h-[2px] bg-[#B8FF3B]"
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single Primary Action */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onNewProject}
            className="px-4 py-2 text-xs font-semibold text-[#090A0D] bg-[#B8FF3B] rounded-lg hover:bg-[#c8ff63] active:scale-[0.98] transition-all whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            New Video
          </button>
        </div>
      </div>
    </header>
  );
};
