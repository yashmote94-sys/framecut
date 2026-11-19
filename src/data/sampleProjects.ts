import type { StudioProject, CaptionSegment } from '../types/studio';

function buildWords(
  text: string,
  startSec: number,
  endSec: number,
  emphasisTargets: string[] = []
) {
  const tokens = text.split(/\s+/).filter(Boolean);
  const totalChars = tokens.reduce((acc, t) => acc + t.length, 0) || 1;
  const span = Math.max(0.4, endSec - startSec);
  const targets = new Set(emphasisTargets.map((w) => w.toLowerCase().replace(/[^a-z0-9]/g, '')));
  let cursor = startSec;
  return tokens.map((word) => {
    const weight = Math.max(1, word.length) / totalChars;
    const dur = span * weight;
    const wStart = cursor;
    const wEnd = cursor + dur;
    cursor = wEnd;
    const clean = word.toLowerCase().replace(/[^a-z0-9]/g, '');
    return {
      text: word,
      startSec: Number(wStart.toFixed(3)),
      endSec: Number(wEnd.toFixed(3)),
      emphasis: targets.has(clean),
    };
  });
}

function seg(
  id: string,
  speaker: string,
  startSec: number,
  endSec: number,
  text: string,
  emphasis: string[] = []
): CaptionSegment {
  return {
    id,
    speaker,
    startSec,
    endSec,
    text,
    words: buildWords(text, startSec, endSec, emphasis),
  };
}

export const SAMPLE_PROJECTS: StudioProject[] = [
  {
    id: 'sample-podcast-scaling',
    title: '01. Scaling Engineering Teams Without Burnout',
    sourceType: 'sample',
    coverImageUrl: '/src/assets/images/sample_podcast_studio_1794931725612.jpg',
    durationSec: 862,
    speakerCount: 2,
    createdAt: '2026-11-16T14:20:00Z',
    fullTranscript:
      'Marcus: Most founders think velocity comes from adding headcount, when in reality every new engineer adds communication overhead. Elena: Exactly. When we cut weekly status meetings in half, shipping velocity jumped forty percent in six weeks. Marcus: Tell me about the rule you enforced on architecture reviews. Elena: Any decision reversible in under forty-eight hours never goes to committee. You ship it, measure telemetry, and adjust.',
    clips: [
      {
        id: 'clip-pod-1',
        index: 1,
        title: 'Why Cutting Meetings Raised Output 40%',
        hookLine: 'Most founders think velocity comes from hiring, until communication overhead stalls everything.',
        startSec: 74,
        endSec: 102,
        virality: {
          overall: 96,
          hook: 98,
          flow: 95,
          engagement: 94,
          trend: 96,
          rationale:
            'Opens with a contrarian founder claim inside the first 3 seconds and resolves with a concrete 40% metric.',
        },
        reframeFocusX: 50,
        recommendedLayout: 'split',
        starred: true,
        segments: [
          seg('p1-1', 'Marcus', 74.0, 78.2, 'Most founders think velocity comes from adding headcount,', ['velocity', 'headcount']),
          seg('p1-2', 'Marcus', 78.2, 82.0, 'when every new engineer actually multiplies communication overhead.', ['multiplies', 'overhead']),
          seg('p1-3', 'Elena', 82.0, 86.5, 'When we cut weekly status meetings in half,', ['cut', 'half']),
          seg('p1-4', 'Elena', 86.5, 91.2, 'shipping velocity jumped forty percent in six weeks.', ['forty', 'percent']),
          seg('p1-5', 'Marcus', 91.2, 95.0, 'What was the single rule behind that shift?', ['single', 'rule']),
          seg('p1-6', 'Elena', 95.0, 102.0, 'Any decision reversible in two days never goes to committee.', ['reversible', 'committee']),
        ],
        social: {
          youtubeTitle: 'Why Cutting Meetings Raised Engineering Output 40%',
          tiktokCaption: 'Every new hire adds hidden coordination tax. Here is the 48-hour rule that fixed our shipping speed.',
          linkedinPost:
            'Hiring faster rarely fixes a slow roadmap. Removing approval friction for reversible decisions lifted our shipping cadence by 40% in six weeks.',
          hashtags: ['engineering', 'startups', 'leadership', 'productivity'],
        },
      },
      {
        id: 'clip-pod-2',
        index: 2,
        title: 'The 48-Hour Reversible Decision Rule',
        hookLine: 'Stop putting two-day technical decisions in front of a six-person committee.',
        startSec: 215,
        endSec: 241,
        virality: {
          overall: 91,
          hook: 92,
          flow: 90,
          engagement: 93,
          trend: 88,
          rationale:
            'Actionable management framework listeners immediately save and share in team Slack channels.',
        },
        reframeFocusX: 72,
        recommendedLayout: 'fill',
        starred: false,
        segments: [
          seg('p2-1', 'Elena', 215.0, 219.5, 'Stop putting reversible choices through six-person design reviews.', ['reversible']),
          seg('p2-2', 'Elena', 219.5, 224.8, 'If you can roll it back in forty-eight hours, ship the experiment.', ['ship']),
          seg('p2-3', 'Marcus', 224.8, 229.0, 'How do you prevent quiet architecture drift over a quarter?', ['architecture', 'drift']),
          seg('p2-4', 'Elena', 229.0, 235.5, 'Write a one-page post-hoc note every Friday, never a twenty-page spec.', ['Friday', 'spec']),
          seg('p2-5', 'Elena', 235.5, 241.0, 'Teams move fastest when feedback comes from real production traffic.', ['production']),
        ],
        social: {
          youtubeTitle: 'The 48-Hour Rule for Faster Product Teams',
          tiktokCaption: 'One-page Friday notes beat 20-page pre-approval docs every single time.',
          linkedinPost:
            'Reversible decisions deserve speed, not bureaucracy. Try a 48-hour autonomy rule for your product squad this week.',
          hashtags: ['productmanagement', 'techleadership', 'founders'],
        },
      },
      {
        id: 'clip-pod-3',
        index: 3,
        title: 'How Senior Engineers Protect Deep Work',
        hookLine: 'One unscheduled Slack ping costs twenty-three minutes of compiler focus.',
        startSec: 480,
        endSec: 504,
        virality: {
          overall: 87,
          hook: 89,
          flow: 88,
          engagement: 86,
          trend: 84,
          rationale:
            'Strong relatable pain point for developers with crisp rhythmic phrasing for karaoke captions.',
        },
        reframeFocusX: 28,
        recommendedLayout: 'fill',
        starred: false,
        segments: [
          seg('p3-1', 'Marcus', 480.0, 484.8, 'One unscheduled chat ping breaks twenty minutes of deep debugging.', ['breaks']),
          seg('p3-2', 'Elena', 484.8, 490.2, 'That is why our core team batches all async messages into two windows.', ['batches', 'windows']),
          seg('p3-3', 'Elena', 490.2, 496.8, 'Mornings from nine to noon are strictly silent build hours.', ['silent', 'build']),
          seg('p3-4', 'Marcus', 496.8, 504.0, 'And emergency alerts still page on-call without waking everyone else.', ['alerts']),
        ],
        social: {
          youtubeTitle: 'Protect Silent Build Hours for Your Engineering Team',
          tiktokCaption: 'Two async message windows + silent mornings = uninterrupted deep work.',
          linkedinPost:
            'Deep work requires team-level boundaries, not individual willpower. Silent morning build blocks changed our retention.',
          hashtags: ['softwareengineering', 'deepwork', 'remotework'],
        },
      },
    ],
  },
  {
    id: 'sample-keynote-latency',
    title: '02. Why Latency Is the Only Metric Users Feel',
    sourceType: 'sample',
    coverImageUrl: '/src/assets/images/sample_keynote_speaker_1794931726835.jpg',
    durationSec: 525,
    speakerCount: 1,
    createdAt: '2026-11-15T18:05:00Z',
    fullTranscript:
      'Dr. Nora Vance: Users never open your status page to admire ninety-nine point nine percent uptime. They judge your entire product in the first one hundred milliseconds after a tap. When response time crosses three hundred milliseconds, trust quietly evaporates and users feel friction before they even read your copy.',
    clips: [
      {
        id: 'clip-key-1',
        index: 1,
        title: 'The 100-Millisecond Trust Threshold',
        hookLine: 'Users never admire your uptime dashboard; they judge your product in 100 milliseconds.',
        startSec: 42,
        endSec: 69,
        virality: {
          overall: 94,
          hook: 95,
          flow: 94,
          engagement: 92,
          trend: 93,
          rationale:
            'Clear keynote authority combined with specific perceptual psychology numbers creates high save-rate.',
        },
        reframeFocusX: 58,
        recommendedLayout: 'fill',
        starred: true,
        segments: [
          seg('k1-1', 'Nora', 42.0, 47.4, 'Users never open your status page to admire ninety-nine percent uptime.', ['uptime']),
          seg('k1-2', 'Nora', 47.4, 53.0, 'They judge your entire product in the first hundred milliseconds.', ['hundred', 'milliseconds']),
          seg('k1-3', 'Nora', 53.0, 58.6, 'Under one hundred milliseconds, software feels like a physical tool.', ['physical', 'tool']),
          seg('k1-4', 'Nora', 58.6, 64.0, 'Cross three hundred milliseconds, and hesitation replaces flow.', ['hesitation']),
          seg('k1-5', 'Nora', 64.0, 69.0, 'Speed is not an engineering vanity metric; speed is your UX.', ['speed']),
        ],
        social: {
          youtubeTitle: 'Why 100ms Latency Defines Product Quality',
          tiktokCaption: 'Under 100ms, software feels physical. Over 300ms, trust quietly fades.',
          linkedinPost:
            'Speed is the first feature every customer experiences. Designing for sub-100ms interactions transforms perceived reliability.',
          hashtags: ['uxdesign', 'webperf', 'productstrategy'],
        },
      },
      {
        id: 'clip-key-2',
        index: 2,
        title: 'Optimistic UI Beats Faster Servers',
        hookLine: 'Before you rewrite your backend in Rust, fix what happens on click.',
        startSec: 184,
        endSec: 208,
        virality: {
          overall: 89,
          hook: 92,
          flow: 88,
          engagement: 89,
          trend: 86,
          rationale:
            'Playful developer hook with immediate practical frontend takeaway.',
        },
        reframeFocusX: 55,
        recommendedLayout: 'fit-blur',
        starred: false,
        segments: [
          seg('k2-1', 'Nora', 184.0, 189.0, 'Before you rewrite your backend in Rust, check what happens on click.', ['Rust', 'click']),
          seg('k2-2', 'Nora', 189.0, 195.2, 'Ninety percent of perceived lag is waiting for a spinner before rendering.', ['spinner']),
          seg('k2-3', 'Nora', 195.2, 201.5, 'Predict the next state, render immediately, and reconcile in background.', ['reconcile']),
          seg('k2-4', 'Nora', 201.5, 208.0, 'Instant feedback turns ordinary web apps into tools people love.', ['Instant']),
        ],
        social: {
          youtubeTitle: 'Perceived Speed Matters More Than Raw Server Time',
          tiktokCaption: 'Kill the loading spinner with optimistic UI updates.',
          linkedinPost:
            'Perceived performance is often won on the client before a packet even returns.',
          hashtags: ['frontend', 'webdev', 'ux'],
        },
      },
    ],
  },
  {
    id: 'sample-creator-attention',
    title: '03. Designing Interfaces That Respect Attention',
    sourceType: 'sample',
    coverImageUrl: '/src/assets/images/sample_creator_desk_1794931725735.jpg',
    durationSec: 670,
    speakerCount: 1,
    createdAt: '2026-11-14T11:30:00Z',
    fullTranscript:
      'Claire Lin: Every extra pill badge, notification dot, and floating modal is a tiny tax on your user working memory. Great software feels quiet. It surfaces the single tool you need right now and gets out of the way while you create.',
    clips: [
      {
        id: 'clip-des-1',
        index: 1,
        title: 'Why Quiet Interfaces Outlast Flashy Apps',
        hookLine: 'Every unnecessary badge on screen is a tax on your user’s working memory.',
        startSec: 32,
        endSec: 56,
        virality: {
          overall: 92,
          hook: 94,
          flow: 92,
          engagement: 90,
          trend: 91,
          rationale:
            'Crisp design manifesto tone tailored to creative directors and indie makers.',
        },
        reframeFocusX: 50,
        recommendedLayout: 'fill',
        starred: true,
        segments: [
          seg('d1-1', 'Claire', 32.0, 37.5, 'Every extra badge and pulsing dot is a tax on working memory.', ['tax', 'memory']),
          seg('d1-2', 'Claire', 37.5, 43.2, 'Great software feels quiet when you sit down to do real work.', ['quiet']),
          seg('d1-3', 'Claire', 43.2, 49.5, 'Use whitespace and typography instead of shouting with chrome.', ['whitespace']),
          seg('d1-4', 'Claire', 49.5, 56.0, 'When the interface disappears, the craft finally takes center stage.', ['craft']),
        ],
        social: {
          youtubeTitle: 'Why Quiet Software Wins Long-Term',
          tiktokCaption: 'Stop taxing user attention with noisy UI chrome.',
          linkedinPost:
            'Quiet software respects the user’s focus. Typography and restraint outlast every visual trend.',
          hashtags: ['uidesign', 'minimalism', 'productdesign'],
        },
      },
    ],
  },
];
