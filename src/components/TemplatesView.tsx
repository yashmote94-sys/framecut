import React from 'react';
import { Check, Languages } from 'lucide-react';
import type { CaptionStyleId, CaptionThemeConfig } from '../types/studio';
import { CAPTION_LANGUAGE_OPTIONS } from '../utils/facecamLayout';

interface TemplatesViewProps {
  captionTheme: CaptionThemeConfig;
  onUpdateCaptionTheme: (theme: CaptionThemeConfig) => void;
  onApplyToEditor: () => void;
}

const TEMPLATE_CARDS: {
  id: CaptionStyleId;
  name: string;
  audience: string;
  defaultAccent: string;
  sampleWords: { text: string; active?: boolean }[];
}[] = [
  {
    id: 'gta-neon',
    name: 'GTA Neon',
    audience: 'Neon pink/cyan gaming glow with spoken-word pop — NeonClipping signature',
    defaultAccent: '#FF3E9D',
    sampleWords: [
      { text: 'BHAI' },
      { text: 'KYA' },
      { text: 'CLUTCH', active: true },
      { text: 'MARA!' },
    ],
  },
  {
    id: 'hormozi',
    name: 'Hormozi',
    audience: 'High-contrast punchy word highlight built for max Shorts retention',
    defaultAccent: '#B8FF3B',
    sampleWords: [
      { text: 'WAIT' },
      { text: 'FOR' },
      { text: 'THE', active: true },
      { text: 'ENDING' },
    ],
  },
  {
    id: 'mrbeast',
    name: 'MrBeast',
    audience: 'Ultra-thick stroked impact text with golden emphasis pop',
    defaultAccent: '#FACC15',
    sampleWords: [
      { text: '1 HP' },
      { text: 'SURVIVAL', active: true },
      { text: 'NO WAY!' },
    ],
  },
  {
    id: 'impact',
    name: 'Impact',
    audience: 'Classic bold gaming uppercase with heavy outline stroke',
    defaultAccent: '#38BDF8',
    sampleWords: [
      { text: 'INSANE' },
      { text: 'SQUAD', active: true },
      { text: 'WIPE' },
    ],
  },
  {
    id: 'clean',
    name: 'Clean',
    audience: 'Modern editorial subtitle with crisp soft shadow for podcasts & talks',
    defaultAccent: '#FFFFFF',
    sampleWords: [
      { text: 'Quiet' },
      { text: 'focus' },
      { text: 'wins', active: true },
      { text: 'every' },
      { text: 'time' },
    ],
  },
  {
    id: 'karaoke',
    name: 'Karaoke Fill',
    audience: 'Solid accent pill highlights every spoken word in real time',
    defaultAccent: '#B8FF3B',
    sampleWords: [
      { text: 'NEVER' },
      { text: 'BLINK' },
      { text: 'RIGHT', active: true },
      { text: 'NOW' },
    ],
  },
  {
    id: 'broadcast-box',
    name: 'Broadcast Box',
    audience: 'Translucent studio backdrop behind crisp multi-speaker captions',
    defaultAccent: '#B8FF3B',
    sampleWords: [
      { text: 'LIVE' },
      { text: 'REACTION', active: true },
      { text: 'CLIP' },
    ],
  },
];

export const TemplatesView: React.FC<TemplatesViewProps> = ({
  captionTheme,
  onUpdateCaptionTheme,
  onApplyToEditor,
}) => {
  const activeLanguage = captionTheme.language || 'auto';

  return (
    <main className="mx-auto max-w-[1440px] px-6 py-10">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">
            Caption Styles & Language
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Pick your NeonClipping viral subtitle preset & script. Active-word captions burn directly into `.mp4` exports and YouTube Shorts auto-uploads.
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

      {/* Caption Language Selector */}
      <div className="mb-8 rounded-xl border border-white/10 bg-[#12141A] p-5">
        <div className="flex items-center gap-2 mb-3">
          <Languages className="h-4 w-4 text-[#B8FF3B]" />
          <h2 className="font-display text-sm font-semibold text-white">
            Default Caption Language (Hinglish / Hindi / English)
          </h2>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {CAPTION_LANGUAGE_OPTIONS.map((opt) => {
            const active = activeLanguage === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() =>
                  onUpdateCaptionTheme({ ...captionTheme, language: opt.id })
                }
                className={`text-left rounded-lg border px-3.5 py-3 transition-colors ${
                  active
                    ? 'border-[#B8FF3B]/70 bg-[#191D26]'
                    : 'border-white/10 bg-[#090A0D] hover:border-white/25'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white">
                    {opt.label}
                  </span>
                  {active && <Check className="h-3.5 w-3.5 text-[#B8FF3B] shrink-0" />}
                </div>
                <p className="text-[11px] text-slate-400 mt-1">{opt.hint}</p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Viral Caption Style Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {TEMPLATE_CARDS.map((tpl) => {
          const isSelected = captionTheme.styleId === tpl.id;
          const previewAccent = isSelected ? captionTheme.accentColor : tpl.defaultAccent;
          return (
            <button
              key={tpl.id}
              type="button"
              onClick={() =>
                onUpdateCaptionTheme({
                  ...captionTheme,
                  styleId: tpl.id,
                  accentColor: tpl.defaultAccent,
                })
              }
              className={`flex flex-col text-left rounded-xl border p-5 transition-colors ${
                isSelected
                  ? 'border-[#B8FF3B]/70 bg-[#161922]'
                  : 'border-white/10 bg-[#12141A] hover:border-white/25'
              }`}
            >
              <div className="mb-5 flex h-32 w-full items-center justify-center rounded-lg border border-white/10 bg-[#090A0D] px-5">
                <div
                  className={`flex flex-wrap items-center justify-center gap-x-2 gap-y-1 ${
                    tpl.id === 'mrbeast'
                      ? 'text-2xl'
                      : tpl.id === 'clean'
                      ? 'text-lg'
                      : 'text-xl'
                  } ${
                    tpl.id === 'broadcast-box'
                      ? 'rounded-lg bg-black/90 px-4 py-2 border border-white/10'
                      : ''
                  }`}
                  style={{
                    fontFamily:
                      tpl.id === 'clean' ? 'var(--font-sans)' : 'var(--font-display)',
                    fontWeight:
                      tpl.id === 'clean'
                        ? 700
                        : tpl.id === 'mrbeast' || tpl.id === 'impact'
                        ? 900
                        : 800,
                  }}
                >
                  {tpl.sampleWords.map((w, i) => {
                    if (tpl.id === 'karaoke' && w.active) {
                      return (
                        <span
                          key={i}
                          className="rounded px-2 py-0.5 text-[#090A0D]"
                          style={{ backgroundColor: previewAccent }}
                        >
                          {w.text}
                        </span>
                      );
                    }
                    const shadow =
                      tpl.id === 'gta-neon'
                        ? w.active
                          ? `0 0 14px ${previewAccent}, 0 2px 0 #12041A, 0 -2px 0 #12041A`
                          : '0 2px 0 #12041A, 0 -2px 0 #12041A'
                        : tpl.id === 'mrbeast'
                        ? '0 3px 0 #000, 0 -3px 0 #000, 3px 0 0 #000, -3px 0 0 #000'
                        : tpl.id === 'hormozi' || tpl.id === 'impact'
                        ? '0 2px 0 #000, 0 -2px 0 #000, 2px 0 0 #000, -2px 0 0 #000'
                        : '0 2px 8px rgba(0,0,0,0.8)';

                    return (
                      <span
                        key={i}
                        style={{
                          color: w.active ? previewAccent : '#FFFFFF',
                          textShadow: shadow,
                          transform:
                            w.active &&
                            (tpl.id === 'gta-neon' ||
                              tpl.id === 'hormozi' ||
                              tpl.id === 'mrbeast')
                              ? 'scale(1.1)'
                              : 'scale(1)',
                        }}
                      >
                        {w.text}
                      </span>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between w-full gap-2">
                <div>
                  <h2 className="font-display text-base font-semibold text-white">
                    {tpl.name}
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">{tpl.audience}</p>
                </div>
                {isSelected && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-[#B8FF3B] shrink-0">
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
