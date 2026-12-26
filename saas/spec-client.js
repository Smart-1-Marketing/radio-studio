import { transaction } from './db.js';

function fail(status,message) { throw Object.assign(new Error(message),{status}); }

function field(value,limit,required=false) {
  if (typeof value!=='string' || /[\x00-\x1f\x7f\u2028\u2029]/.test(value) ||
      value.length>limit || (required && !value.trim()))
    fail(400,'Enter a client name up to 120 characters and an optional contact up to 160 characters.');
  return value.trim();
}

// Match older client names as well as names entered in the new form. Keep the
// original display spelling and never overwrite an existing client's profile.
export function clientNameKey(name) {
  return name.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
}

export function registerSpecClient(app,db) {
  app.post('/spots/:id/new-client',(req,res)=>{
    const station=req.station.id;
    const {name:rawName,contact:rawContact='',version}=req.body||{};
    const name=field(rawName,120,true);
    const contact=field(rawContact,160);
    const key=clientNameKey(name);
    transaction(db,()=>{
      if (req.station.expired) fail(403,'Workspace access is paused.');
      const spot=db.prepare('SELECT id,client,version FROM spots WHERE id=? AND station=?').get(req.spot.id,station);
      if (!spot) fail(404,'Spot unavailable.');
      if (spot.client!==null) fail(409,'This spot already belongs to a client.');
      if (version!==String(spot.version)) fail(409,'This spot changed. Reopen the spot and try again.');
      const existing=db.prepare('SELECT name FROM clients WHERE station=?').iterate(station);
      for (const client of existing) {
        if (clientNameKey(client.name)===key)
          fail(409,'This client already exists. Go back to the spot and choose the saved client.');
      }
      const id=db.prepare('INSERT INTO clients(station,name) VALUES (?,?)').run(station,name).lastInsertRowid;
      db.prepare(`INSERT INTO client_profiles(station,client,contact,brief_notes,revision)
        VALUES (?,?,?,'',1)`).run(station,id,contact);
      // Change only the client reference. Keep the same recording, decision,
      // review links and script history, including an approved spec spot.
      const saved=db.prepare('UPDATE spots SET client=? WHERE station=? AND id=? AND client IS NULL AND version=?')
        .run(id,station,spot.id,spot.version);
      if (!saved.changes) fail(409,'This spot changed. Reopen the spot and try again.');
    });
    res.redirect(303,'/spots/'+req.spot.id);
  });
}
