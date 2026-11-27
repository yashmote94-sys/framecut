interface GameCatalogEntry {
  canonical: string;
  patterns: RegExp[];
  hashtags: string[];
  searchTags: string[];
}

const GAME_CATALOG: GameCatalogEntry[] = [
  {
    canonical: 'GTA 6',
    patterns: [/\bgta\s*(?:6|vi)\b/i, /\bgrand\s+theft\s+auto\s*(?:6|vi)\b/i],
    hashtags: ['GTA6', 'GTAVI', 'GrandTheftAuto6'],
    searchTags: ['GTA 6', 'GTA VI', 'Grand Theft Auto 6', 'GTA 6 Gameplay'],
  },
  {
    canonical: 'GTA 5',
    patterns: [/\bgta\s*(?:5|v)\b/i, /\bgrand\s+theft\s+auto\s*(?:5|v)\b/i, /\bgta\s*rp\b/i, /\bfivem\b/i],
    hashtags: ['GTA5', 'GTAV', 'GrandTheftAuto5'],
    searchTags: ['GTA 5', 'GTA V', 'Grand Theft Auto V'],
  },
  {
    canonical: 'Valorant',
    patterns: [/\bvalorant\b/i],
    hashtags: ['Valorant', 'ValorantClips'],
    searchTags: ['Valorant', 'Valorant Clips'],
  },
  {
    canonical: 'Minecraft',
    patterns: [/\bminecraft\b/i],
    hashtags: ['Minecraft'],
    searchTags: ['Minecraft', 'Minecraft Shorts'],
  },
  {
    canonical: 'Fortnite',
    patterns: [/\bfortnite\b/i],
    hashtags: ['Fortnite'],
    searchTags: ['Fortnite', 'Fortnite Clips'],
  },
  {
    canonical: 'BGMI',
    patterns: [/\bbgmi\b/i, /\bbattlegrounds\s+mobile\s+india\b/i],
    hashtags: ['BGMI', 'BGMIShorts'],
    searchTags: ['BGMI', 'Battlegrounds Mobile India'],
  },
  {
    canonical: 'PUBG',
    patterns: [/\bpubg\b/i, /\bplayerunknown/i],
    hashtags: ['PUBG'],
    searchTags: ['PUBG', 'PUBG Mobile'],
  },
  {
    canonical: 'Call of Duty: Warzone',
    patterns: [/\bwarzone\b/i, /\bcall\s+of\s+duty\b/i, /\bcod\s*(?:warzone|bo6|mw3|mw2|mobile)\b/i],
    hashtags: ['Warzone', 'CallOfDuty'],
    searchTags: ['Call of Duty', 'Warzone'],
  },
  {
    canonical: 'Counter-Strike 2',
    patterns: [/\bcs\s*2\b/i, /\bcounter[\s-]*strike\s*2?\b/i, /\bcsgo\b/i],
    hashtags: ['CS2', 'CounterStrike2'],
    searchTags: ['CS2', 'Counter-Strike 2'],
  },
  {
    canonical: 'Apex Legends',
    patterns: [/\bapex\s+legends\b/i],
    hashtags: ['ApexLegends'],
    searchTags: ['Apex Legends'],
  },
  {
    canonical: 'Free Fire',
    patterns: [/\bfree\s*fire\b/i, /\bgarena\s+free\s+fire\b/i],
    hashtags: ['FreeFire'],
    searchTags: ['Free Fire', 'Garena Free Fire'],
  },
  {
    canonical: 'Roblox',
    patterns: [/\broblox\b/i],
    hashtags: ['Roblox'],
    searchTags: ['Roblox'],
  },
  {
    canonical: 'Elden Ring',
    patterns: [/\belden\s+ring\b/i],
    hashtags: ['EldenRing'],
    searchTags: ['Elden Ring'],
  },
  {
    canonical: 'Red Dead Redemption 2',
    patterns: [/\bred\s+dead\s+redemption\s*2\b/i, /\brdr\s*2\b/i],
    hashtags: ['RDR2', 'RedDeadRedemption2'],
    searchTags: ['Red Dead Redemption 2', 'RDR2'],
  },
  {
    canonical: 'Cyberpunk 2077',
    patterns: [/\bcyberpunk\s*2077\b/i, /\bcyberpunk\b/i],
    hashtags: ['Cyberpunk2077'],
    searchTags: ['Cyberpunk 2077'],
  },
  {
    canonical: 'League of Legends',
    patterns: [/\bleague\s+of\s+legends\b/i],
    hashtags: ['LeagueOfLegends'],
    searchTags: ['League of Legends'],
  },
  {
    canonical: 'Dota 2',
    patterns: [/\bdota\s*2\b/i],
    hashtags: ['Dota2'],
    searchTags: ['Dota 2'],
  },
  {
    canonical: 'Overwatch 2',
    patterns: [/\boverwatch\s*2?\b/i],
    hashtags: ['Overwatch2'],
    searchTags: ['Overwatch 2'],
  },
  {
    canonical: 'Rocket League',
    patterns: [/\brocket\s+league\b/i],
    hashtags: ['RocketLeague'],
    searchTags: ['Rocket League'],
  },
  {
    canonical: 'Marvel Rivals',
    patterns: [/\bmarvel\s+rivals\b/i],
    hashtags: ['MarvelRivals'],
    searchTags: ['Marvel Rivals'],
  },
  {
    canonical: 'EA FC 26',
    patterns: [/\b(?:ea\s*)?fc\s*26\b/i],
    hashtags: ['FC26', 'EAFC26'],
    searchTags: ['EA FC 26', 'FC 26'],
  },
  {
    canonical: 'EA FC 25',
    patterns: [/\b(?:ea\s*)?fc\s*25\b/i, /\bfifa\s*25\b/i],
    hashtags: ['FC25', 'EAFC25'],
    searchTags: ['EA FC 25', 'FC 25'],
  },
  {
    canonical: 'Black Myth: Wukong',
    patterns: [/\bblack\s+myth[\s:]*wukong\b/i, /\bwukong\b/i],
    hashtags: ['BlackMythWukong'],
    searchTags: ['Black Myth Wukong'],
  },
  {
    canonical: 'God of War',
    patterns: [/\bgod\s+of\s+war\b/i],
    hashtags: ['GodOfWar'],
    searchTags: ['God of War'],
  },
  {
    canonical: 'Spider-Man 2',
    patterns: [/\bspider[\s-]*man\s*2\b/i],
    hashtags: ['SpiderMan2'],
    searchTags: ['Spider-Man 2'],
  },
  {
    canonical: 'Rainbow Six Siege',
    patterns: [/\brainbow\s+six\b/i, /\br6\s*siege\b/i],
    hashtags: ['RainbowSixSiege', 'R6Siege'],
    searchTags: ['Rainbow Six Siege'],
  },
  {
    canonical: 'Escape from Tarkov',
    patterns: [/\bescape\s+from\s+tarkov\b/i, /\btarkov\b/i],
    hashtags: ['EscapeFromTarkov', 'Tarkov'],
    searchTags: ['Escape from Tarkov'],
  },
  {
    canonical: 'Monster Hunter Wilds',
    patterns: [/\bmonster\s+hunter\s+wilds\b/i, /\bmhwilds\b/i],
    hashtags: ['MonsterHunterWilds', 'MHWilds'],
    searchTags: ['Monster Hunter Wilds'],
  },
  {
    canonical: 'Genshin Impact',
    patterns: [/\bgenshin\s+impact\b/i],
    hashtags: ['GenshinImpact'],
    searchTags: ['Genshin Impact'],
  },
  {
    canonical: 'Helldivers 2',
    patterns: [/\bhelldivers\s*2\b/i],
    hashtags: ['Helldivers2'],
    searchTags: ['Helldivers 2'],
  },
  {
    canonical: 'Palworld',
    patterns: [/\bpalworld\b/i],
    hashtags: ['Palworld'],
    searchTags: ['Palworld'],
  },
  {
    canonical: 'Lethal Company',
    patterns: [/\blethal\s+company\b/i],
    hashtags: ['LethalCompany'],
    searchTags: ['Lethal Company'],
  },
  {
    canonical: 'Among Us',
    patterns: [/\bamong\s+us\b/i],
    hashtags: ['AmongUs'],
    searchTags: ['Among Us'],
  },
  {
    canonical: 'Dead by Daylight',
    patterns: [/\bdead\s+by\s+daylight\b/i],
    hashtags: ['DeadByDaylight', 'DBD'],
    searchTags: ['Dead by Daylight'],
  },
  {
    canonical: 'Clash Royale',
    patterns: [/\bclash\s+royale\b/i],
    hashtags: ['ClashRoyale'],
    searchTags: ['Clash Royale'],
  },
  {
    canonical: 'Forza Horizon 5',
    patterns: [/\bforza\s+horizon\s*5\b/i],
    hashtags: ['ForzaHorizon5', 'FH5'],
    searchTags: ['Forza Horizon 5'],
  },
  {
    canonical: 'Tekken 8',
    patterns: [/\btekken\s*8\b/i],
    hashtags: ['Tekken8'],
    searchTags: ['Tekken 8'],
  },
  {
    canonical: 'Schedule 1',
    patterns: [/\bschedule\s*(?:1|i)\b/i],
    hashtags: ['Schedule1'],
    searchTags: ['Schedule 1'],
  },
  {
    canonical: 'R.E.P.O.',
    patterns: [/\br\.e\.p\.o\.?\b/i],
    hashtags: ['REPO', 'REPOGame'],
    searchTags: ['R.E.P.O.', 'REPO Game'],
  },
];

const IGNORED_STREAMER_NAMES = new Set([
  'unknown',
  'none',
  'n/a',
  'speaker',
  'streamer',
  'host',
  'creator',
  'linked channel',
  'youtube channel',
  'live stream',
  'live broadcast',
  'live stream auto-clip',
  'untitled video project',
]);

/**
 * Convert a raw game name, streamer name, or tag string into a valid YouTube hashtag token (without leading #).
 * Preserves existing CamelCase/acronyms like "IShowSpeed", "xQc", "GTA6", while turning "Techno Gamerz" -> "TechnoGamerz".
 */
export function toHashtag(raw: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^[#@]+/, '')
    .replace(/['’]/g, '');
  if (!cleaned) return '';

  const parts = cleaned
    .split(/[^a-zA-Z0-9]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length === 0) return '';

  const joined = parts
    .map((part) => {
      // Preserve intentional mixed case or all-uppercase acronyms (e.g., IShowSpeed, xQc, GTA, BGMI, CS2)
      if (/[A-Z]/.test(part) && /[a-z]/.test(part)) return part;
      if (part === part.toUpperCase() && part.length <= 6) return part;
      return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
    })
    .join('');

  return joined.slice(0, 40);
}

/**
 * Detect a game name from stream title, video title, or transcript text.
 */
export function detectGameFromText(text?: string): string {
  const input = String(text || '').trim();
  if (!input) return '';

  for (const entry of GAME_CATALOG) {
    if (entry.patterns.some((re) => re.test(input))) {
      return entry.canonical;
    }
  }
  return '';
}

/**
 * Expand a game name into high-accuracy hashtags and YouTube search tags.
 */
export function expandGameHashtags(gameName?: string): {
  canonicalGame: string;
  hashtags: string[];
  searchTags: string[];
} {
  const raw = String(gameName || '').trim();
  if (!raw || raw.toLowerCase() === 'none' || raw.toLowerCase() === 'n/a' || raw.toLowerCase() === 'unknown') {
    return { canonicalGame: '', hashtags: [], searchTags: [] };
  }

  for (const entry of GAME_CATALOG) {
    if (
      entry.canonical.toLowerCase() === raw.toLowerCase() ||
      entry.patterns.some((re) => re.test(raw))
    ) {
      const extraTags: string[] = [];
      if (entry.canonical === 'GTA 5' && /\b(?:rp|fivem)\b/i.test(raw)) {
        extraTags.push('GTARP');
      }
      return {
        canonicalGame: entry.canonical,
        hashtags: [...entry.hashtags, ...extraTags],
        searchTags: [...entry.searchTags],
      };
    }
  }

  const tag = toHashtag(raw);
  return {
    canonicalGame: raw,
    hashtags: tag ? [tag] : [],
    searchTags: raw ? [raw] : [],
  };
}

/**
 * Extract a clean streamer name or handle from a YouTube/Twitch URL or @handle input.
 */
export function inferStreamerFromInput(streamInput?: string): string {
  const raw = String(streamInput || '').trim();
  if (!raw) return '';

  // YouTube @handle in URL or standalone
  const ytHandleMatch = raw.match(/@([a-zA-Z0-9._-]{2,40})/);
  if (ytHandleMatch?.[1]) {
    return ytHandleMatch[1];
  }

  // Twitch URL: https://twitch.tv/kaicenat
  const twitchMatch = raw.match(/twitch\.tv\/([a-zA-Z0-9_]{2,40})/i);
  if (twitchMatch?.[1]) {
    const seg = twitchMatch[1].toLowerCase();
    if (!['videos', 'directory', 'downloads', 'settings'].includes(seg)) {
      return twitchMatch[1];
    }
  }

  // Plain username (no http, no spaces, no slashes)
  if (!/^https?:\/\//i.test(raw) && !raw.includes('/') && !raw.includes(' ')) {
    return raw.replace(/^@/, '');
  }

  return '';
}

export function cleanStreamerName(raw?: string): string {
  const val = String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/\s*-\s*YouTube$/i, '')
    .replace(/\s*-\s*Twitch$/i, '')
    .trim();

  if (!val) return '';
  if (IGNORED_STREAMER_NAMES.has(val.toLowerCase())) return '';
  return val;
}

/**
 * Deterministically merge game hashtags, streamer name hashtag, and AI-suggested hashtags
 * into clean, deduplicated YouTube hashtags & snippet tags.
 */
export function mergeVideoHashtags(params: {
  gameName?: string;
  streamerName?: string;
  aiHashtags?: string[];
  sourceTitle?: string;
  clipTitle?: string;
  transcript?: string;
  maxHashtags?: number;
}): {
  resolvedGame: string;
  resolvedStreamer: string;
  hashtags: string[];
  youtubeTags: string[];
} {
  const maxHashtags = params.maxHashtags ?? 12;

  // Resolve game from explicit input first, then titles, then transcript
  const explicitGame = String(params.gameName || '').trim();
  const detectedFromTitles =
    detectGameFromText(params.sourceTitle) ||
    detectGameFromText(params.clipTitle) ||
    detectGameFromText(params.transcript);

  const gameExpansion = expandGameHashtags(explicitGame || detectedFromTitles);
  const resolvedGame = gameExpansion.canonicalGame;

  const resolvedStreamer = cleanStreamerName(params.streamerName);
  const streamerTag = resolvedStreamer ? toHashtag(resolvedStreamer) : '';

  const hashtags: string[] = [];
  const seenHash = new Set<string>();

  const pushHash = (raw: string) => {
    const tag = toHashtag(raw);
    if (!tag || tag.length < 2) return;
    const key = tag.toLowerCase();
    if (seenHash.has(key)) return;
    seenHash.add(key);
    hashtags.push(tag);
  };

  // 1. Game hashtags first so YouTube surfaces them prominently above the Short title
  for (const gt of gameExpansion.hashtags) {
    pushHash(gt);
  }

  // 2. Streamer name hashtag immediately after game hashtags
  if (streamerTag) {
    pushHash(streamerTag);
  }

  // 3. Add #Gaming when a game is present
  if (resolvedGame) {
    pushHash('Gaming');
  }

  // 4. Add relevant AI-generated hashtags (filtering out low-value placeholders)
  const genericSkip = new Set(['framecut', 'shorts', 'short', 'youtubeshorts']);
  for (const rawAi of params.aiHashtags || []) {
    const cleaned = toHashtag(rawAi);
    if (!cleaned || genericSkip.has(cleaned.toLowerCase())) continue;
    if (hashtags.length >= maxHashtags - 1) break;
    pushHash(cleaned);
  }

  // 5. Always include Shorts
  pushHash('Shorts');

  // Build YouTube snippet.tags (can contain spaces for exact search matching, max 15 tags & <= 480 chars total)
  const youtubeTags: string[] = [];
  const seenYt = new Set<string>();
  let totalChars = 0;

  const pushYtTag = (raw: string) => {
    const cleaned = String(raw || '')
      .trim()
      .replace(/^#/, '')
      .replace(/[<>]/g, '');
    if (!cleaned || cleaned.length < 2) return;
    const key = cleaned.toLowerCase();
    if (seenYt.has(key)) return;
    if (youtubeTags.length >= 15) return;
    const cost = cleaned.includes(' ') ? cleaned.length + 3 : cleaned.length + 1;
    if (totalChars + cost > 460) return;
    seenYt.add(key);
    youtubeTags.push(cleaned);
    totalChars += cost;
  };

  for (const st of gameExpansion.searchTags) pushYtTag(st);
  if (resolvedStreamer) {
    pushYtTag(resolvedStreamer);
    if (resolvedGame) pushYtTag(`${resolvedStreamer} ${resolvedGame}`);
  }
  for (const h of hashtags) pushYtTag(h);

  return {
    resolvedGame,
    resolvedStreamer,
    hashtags: hashtags.slice(0, maxHashtags),
    youtubeTags,
  };
}

/**
 * Format a YouTube description with caption + engagement comment prompt + credit + clean #Hashtags line
 * to maximize Shorts retention, comments, and subscriber conversions.
 */
export function buildYouTubeDescription(params: {
  caption?: string;
  hashtags: string[];
  gameName?: string;
  streamerName?: string;
  engagementQuestion?: string;
  ctaLine?: string;
  fallbackText?: string;
}): string {
  const baseBody = (params.caption || params.fallbackText || '').trim();
  const promptLine = (params.engagementQuestion || '').trim();
  const subLine =
    (params.ctaLine || '').trim() ||
    (params.gameName
      ? `Like & Subscribe for daily ${params.gameName} highlights!`
      : 'Like, Share & Subscribe for daily viral clips!');

  const creditParts: string[] = [];
  if (params.streamerName) creditParts.push(`Streamer: ${params.streamerName}`);
  if (params.gameName) creditParts.push(`Game: ${params.gameName}`);

  const hashLine = params.hashtags
    .map((h) => `#${toHashtag(h)}`)
    .filter((h) => h.length > 1)
    .join(' ');

  return [baseBody, promptLine, subLine, creditParts.join(' | '), hashLine]
    .filter(Boolean)
    .join('\n\n')
    .slice(0, 4900);
}
