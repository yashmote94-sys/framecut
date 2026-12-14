import React from 'react';
import { Loader2, LogOut, Youtube } from 'lucide-react';
import type { LinkedYouTubeChannel } from '../types/studio';

export type StudioView = 'studio' | 'live' | 'editor' | 'templates' | 'exports';

interface TopBarProps {
  activeView: StudioView;
  onNavigate: (view: StudioView) => void;
  onNewProject: () => void;
  exportCount: number;
  hasActiveProject: boolean;
  isLiveMonitoring?: boolean;
  ytChannel: LinkedYouTubeChannel | null;
  ytConnecting: boolean;
  onConnectYouTube: () => void;
  onDisconnectYouTube: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  activeView,
  onNavigate,
  onNewProject,
  exportCount,
  hasActiveProject,
  isLiveMonitoring,
  ytChannel,
  ytConnecting,
  onConnectYouTube,
  onDisconnectYouTube,
}) => {
  const navItems: { id: StudioView; label: string; disabled?: boolean }[] = [
    { id: 'studio', label: 'Studio' },
    { id: 'live', label: isLiveMonitoring ? 'Capturing (Active)' : 'Auto-Capture' },
    { id: 'editor', label: 'Clip Editor', disabled: !hasActiveProject },
    { id: 'templates', label: 'Templates' },
    { id: 'exports', label: exportCount > 0 ? `Exports (${exportCount})` : 'Exports' },
  ];

  return (
    <header className="sticky top-0 z-30 border-b border-white/10 bg-[#090A0D]/95 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-[1520px] items-center justify-between gap-4 px-6">
        {/* Zone 1: Brand Wordmark */}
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

        {/* Zone 3: Google / YouTube Account + Primary Action */}
        <div className="flex items-center gap-2.5 shrink-0">
          {ytChannel ? (
            <div className="flex items-center gap-2 rounded-lg border border-white/15 bg-[#12141A] pl-2 pr-1.5 py-1">
              {ytChannel.thumbnailUrl ? (
                <img
                  src={ytChannel.thumbnailUrl}
                  alt={ytChannel.title}
                  className="h-6 w-6 rounded-full object-cover border border-white/15 shrink-0"
                />
              ) : (
                <Youtube className="h-4 w-4 text-red-500 shrink-0" />
              )}
              <span
                title={ytChannel.userEmail ? `${ytChannel.title} (${ytChannel.userEmail})` : ytChannel.title}
                className="hidden sm:inline max-w-[130px] truncate text-xs font-medium text-white"
              >
                {ytChannel.title}
              </span>
              <button
                type="button"
                onClick={onDisconnectYouTube}
                title="Sign out of Google / YouTube"
                aria-label="Sign out of Google / YouTube"
                className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-white transition-colors"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onConnectYouTube}
              disabled={ytConnecting}
              className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-[#12141A] px-3 py-2 text-xs font-medium text-white hover:border-[#B8FF3B]/50 hover:bg-[#171A22] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
            >
              {ytConnecting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#B8FF3B]" />
              ) : (
                <Youtube className="h-3.5 w-3.5 text-red-500" />
              )}
              <span>{ytConnecting ? 'Signing in...' : 'Sign in with Google'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onNewProject}
            className="px-4 py-2 text-xs font-semibold text-[#090A0D] bg-[#B8FF3B] rounded-lg hover:bg-[#c8ff63] active:scale-[0.98] transition-all whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            New Video
          </button>
        </div>
      </div>

      {/* Mobile navigation strip so public visitors on phones can switch views */}
      <nav
        aria-label="Mobile Navigation"
        className="flex md:hidden items-center gap-1 overflow-x-auto border-t border-white/5 px-4 py-1.5"
      >
        {navItems.map((item) => {
          const isActive = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              disabled={item.disabled}
              onClick={() => onNavigate(item.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                item.disabled
                  ? 'text-slate-600 cursor-not-allowed'
                  : isActive
                  ? 'bg-[#B8FF3B]/15 text-[#B8FF3B]'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>
    </header>
  );
};
