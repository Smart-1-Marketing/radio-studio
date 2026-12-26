// Only public presentation details are used here. Feedback stays in the
// authenticated workspace, including when the client has requested changes.
import { esc } from './views.js';

const accents={coral:'#ff955d',mint:'#79dabe',sky:'#91caff',lilac:'#c1a4ff',gold:'#edc866'};
const templates={
  invite:['Please review your commercial','Listen to this recording. Approve it for download or tell us what to change.','Review recording'],
  reminder:['Your commercial is waiting for review','When you have a moment, listen and approve the recording or request changes.','Review recording'],
  delivery:['Your approved commercial is ready','Open the private review page to download your approved recording.','Get approved recording'],
  approved:['Recording approved','The recording has been approved. Open the studio for the audio and approval record.','Open in studio'],
  changes:['Changes requested','Review the feedback and start a new version in the studio.','Read feedback']
};

function line(text,fallback) {
  const clean=String(text || '').replace(/[\x00-\x1f\x7f\u2028-\u202e\u2066-\u2069]/gu,' ').trim();
  // Some mail readers automatically link plain text. Do not allow a title
  // or studio name to introduce another destination.
  if (!clean || /(?:\w+:\/\/|@|\.[a-z]{2,}(?:\b|$))/i.test(clean)) return fallback;
  return clean;
}

export function approvalMessage(run,kind,review) {
  const studio=kind==='approved' || kind==='changes';
  const name=line(run.brand,'Radio Studio');
  const title=line(run.title,'Commercial recording');
  const slogan=line(run.slogan,'');
  const [subject,description,action]=templates[kind];
  const url=run.origin+(studio?'/spots/'+run.spot+'#client-review':'/review/'+review);
  const footer=studio ? 'Sign in to your workspace to open this version.' :
    'Keep this link private. It expires '+new Date(run.expires).toUTCString()+'.';
  const optOut=!studio && kind!=='delivery' && (run.delivery || run.reminder)
    ? 'You can stop follow-up emails for this version on the review page.' : '';
  const color=accents[run.theme] || accents.coral;
  return {
    to:studio?run.producer:run.recipient,
    subject:subject+' — '+name,
    text:[name,slogan,title,description,action,url,footer,optOut].filter(Boolean).join('\n\n'),
    html:`<div style="background:#f4f6f5;padding:24px 12px;font:16px/1.55 Arial,sans-serif;color:#142d3b">
      <div style="max-width:510px;margin:auto;border-top:6px solid ${color};background:#fff;padding:26px">
        <div style="font-weight:bold">${esc(name)}</div>
        ${slogan?'<div style="color:#526975;font-size:14px">'+esc(slogan)+'</div>':''}
        <h1 style="font-size:25px;line-height:1.2;margin:26px 0 12px">${esc(title)}</h1>
        <p>${description}</p>
        <p style="margin:25px 0"><a href="${esc(url)}" style="display:inline-block;padding:13px 20px;color:#102632;background:${color};font-weight:bold;text-decoration:none;border-radius:9px">${action}</a></p>
        <p style="font-size:14px;color:#526975">${footer} ${optOut}</p>
      </div>
    </div>`
  };
}
