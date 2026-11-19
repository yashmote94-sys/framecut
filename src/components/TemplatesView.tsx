import React from 'react';
import { Check } from 'lucide-react';
import type { CaptionStyleId, CaptionThemeConfig } from '../types/studio';

interface TemplatesViewProps {
  captionTheme: CaptionThemeConfig;
  onUpdateCaptionTheme: (theme: CaptionThemeConfig) => void;
  onApplyToEditor: () => void;
}

const TEMPLATE_CARDS: {
  id: CaptionStyleId;
  name: string;
  audience: string;
  sampleWords: { text: string; active?: boolean }[];
}[] = [
  {
    id: 'bold-pop',
    name: 'Bold Pop',
    audience: 'High-retention creator hooks and podcast punchlines',
    sampleWords: [
      { text: 'SHIP' },
      { text: 'IN' },
      { text: 'FORTY', active: true },
      { text: 'EIGHT' },
      { text: 'HOURS' },
    ],
  },
  {
    id: 'karaoke',
    name: 'Karaoke Fill',
    audience: 'Fast-paced explainers, Reels, and Shorts tutorials',
    sampleWords: [
      { text: 'LATENCY' },
      { text: 'IS' },
      { text: 'THE', active: true },
      { text: 'ONLY' },
      { text: 'METRIC' },
    ],
  },
  {
    id: 'minimal-editorial',
    name: 'Minimal Editorial',
    audience: 'Design essays, founder interviews, and LinkedIn video',
    sampleWords: [
      { text: 'Quiet' },
      { text: 'software' },
      { text: 'respects', active: true },
      { text: 'user' },
      { text: 'focus' },
    ],
  },
  {
    id: 'broadcast-box',
    name: 'Broadcast Box',
    audience: 'Multi-speaker interviews and high-contrast studio clips',
    sampleWords: [
      { text: 'CUT' },
      { text: 'MEETINGS' },
      { text: 'IN', active: true },
      { text: 'HALF' },
    ],
  },
];

export const TemplatesView: React.FC<TemplatesViewProps> = ({
  captionTheme,
  onUpdateCaptionTheme,
  onApplyToEditor,
}) => {
  return (
    <main className="mx-auto max-w-[1440px] px-6 py-10">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">
            Caption & Brand Templates
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Choose your default studio caption preset. All animated styles render directly into your `.webm` exports.
          </p>
        </div>

        <button
          type="button"
          onClick={onApplyToEditor}
          className="rounded-lg bg-[#B8FF3B] px-4 py-2 text-xs font-semibold text-[#090A0D] hover:bg-[#c8ff63] whitespace-nowrap shrink-0"
        >
          Open Active Clip Editor
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {TEMPLATE_CARDS.map((tpl) => {
          const isSelected = captionTheme.styleId === tpl.id;
          return (
            <button
              key={tpl.id}
              type="button"
              onClick={() =>
                onUpdateCaptionTheme({ ...captionTheme, styleId: tpl.id })
              }
              className={`flex flex-col text-left rounded-xl border p-6 transition-colors ${
                isSelected
                  ? 'border-[#B8FF3B]/70 bg-[#161922]'
                  : 'border-white/10 bg-[#12141A] hover:border-white/25'
              }`}
            >
              <div className="mb-6 flex h-36 w-full items-center justify-center rounded-lg border border-white/10 bg-[#090A0D] px-6">
                <div
                  className={`flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xl ${
                    tpl.id === 'broadcast-box'
                      ? 'rounded-lg bg-black/90 px-4 py-2 border border-white/10'
                      : ''
                  }`}
                  style={{
                    fontFamily:
                      tpl.id === 'minimal-editorial'
                        ? 'var(--font-sans)'
                        : 'var(--font-display)',
                    fontWeight: tpl.id === 'minimal-editorial' ? 600 : 800,
                  }}
                >
                  {tpl.sampleWords.map((w, i) => {
                    if (tpl.id === 'karaoke' && w.active) {
                      return (
                        <span
                          key={i}
                          className="rounded px-2 py-0.5 text-[#090A0D]"
                          style={{ backgroundColor: captionTheme.accentColor }}
                        >
                          {w.text}
                        </span>
                      );
                    }
                    return (
                      <span
                        key={i}
                        style={{
                          color: w.active ? captionTheme.accentColor : '#FFFFFF',
                        }}
                      >
                        {w.text}
                      </span>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between w-full">
                <div>
                  <h2 className="font-display text-base font-semibold text-white">
                    {tpl.name}
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">{tpl.audience}</p>
                </div>
                {isSelected && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-[#B8FF3B]">
                    <Check className="h-4 w-4" />
                    Active
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </main>
  );
};
