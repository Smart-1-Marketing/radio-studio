export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, ch => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
}[ch]));

function field(label, name, type = 'text', attrs = '') {
  return `<label>${label}<input type="${type}" name="${name}" required ${attrs}></label>`;
}
export function page(title, body, station) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${esc(title)} · Radio Studio</title><link rel="stylesheet" href="/studio.css">
  <header><a href="/">Radio Studio</a>${station ? `<form action="/logout" method="post"><button class="link">Sign out</button></form>` : ''}</header>
  <main><h1>${esc(title)}</h1>${body}</main></html>`;
}
export function access(join) {
  const title = join ? 'Set up your workspace' : 'Sign in';
  return page(title, `<section><form action="/${join ? 'join' : 'login'}" method="post">
    ${join ? field('Invitation code', 'invite', 'password') + field('Station or company name', 'name', 'text', 'maxlength="120"') : ''}
    ${field('Email', 'email', 'email', 'autocomplete="username" maxlength="254"')}
    ${field(join ? 'Password (12 characters or more)' : 'Password', 'password','password', join ? 'minlength="12" autocomplete="new-password"' : 'autocomplete="current-password"')}
    <button>${join ? 'Create workspace' : title}</button></form></section>
    <p><a href="/${join ? 'login' : 'join'}">${join ? 'Already registered? Sign in' : 'Have an invitation? Create your workspace'}</a></p>`);
}
export function dashboard(station, clients, spots) {
  const options = clients.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  return page(station.name, `<section><h2>Start a spot</h2><form action="/spots" method="post">
    ${field('Spot name','title','text','maxlength="140"')}
    <label>Client<select name="client"><option value="">Spec spot</option>${options}</select></label>
    <label>What should listeners know?<textarea name="brief" required maxlength="4000"></textarea></label>
    <button>Create draft</button></form></section>
    <section><h2>Spot library</h2>${spots.length ? '<ul>' + spots.map(s => `<li><a href="/spots/${s.id}">${esc(s.title)}</a><small>${esc(s.client_name || 'Spec spot')}</small></li>`).join('') + '</ul>' : '<p>Your saved spots will appear here.</p>'}</section>
    <section><details><summary>Clients (${clients.length})</summary><ul>${clients.map(c => `<li>${esc(c.name)}</li>`).join('')}</ul>
    <form action="/clients" method="post">${field('Client name','name','text','maxlength="120"')}<button>Add client</button></form></details></section>`, station);
}
export function editor(station, spot, options, canWrite, clients, audio = '') {
  return page(spot.title, `<p><a href="/">Back to workspace</a></p><section><h2>Brief</h2>
  <p class="copy">${esc(spot.brief)}</p></section>
  ${options.length ? '<section><h2>Choose a script</h2>' + options.map(o => `<article><h3>${esc(o.label)}</h3><p class="copy">${esc(o.script)}</p>
  <form action="/spots/${spot.id}/script" method="post"><input type="hidden" name="version" value="${spot.version}">
  <input type="hidden" name="script" value="${esc(o.script)}"><button>Use this script</button></form></article>`).join('') + '</section>' :
  canWrite ? `<section><form action="/spots/${spot.id}/options" method="post">
  ${spot.client ? '' : field('Advertiser name','advertiser','text','maxlength="120"')}
  <button>Write three 30-second scripts</button></form></section>` : ''}
  <section><h2>Your script</h2><form action="/spots/${spot.id}/script" method="post">
  <input type="hidden" name="version" value="${spot.version}">
  <label>Words to record<textarea rows="8" maxlength="8000" name="script">${esc(spot.script)}</textarea></label>
  <button>Save script</button></form></section>
  ${audio}
  ${!spot.client && clients.length ? `<section><details><summary>Attach this spec spot to a client</summary><form method="post" action="/spots/${spot.id}/attach">
  <label>Client<select name="client">${clients.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
  <button>Attach spot</button></form></details></section>` : ''}`, station);
}
