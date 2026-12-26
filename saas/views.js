import { clientNameKey } from './spec-client.js';
import { icon } from './icons.js';
import { countWords, WORDS_PER_SECOND } from '../src/services/speech.js';

export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, ch => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
}[ch]));

function field(label, name, type = 'text', attrs = '') {
  return `<label>${label}<input type="${type}" name="${name}" required ${attrs}></label>`;
}
function workspaceNav(station,trial,reminder) {
  const initial = esc([...station.name.trim()][0]?.toUpperCase());
  const destinations = [['/','library','Spot library'],['/clients','people','Clients'],['/approvals','circle','Approvals'],['/voices','mic','Edison Voice'],['/team','people','Team'],['/usage','levels','Usage'],
    ...(station.role==='owner' ? [['/billing','folder','Billing'],['/branding','sound','Station branding']] : []),['/security','circle','Security']];
  const shortcuts = [...(station.expired?[]:[['/start','plus','New spot']]), ...destinations,['/updates','bell','Updates']];
  const unread=station.updates || 0;
  const navLink = ([href,key,label])=>`<a href="${href}">${icon(key,17)} ${label}</a>`;
  return `<nav class="topnav" aria-label="Workspace">
    ${destinations.slice(0,5).map(([href,,label])=>`<a href="${href}">${label}</a>`).join('')}
    </nav>
    <div class="studio-nav-tools">
      <button id="launch-button" class="quiet" aria-label="Find spots and shortcuts" title="Find spots and shortcuts" hidden>${icon('search')}<kbd>⌘ K</kbd></button>
      ${trial}
      <a id="updates-bell" href="/updates" title="Updates" aria-label="Updates, ${unread} unread">${icon('bell',21)}
        <span${unread?'':' hidden'}>${unread>99?'99+':unread}</span></a>
      <details class="studio-account"><summary aria-label="Workspace menu"><span>${initial}</span>${icon('down',15)}</summary>
        <div class="account-menu">
          <strong>${esc(station.name)}</strong><small>${station.role==='owner'?'Owner':'Teammate'}</small>
          ${trial}
          ${destinations.slice(3).map(navLink).join('')}
          ${reminder}
          <form action="/logout" method="post"><button class="link">Sign out</button></form>
        </div>
      </details>
    </div>
    <dialog id="launcher" aria-label="Studio shortcuts"><div class="shortcut-box">
      <form method="get" action="/#commercials">${icon('search')}<input type="search" name="q" aria-label="Search spots" placeholder="Find a commercial or a shortcut" maxlength="160"><button type="button" class="quiet" aria-label="Close">${icon('close')}</button></form>
      <output hidden></output>${shortcuts.map(navLink).join('')}
    </div></dialog>`;
}

export function page(title, body, station, {library=false,brand=''}={}) {
  const daysLeft = station?.trialEnds ? Math.ceil((station.trialEnds-Date.now())/86400000) : 0;
  const trial = daysLeft>0 ? `<a href="/usage" class="trial-chip">Trial · ${daysLeft} ${daysLeft===1?'day':'days'} left</a>` : '';
  const reminder = station?.needsBackup ? '<a class="backup-link" href="/security">Save a password recovery code</a>' : '';
  const ended = station?.expired ? '<aside class="trial-ended">Editing paused. You can still view work and download recordings. <a href="/usage">Review access</a></aside>' : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${esc(title)} · Radio Studio</title><link rel="preload" href="/assets/manrope.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="icon" type="image/svg+xml" href="/assets/signal.svg"><link rel="stylesheet" href="/studio.css"><script defer src="/shell.js"></script></head><body>
  <a class="skip" href="#content">Skip to content</a>
  <header class="mast"><div class="mast-inner">${brand || `<a class="wordmark" href="/"><span aria-hidden="true" class="signal"><i></i><i></i><i></i><i></i><i></i></span>Radio Studio</a>
  ${station ? workspaceNav(station,trial,reminder) : '<span class="byline">By Smart 1</span>'}`}</div></header>
  <main id="content" class="${library?'workspace':'inner-page'}">${ended}
  ${library?'':'<h1>'+esc(title)+'</h1>'}${body}</main></body></html>`;
}

export function welcome(title,body) {
  const login = title==='Sign in';
  return page(title,`<div class="welcome${login?' entry':''}">
    <div class="studio-shot">
      <div class="shot-copy">
        <p class="eyebrow">Commercial production</p>
        <h2>From first line<br>to <em>air time.</em></h2>
        <p>Write a spot, record a voice and get client approval. All in one studio.</p>
        <div class="welcome-links">${login?'<a class="button light" href="/trial">Start a free 15-day trial '+icon('arrow')+'</a>':''}
        <a href="/demo">${icon('play',16)} Try a sample script</a></div>
      </div>
    </div>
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
export function rehearsal() {
  return `<dialog id="rehearsal" aria-labelledby="rehearse-title">
    <div class="start-title"><h2 id="rehearse-title">Read along</h2>
      <button type="button" id="rehearse-close" autofocus>Close</button></div>
    <p class="rehearse-help">Follow the highlight out loud. Your microphone stays off.</p>
    <div id="rehearse-text" tabindex="0"></div>
    <progress aria-label="Rehearsal progress" id="rehearse-track" value="0" max="1"></progress>
    <div class="start-title">
      <span id="rehearse-clock" role="timer"></span>
      <button type="button" id="rehearse-restart">Restart</button>
      <button type="button" id="rehearse-pause">Pause</button>
    </div></dialog>`;
}

function specClient(spot,clients) {
  const path='/spots/'+spot.id;
  const advertiser=spot.advertiser?.length<=120?spot.advertiser:'';
  const match=advertiser && clients.find(c=>clientNameKey(c.name)===clientNameKey(advertiser));
  const create=`<form method="post" action="${path}/new-client">
    <input type="hidden" name="version" value="${spot.version}">
    <label>Client name<input name="name" required maxlength="120" placeholder="Business or advertiser" value="${match?'':esc(advertiser)}"></label>
    <label>Main contact <span>Optional</span><input name="contact" maxlength="160" placeholder="Name, email or phone"></label>
    <button class="button light">${icon('plus',17)} Save to new client</button>
  </form>`;
  const existing=`<form method="post" action="${path}/attach">
    <label>Saved client<select name="client" required>
      <option value="">Choose a client</option>
      ${clients.map(c=>`<option value="${c.id}"${match===c?' selected':''}>${esc(c.name)}</option>`).join('')}
    </select></label>
    <button class="button light">${icon('folder',17)} Save to client</button>
  </form>`;
  return `<section id="spec-client"><details>
    <summary>${icon('people',17)} Save spec to a client</summary>
    <p class="spec-hint">Keep this version, its recording and any review links together.</p>
    ${match?existing:create}
    ${clients.length?`<details class="alternate">
      <summary>${match?'Create a different client':'Choose a saved client'}</summary>
      ${match?create:existing}</details>`:''}
    <p class="spec-warning" role="status" tabindex="-1"></p>
  </details></section>`;
}

export function editor(station,spot,{campaign,direction,options,canWrite,clients,audio,revisions,fields,recorded,saved,notice,brand,edition,draftKey,feedback,clientPanel,snap,sourceNote,parentKey,history}) {
  const words = countWords(spot.script);
  const client = clients.find(c=>c.id===spot.client);
  const path = '/spots/'+spot.id;
  const done = feedback?.decision==='approved';
  const changes = feedback?.decision==='changes';
  const state = done?'Approved':changes?'Changes requested':(feedback?.expires>Date.now() || feedback?.boards?.length)?'In review':
    recorded?'Recorded':spot.script?'Script ready':'Draft';
  const stage = (title,n,ready,anchor)=>`<${anchor?'a href="#'+anchor+'"':'span'} class="step${ready?' complete':''}"><i>${ready?icon('tick',14):n}</i>${title}</${anchor?'a':'span'}>`;
  const badge = `<p class="production-line">${client?`<a href="/clients/${client.id}">${esc(client.name)}</a>`:station.expired?'Spec spot':'<a href="#spec-client">Spec spot</a>'} · Version ${edition} · ${spot.target} seconds</p>`;
  const header = `<a class="bread" href="/">${icon('back',16)} Spot library</a>
    <div class="spot-heading"><div>${badge}<h1>${esc(spot.title)}</h1></div>
      <span class="state${done?' state-approved':changes?' state-changes':recorded?' state-review':''}">${state}</span></div>`;
  if (station.expired) return page(spot.title,`${header}<div class="production-space">
    <div><section><h2>Your script</h2><p class="copy">${esc(spot.script) || 'No script saved.'}</p></section>
    ${audio}${clientPanel}${snap}${campaign || ''}</div>
    <aside><section><h2>Brief</h2><p class="copy">${esc(spot.brief)}</p></section>
    ${options.length ? '<section><h2>Script options</h2>'+options.map(o=>`<h3>${esc(o.label)}</h3><p class="copy">${esc(o.script)}</p>`).join('')+'</section>' : ''}
    ${history?'<section>'+history+'</section>':''}${revisions}</aside></div>`,station,{library:true});
  const directions = `<section class="brief-box" id="script-options"><details${spot.script && !options.length?'':' open'}><summary>${icon('folder',17)} Brief and script options</summary>
    <p class="copy">${esc(spot.brief)}</p>
    ${options.length ? '<h3>Choose a script</h3><div class="script-options">' + options.map(o => `<article><h3>${esc(o.label)}</h3><p class="copy">${esc(o.script)}</p>
    <form action="${path}/script" method="post">${fields}<input type="hidden" name="version" value="${spot.version}">
    <input type="hidden" name="script" value="${esc(o.script)}"><button>Use this script</button></form></article>`).join('') + '</div>' :
    canWrite ? `<form action="${path}/options" method="post">
    ${spot.client ? '' : field('Advertiser name','advertiser','text','maxlength="120"')}
    <button>Write three ${spot.target}-second scripts</button><small>Uses one AI script batch.</small></form>` : ''}
    </details></section>`;
  return page(spot.title,`${header}
    ${notice || ''}${saved ? '<p class="notice" role="status">Script saved.</p>' : ''}
    <div class="production-space">
      <div class="studio-main">
        <section class="script-desk" id="script">
          <div class="script-top"><h2>Your script</h2><div>${spot.script?`<a class="quiet button" href="${path}/script.txt" aria-label="Download saved script" title="Download saved script" download>${icon('download',17)}</a>`:''}
            <button type="button" class="quiet" id="copy-script" aria-label="Copy script" title="Copy script" hidden>${icon('copy',17)} Copy</button></div>
          </div>
          ${sourceNote || ''}
          ${direction || ''}
          ${brand?.pronunciation?`<p class="brand-tip">${icon('sound',17)} <strong>Pronunciation</strong> ${esc(brand.pronunciation)}</p>`:''}
          <form action="${path}/script" id="edit-script" method="post"${client?' data-client':''} data-draft="${draftKey}" data-parent="${parentKey}" data-target="${spot.target}">${fields}
            <input type="hidden" name="version" value="${spot.version}">
            <textarea aria-label="Words to record" id="script-words" placeholder="Write the words you want your listener to hear…" rows="6" maxlength="8000" name="script">${esc(spot.script)}</textarea>
            <div class="timing"><span id="word-count">${words} ${words===1?'word':'words'}</span>
              <span id="read-clock" data-rate="${WORDS_PER_SECOND}">About ${Math.ceil(words / WORDS_PER_SECOND)} sec to read</span>
              <span id="slot-fit"></span></div>
            <div class="script-utilities">
              <button type="button" class="link" id="start-read" hidden>${icon('clock',16)} Rehearse</button>
              ${spot.script?`<a target="_blank" rel="noopener" href="${path}/copy-sheet">${icon('folder',16)} Print saved script</a>`:''}
            </div>
            <details id="spoken-view" hidden><summary>Check how numbers and dates read aloud</summary><p class="copy"></p></details>
            ${brand?.disclaimer?`<div class="script-terms" hidden><p class="copy">${esc(brand.disclaimer)}</p>
              <button type="button" class="quiet">Add client disclaimer</button></div>`:''}
            <p class="draft-reminder" id="restore-note" hidden>You have unsaved edits in this tab.
              <button type="button" class="link" id="restore-copy">Restore edits</button><button type="button" class="link" id="discard-copy">Dismiss</button></p>
            <p class="notice" id="save-reminder" role="status" hidden>${recorded?'Saving this script creates a new version and keeps your recording.':'Save your edits before recording or sharing.'}</p>
            <div class="script-actions"><button>${recorded?'Save script as new version':'Save script'}</button>
              <button type="button" class="quiet" id="reset-script" hidden>Undo edits</button>
              ${spot.script?`<a class="record-link button light" href="#recording">${recorded?'Listen to recording':'Record this script'} ${icon(recorded?'play':'mic',17)}</a>`:''}
            </div>
            <small id="edit-status" role="status"></small>
          </form>
        </section>
        ${audio}
        ${directions}
      </div>
      <aside class="spot-sidebar">
        <div class="step-line">${stage('Script',1,!!spot.script,'script')}${stage('Voice',2,recorded,'recording')}${stage('Review',3,done,recorded?'client-review':'')}</div>
        ${!spot.client?specClient(spot,clients):''}
        ${snap}${clientPanel}${campaign || ''}
        ${history?'<section>'+history+'</section>':''}
        ${revisions}
      </aside>
    </div>${rehearsal()}<script defer src="/editor-tools.js"></script>`,station,{library:true});
}
