// Shared, bounded choices. A brief can suggest a delivery, never a private provider ID.
export const directions={
  conversational:{label:'Personal',voice:'Warm and natural',bed:'fika',pace:'156',energy:'conversational'},
  playful:{label:'Playful',voice:'Bright and expressive',bed:'dash',pace:'180',energy:'energetic'},
  direct:{label:'Strong call to action',voice:'Clear and confident',bed:'drive',pace:'156',energy:'energetic'}
};
export const beds={fika:'Coffee break',dash:'Good company',drive:'On the move'};
export const reads={natural:'Natural',warm:'Warm',upbeat:'Upbeat',female:'Female',male:'Male'};

export function preferences(raw) {
  if (!raw || typeof raw!=='object' || !Object.hasOwn(directions,raw.tone) ||
      !Object.hasOwn(reads,raw.voice) || ![...Object.keys(beds),'none'].includes(raw.bed)) return;
  return {tone:raw.tone,voice:raw.voice,bed:raw.bed};
}

export function interpret(text,defaults) {
  const length=/\b(15|30|60)\s*(?:-| )?(?:s\b|sec|second)|:(15|30|60)\b/i.exec(text);
  const target=length?Number(length[1]||length[2]):/\bshort(?:en|er)?\b/i.test(text)?(defaults.target===60?30:15):defaults.target;
  const tone=/\b(?:funn\w+|humor\w*|playful|witty|joke|silly)\b/i.test(text)?'playful':
    /\b(?:strong\w*|cta|direct|bold|sale|save|call.to.action|urgent|deadline|action|discount|book now)\b|%/i.test(text)?'direct':
    /\b(?:warm\w*|personal|friendly|conversational|story)\b/i.test(text)?'conversational':defaults.tone;
  const voice=/\b(female|woman|lady)\b/i.test(text)?'female':/\b(male|man)\b/i.test(text)?'male':
    /\b(upbeat|energetic|fast)\b/i.test(text)?'upbeat':/\b(warm\w*|gentle|soft)\b/i.test(text)?'warm':'natural';
  const bed=/(?:no|remove|without) (?:the )?(?:background )?music|voice only/i.test(text)?'none':
    /\bacoustic\b/i.test(text)?'fika':/\bpop\b/i.test(text)?'dash':/\bpulse\b/i.test(text)?'drive':'auto';
  return {tone,target,voice,bed};
}

export function productionChoice(tone,voice='natural',bed='auto') {
  const d=directions[tone];
  return {tone,voice:voice==='natural' && tone==='playful'?'upbeat':voice,bed:bed==='auto'?d.bed:bed};
}
