import { countWords, WORDS_PER_SECOND } from '../src/services/speech.js';

export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, ch => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
}[ch]));

function field(label, name, type = 'text', attrs = '') {
  return `<label>${label}<input type="${type}" name="${name}" required ${attrs}></label>`;
}
export function page(title, body, station, {library=false}={}) {
  const daysLeft = station?.trialEnds ? Math.ceil((station.trialEnds-Date.now())/86400000) : 0;
  const trial = station?.expired
    ? '<aside class="trial-ended">Editing paused. You can still view work and download recordings. <a href="/usage">Review access</a></aside>'
    : library && daysLeft>0 ? `<a href="/usage" class="trial-chip">Trial · ${daysLeft} ${daysLeft===1?'day':'days'} left</a>` : '';
  const reminder = library && station?.needsBackup
    ? '<a class="backup-link" href="/security">Save a password recovery code</a>' : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${esc(title)} · Radio Studio</title><link rel="stylesheet" href="/studio.css"></head><body>
  <header class="mast"><div class="mast-inner"><a class="wordmark" href="/"><span aria-hidden="true" class="signal"><i></i><i></i><i></i><i></i><i></i></span>Radio Studio</a>
  ${station ? `<nav aria-label="Workspace"><a href="/">Spot library</a><a href="/clients">Clients</a>
    <a href="/team">Team</a><a href="/usage">Usage</a>${station.role==='owner'?'<a href="/billing">Billing</a>':''}<a href="/security">Security</a></nav>
  <form action="/logout" method="post"><button class="link">Sign out</button></form>` : ''}</div></header>
  <main class="${library?'workspace':'inner-page'}">${trial || reminder ? '<div class="account-status">'+trial+reminder+'</div>' : ''}
  ${library?'':'<h1>'+esc(title)+'</h1>'}${body}</main></body></html>`;
}
export function cassette() {
  return `<div class="tape-art" aria-hidden="true"><div class="cassette">
    <div class="cassette-label"><div class="spools"><i></i><b></b><i></i></div></div>
    <div class="cassette-foot"></div></div></div>`;
}

export function welcome(title,body) {
  return page(title,`<div class="welcome">
    <section class="deck"><div class="deck-copy">
      <p class="overline">Radio Studio</p>
      <h2>From first line<br>to air time.</h2>
      <p>Pick a script, record a take and send your client a private link to approve and download the spot.</p>
      <div class="welcome-links">${title==='Sign in'?'<a class="button light" href="/trial">Start a free 15-day trial</a>':''}
      <a href="/demo">Try a sample script →</a></div>
    </div>${cassette()}</section>
    <section class="welcome-form"><h1>${esc(title)}</h1>${body}</section>
  </div>`,null,{library:true});
}
export function access(join, {edison=false,failed=false,unlinked=false}={}) {
  const title = join ? 'Set up your workspace' : 'Sign in';
  const message = failed
    ? '<p role="alert" class="sign-in-error">EDISON sign-in didn’t finish. Sign in with your Radio Studio password and check your link in Security.</p>'
    : unlinked ? '<p role="status" class="notice">EDISON disconnected. Sign in with your Radio Studio password.</p>' : '';
  const alternate = !join && edison ? `
    <form action="/sso/edison/start" method="post" class="edison-login">
      <button class="button light">Continue with EDISON</button>
      <small>For linked staff accounts. To link yours, sign in with your password and open Security.</small>
    </form>` : '';
  return welcome(title, `${message}${join?'<p>Your 15-day workspace trial starts when you sign up. No card or automatic charge.</p>':''}<form action="/${join ? 'join' : 'login'}" method="post">
    ${join ? field('Invitation code', 'invite', 'password') + field('Station or company name', 'name', 'text', 'maxlength="120"') : ''}
    ${field('Email', 'email', 'email', 'autocomplete="username" maxlength="254"')}
    ${field(join ? 'Password (12 characters or more)' : 'Password', 'password','password', join ? 'minlength="12" autocomplete="new-password"' : 'autocomplete="current-password"')}
    <button>${join ? 'Create workspace' : title}</button></form>${alternate}
    ${join?'':'<p><a href="/forgot-password">Forgot password?</a></p>'}
    <p><a href="/${join ? 'login' : 'join'}">${join ? 'Already registered? Sign in' : 'Have an invitation? Create your workspace'}</a></p>`);
}
export function newSpot(station, clients) {
  const options = clients.map(c => `<option value="${c.id}" data-brief="${esc(c.brief_notes)}">${esc(c.name)}</option>`).join('');
  return page('New spot', `<p><a href="/start">Use the guided script builder</a> · <a href="/">Back to spot library</a></p><section><form action="/spots" method="post">
    ${field('Spot name','title','text','maxlength="140"')}
    <label>Client<select aria-label="Client" id="draft-client" name="client"><option value="">Spec spot</option>${options}</select></label>
    <label>What should listeners know?<textarea id="draft-brief" name="brief" rows="4" required maxlength="4000"></textarea></label>
    <button>Create draft</button></form><script defer src="/editor-tools.js"></script></section>`, station);
}
export function editor(station, spot, {options, canWrite, clients, audio, revisions, fields, recorded, saved, notice}) {
  if (station.expired) return page(spot.title,`
    <p><a href="/">Back to spot library</a></p>
    <section><h2>Brief</h2><p class="copy">${esc(spot.brief)}</p></section>
    ${options.length ? '<section><h2>Script options</h2>'+options.map(o=>`<h3>${esc(o.label)}</h3><p class="copy">${esc(o.script)}</p>`).join('')+'</section>' : ''}
    <section><h2>Your script</h2><p class="copy">${esc(spot.script) || 'No script saved.'}</p></section>
    ${revisions}${audio}`,station);
  const wordCount = countWords(spot.script);
  return page(spot.title, `<p><a href="/">Back to spot library</a></p>
  ${notice || ''}
  ${saved ? '<p class="notice" role="status">Script saved.</p>' : ''}
  ${spot.script?'<details class="spot-brief"><summary>Brief and script options</summary>':''}
  <section><h2>Brief</h2>
  <p class="copy">${esc(spot.brief)}</p></section>
  ${options.length ? '<section><h2>Choose a script</h2><div class="script-options">' + options.map(o => `<article><h3>${esc(o.label)}</h3><p class="copy">${esc(o.script)}</p>
  <form action="/spots/${spot.id}/script" method="post">${fields}<input type="hidden" name="version" value="${spot.version}">
  <input type="hidden" name="script" value="${esc(o.script)}"><button>Use this script</button></form></article>`).join('') + '</div></section>' :
  canWrite ? `<section><form action="/spots/${spot.id}/options" method="post">
  ${spot.client ? '' : field('Advertiser name','advertiser','text','maxlength="120"')}
  <button>Write three 30-second scripts</button></form></section>` : ''}
  ${spot.script?'</details>':''}
  <section><h2>Your script</h2><form action="/spots/${spot.id}/script" method="post">${fields}
  <input type="hidden" name="version" value="${spot.version}">
  <label>Words to record<textarea aria-label="Words to record" id="script-words" rows="8" maxlength="8000" name="script">${esc(spot.script)}</textarea></label>
  <p class="timing"><span id="word-count">${wordCount} ${wordCount===1?'word':'words'}</span> · <span id="read-clock" data-rate="${WORDS_PER_SECOND}">About ${Math.ceil(wordCount / WORDS_PER_SECOND)} sec to read</span></p>
  ${recorded?'<p>Changed copy saves as a new version so you can keep this recording.</p>':''}
  <button>Save script</button>
  ${spot.script?'<a class="record-link" href="#recording">'+(recorded?'Listen to recording':'Record this script')+' ↓</a>':''}
  <p class="notice" id="save-reminder" role="status" hidden>Save your changes before recording or sharing this script.</p></form><script defer src="/editor-tools.js"></script></section>
  ${audio}
  ${revisions}
  ${!spot.client && clients.length ? `<section><details><summary>Attach this spec spot to a client</summary><form method="post" action="/spots/${spot.id}/attach">
  <label>Client<select name="client">${clients.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
  <button>Attach spot</button></form></details></section>` : ''}`, station);
}
