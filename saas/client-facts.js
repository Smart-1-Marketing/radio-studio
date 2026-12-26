// Shared by the builder and server. Only complete producer-selected lines
// from the final brief are eligible to become reusable client notes.
import { extractFacts } from './research-tools.js';

const key=value=>value.trim().replace(/\s+/gu,' ').toLowerCase().replace(/[.!?]+$/,'');
export function reusableFacts(offer,notes) {
  const saved=new Set(extractFacts(notes).rows.map(r=>key(r.text)));
  for (const line of notes.split('\n')) saved.add(key(line));
  const seen=new Set();
  return extractFacts(offer).rows.filter(({text})=>{
    const id=key(text);
    if (!id || saved.has(id) || seen.has(id)) return false;
    seen.add(id);
    return true;
  }).map(r=>r.text);
}

export function combinedNotes(notes,selected) {
  return [notes,...selected].filter(Boolean).join('\n');
}
