import { transaction } from './db.js';
import { esc, page } from './views.js';

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function field(body, key, limit, required = false) {
  const text = body?.[key] ?? '';
  if (typeof text !== 'string' || text.trim().length > limit || (required && !text.trim())) {
    fail(400, 'Check the client details and try again.');
  }
  return text.trim();
}

const clientQuery = `
  SELECT c.id, c.name, COALESCE(p.contact, '') AS contact,
         COALESCE(p.brief_notes, '') AS brief_notes, COALESCE(p.revision, 0) AS revision
    FROM clients c LEFT JOIN client_profiles p ON p.station=c.station AND p.client=c.id
   WHERE c.station=? AND c.id=?`;

function profileFields(client = {}) {
  return `<label>Client name<input name="name" maxlength="120" required value="${esc(client.name)}"></label>
    <details><summary>Contact and brief notes</summary>
    <label>Main contact<input name="contact" maxlength="160" value="${esc(client.contact)}"></label>
    <label>Starting brief for new spots<textarea name="brief_notes" rows="3" maxlength="2000" placeholder="Brand details, pronunciation or usual call to action">${esc(client.brief_notes)}</textarea></label>
    </details>`;
}

function clientProfile(station, client, spots) {
  const path = '/clients/' + client.id;
  return page(client.name, `<p><a href="/clients">All clients</a></p>
    <section><h2>Commercials</h2>
    ${spots.length ? '<ul class="spot-list">'+spots.map(s =>
      `<li><a href="/spots/${s.id}">${esc(s.title)}</a></li>`).join('')+'</ul>'
      : '<p>This client has no spots yet.</p>'}
    ${station.expired ? '' : `<p><a class="button light" href="/start?client=${client.id}">Start a spot for this client</a></p>
    <details><summary>Start with a blank draft</summary>
    <form method="post" action="/spots"><input type="hidden" name="client" value="${client.id}">
    <label>Spot name<input name="title" maxlength="140" required></label>
    <label>What should listeners know?<textarea name="brief" rows="3" maxlength="4000" required>${esc(client.brief_notes)}</textarea></label>
    <button>Create draft</button></form></details>`}</section>
    <section><h2>Client details</h2>
    ${client.contact ? `<p>Main contact · ${esc(client.contact)}</p>` : ''}
    ${client.brief_notes ? `<p class="copy">${esc(client.brief_notes)}</p>` : ''}
    ${station.expired ? '' : `<details><summary>Edit client details</summary><form method="post" action="${path}">
    <input type="hidden" name="revision" value="${client.revision}">
    ${profileFields(client)}<button>Save client changes</button></form></details>`}</section>`, station);
}

function directory(station, clients, search) {
  const list = clients.map(c => `<li><a href="/clients/${c.id}">${esc(c.name)}</a>
    <small>${c.spots} ${c.spots === 1 ? 'spot' : 'spots'}</small></li>`).join('');
  return page('Clients', `<p><a href="/">Back to workspace</a></p><section>
    <form action="/clients" method="get" role="search"><label>Find a client<input type="search" name="q" maxlength="120" value="${esc(search)}"></label>
    <button>Search clients</button> ${search ? '<a href="/clients">Clear search</a>' : ''}</form>
    ${list ? '<ul class="client-list">'+list+'</ul>' : search ? '<p>No matching clients.</p>'
      : station.expired ? '<p>No saved clients.</p>' : '<p>Add your first client to keep their spots together.</p>'}
    </section>${station.expired ? '' : `<section><h2>Add a client</h2><form method="post" action="/clients">
    ${profileFields()}<button>Save client</button></form></section>`}`, station);
}

export function registerClientRoutes(app, db) {
  // Older workspaces already have clients. Missing optional profiles read as revision zero.
  db.exec(`CREATE TABLE IF NOT EXISTS client_profiles(
    station INTEGER NOT NULL, client INTEGER NOT NULL, contact TEXT NOT NULL,
    brief_notes TEXT NOT NULL, revision INTEGER NOT NULL,
    PRIMARY KEY(station,client), FOREIGN KEY(station,client) REFERENCES clients(station,id)
  )`);
  const saveProfile = db.prepare(`INSERT INTO client_profiles(station,client,contact,brief_notes,revision)
    VALUES (?,?,?,?,1) ON CONFLICT(station,client) DO UPDATE SET
    contact=excluded.contact, brief_notes=excluded.brief_notes, revision=revision+1`);
  const getClient = db.prepare(clientQuery);
  app.get('/clients', (req,res) => {
    const search = field(req.query,'q',120);
    const clients = db.prepare(`SELECT c.id,c.name,COUNT(s.id) AS spots FROM clients c
      LEFT JOIN spots s ON s.station=c.station AND s.client=c.id
      WHERE c.station=? AND instr(lower(c.name),lower(?))>0
      GROUP BY c.id ORDER BY c.name COLLATE NOCASE`).all(req.station.id,search);
    res.send(directory(req.station,clients,search));
  });

  app.post('/clients', (req,res) => {
    const station = req.station.id;
    const name = field(req.body,'name',120,true);
    const contact = field(req.body,'contact',160);
    const notes = field(req.body,'brief_notes',2000);
    const id = transaction(db, () => {
      const result = db.prepare('INSERT INTO clients(station,name) VALUES (?,?) ON CONFLICT DO NOTHING').run(station,name);
      if (!result.changes) fail(409,'A client with this name already exists in your workspace.');
      saveProfile.run(station,result.lastInsertRowid,contact,notes);
      return result.lastInsertRowid;
    });
    res.redirect(303,'/clients/'+id);
  });

  app.get('/clients/:clientId', (req,res) => {
    const client = getClient.get(req.station.id, req.params.clientId);
    if (!client) fail(404,'Client unavailable.');
    const spots = db.prepare('SELECT id,title FROM spots WHERE station=? AND client=? ORDER BY id DESC')
      .all(req.station.id,client.id);
    res.send(clientProfile(req.station,client,spots));
  });

  app.post('/clients/:clientId', (req,res) => {
    const station = req.station.id;
    const id = transaction(db, () => {
      const client = getClient.get(station,req.params.clientId);
      if (!client) fail(404,'Client unavailable.');
      if (String(client.revision)!==req.body?.revision) fail(409,'The client details changed. Reopen the profile before saving.');
      const name = field(req.body,'name',120,true);
      const contact = field(req.body,'contact',160);
      const notes = field(req.body,'brief_notes',2000);
      const taken = db.prepare('SELECT 1 FROM clients WHERE station=? AND name=? COLLATE NOCASE AND id<>?').get(station,name,client.id);
      if (taken) fail(409,'A client with this name already exists in your workspace.');
      db.prepare('UPDATE clients SET name=? WHERE station=? AND id=?').run(name,station,client.id);
      saveProfile.run(station,client.id,contact,notes);
      return client.id;
    });
    res.redirect(303,'/clients/'+id);
  });
}
