import { config } from '../config.js';

function headers(extra = {}) {
  if (!config.elevenlabs.key) throw new Error('ElevenLabs key is not set. Add ELEVENLABS_API_KEY.');
  return { 'xi-api-key': config.elevenlabs.key, ...extra };
}

let cache = { at: 0, voices: [] };

export async function listVoices({ force = false } = {}) {
  if (!force && cache.voices.length && Date.now() - cache.at < 5 * 60 * 1000) return cache.voices;

  const res = await fetch(`${config.elevenlabs.base}/voices`, { headers: headers() });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`ElevenLabs ${res.status}: ${body.slice(0, 200)}`);
  }
  const data = await res.json();
  const voices = (data.voices || []).map((v) => ({
    voiceId: v.voice_id,
    name: v.name,
    category: v.category,
    previewUrl: v.preview_url,
    description: v.description || v.labels?.description || '',
    labels: v.labels || {}
  }));
  cache = { at: Date.now(), voices };
  return voices;
}

const norm = (s = '') => String(s).toLowerCase().replace(/[^a-z]/g, '');

const ACCENT_ALIASES = {
  american: ['american', 'us', 'usa', 'transatlantic'],
  british: ['british', 'english', 'uk', 'received'],
  australian: ['australian', 'aussie'],
  transatlantic: ['transatlantic', 'american', 'british']
};

const ENERGY_WORDS = {
  laid_back: ['calm', 'relaxed', 'soothing', 'soft', 'chill', 'gentle', 'meditative'],
  conversational: ['conversational', 'casual', 'natural', 'friendly', 'warm'],
  energetic: ['energetic', 'upbeat', 'excited', 'confident', 'expressive'],
  explosive: ['intense', 'powerful', 'shouty', 'dramatic', 'strong', 'energetic']
};

const DELIVERY_WORDS = {
  announcer: ['announcer', 'commercial', 'advertisement', 'broadcast', 'promo'],
  narrator: ['narration', 'narrator', 'audiobook', 'documentary'],
  best_friend: ['conversational', 'casual', 'friendly', 'social media'],
  spokesperson: ['commercial', 'advertisement', 'professional', 'corporate', 'news'],
  character: ['characters', 'animation', 'video games', 'character']
};

function scoreVoice(voice, want) {
  const l = voice.labels || {};
  const bag = norm([l.description, l.use_case, l.usecase, l.descriptive, voice.description, voice.name].join(' '));
  let score = 0;
  const reasons = [];

  if (want.gender && want.gender !== 'any') {
    if (norm(l.gender) === norm(want.gender)) { score += 5; reasons.push(want.gender); }
    else if (l.gender) score -= 4;
  }
  if (want.age && want.age !== 'any') {
    if (norm(l.age) === norm(want.age)) { score += 3; reasons.push(String(l.age).replace('_', ' ')); }
  }
  if (want.accent && want.accent !== 'any') {
    const aliases = ACCENT_ALIASES[want.accent] || [want.accent];
    if (aliases.some((a) => norm(l.accent).includes(norm(a)))) { score += 3; reasons.push(l.accent); }
  }
  if (want.energy) {
    const hits = (ENERGY_WORDS[want.energy] || []).filter((w) => bag.includes(norm(w)));
    score += Math.min(hits.length, 2) * 2;
    if (hits.length) reasons.push(want.energy.replace('_', ' '));
  }
  if (want.delivery) {
    const hits = (DELIVERY_WORDS[want.delivery] || []).filter((w) => bag.includes(norm(w)));
    score += Math.min(hits.length, 2) * 2;
    if (hits.length) reasons.push(want.delivery.replace('_', ' '));
  }
  for (const term of want.searchTerms || []) {
    if (bag.includes(norm(term))) score += 1;
  }
  // Nudge toward voices actually tagged for ads.
  if (bag.includes('advertisement') || bag.includes('commercial')) score += 1;

  return { score, reasons: [...new Set(reasons)] };
}

/** Return the best `count` matches for the picked characteristics. */
export async function matchVoices(want, count = 3) {
  const voices = await listVoices();
  const ranked = voices
    .map((v) => ({ ...v, ...scoreVoice(v, want) }))
    .sort((a, b) => b.score - a.score);

  const picked = ranked.slice(0, Math.max(count, 1));
  if (!picked.length) throw new Error('No voices came back from ElevenLabs. Check the API key and account.');
  return picked.map((v) => ({
    voiceId: v.voiceId,
    name: v.name,
    previewUrl: v.previewUrl,
    accent: v.labels?.accent || '',
    age: v.labels?.age || '',
    gender: v.labels?.gender || '',
    descriptor: v.labels?.description || v.labels?.descriptive || '',
    useCase: v.labels?.use_case || v.labels?.usecase || '',
    matchReasons: v.reasons,
    score: v.score
  }));
}

/** Look up one specific voice the user pasted in by ID. */
export async function getVoice(voiceId) {
  const res = await fetch(`${config.elevenlabs.base}/voices/${encodeURIComponent(voiceId)}`, { headers: headers() });
  if (res.status === 404) throw new Error(`No ElevenLabs voice with the ID ${voiceId}.`);
  if (!res.ok) throw new Error(`ElevenLabs ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const v = await res.json();
  return {
    voiceId: v.voice_id,
    name: v.name,
    previewUrl: v.preview_url,
    accent: v.labels?.accent || '',
    age: v.labels?.age || '',
    gender: v.labels?.gender || '',
    descriptor: v.labels?.description || '',
    useCase: v.labels?.use_case || '',
    matchReasons: ['added by ID'],
    custom: true
  };
}

/** Render the script to MP3. Returns a Buffer. */
export async function renderAudio({ voiceId, script, energy = 'conversational' }) {
  const style = { laid_back: 0.15, conversational: 0.3, energetic: 0.55, explosive: 0.75 }[energy] ?? 0.3;

  const res = await fetch(
    `${config.elevenlabs.base}/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`,
    {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60000),
      headers: headers({ 'Content-Type': 'application/json', Accept: 'audio/mpeg' }),
      body: JSON.stringify({
        text: script,
        model_id: config.elevenlabs.model,
        voice_settings: { stability: 0.45, similarity_boost: 0.8, style, use_speaker_boost: true }
      })
    }
  );
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`ElevenLabs render failed (${res.status}).`);
  }
  if (!res.headers.get('content-type')?.startsWith('audio/mpeg')) throw new Error('Unexpected voice format.');
  const chunks=[];
  let length=0;
  for await (const part of res.body) {
    length+=part.length;
    if (length>12*1024*1024) throw new Error('Voice recording too large.');
    chunks.push(part);
  }
  if (!length) throw new Error('Empty voice recording.');
  return Buffer.concat(chunks);
}

export async function accountCheck() {
  const res = await fetch(`${config.elevenlabs.base}/user/subscription`, { headers: headers() });
  if (!res.ok) throw new Error(`ElevenLabs ${res.status}`);
  const d = await res.json();
  return {
    tier: d.tier,
    charactersUsed: d.character_count,
    characterLimit: d.character_limit,
    remaining: (d.character_limit ?? 0) - (d.character_count ?? 0)
  };
}
