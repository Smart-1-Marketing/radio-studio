import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { token, transaction } from './db.js';
import { page, esc } from './views.js';
import { icon } from './icons.js';

const themes={coral:'Coral',mint:'Mint',sky:'Sky',lilac:'Lilac',gold:'Gold'};
const signature=Buffer.from('89504e470d0a1a0a','hex');
const prefix='data:image/png;base64,';
const invalid=message=>{throw Object.assign(new Error(message),{status:400});};
const invalidLogo=()=>invalid('Choose a smaller PNG or JPEG logo and try again.');

function chunk(type,body) {
  const bytes=Buffer.alloc(12+body.length);
  bytes.writeUInt32BE(body.length);
  bytes.write(type,4,4,'ascii');
  body.copy(bytes,8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4,-4)),bytes.length-4);
  return bytes;
}

// Accept only the small, noninterlaced 8-bit RGB(A) PNG produced by canvas.
// Enforce bounds before decompressing. Rebuild the PNG without any metadata,
// ancillary chunks or trailing data before reflecting it to a client.
function logoBytes(value) {
  if (typeof value!=='string' || !value.startsWith(prefix) || value.length>prefix.length+32768) invalidLogo();
  const encoded=value.slice(prefix.length);
  const png=Buffer.from(encoded,'base64');
  if (!png.subarray(0,8).equals(signature) || png.toString('base64')!==encoded) invalidLogo();
  const data=[];
  let header,end=false,blocks=0;
  for(let pos=8;pos<png.length;) {
    if (pos+12>png.length || end || ++blocks>64) invalidLogo();
    const size=png.readUInt32BE(pos);
    const type=png.toString('latin1',pos+4,pos+8);
    const next=pos+12+size;
    if (next>png.length || crc32(png.subarray(pos+4,next-4))!==png.readUInt32BE(next-4)) invalidLogo();
    const body=png.subarray(pos+8,next-4);
    if (type==='IHDR') {
      if (pos!==8 || size!==13 || body[8]!==8 || ![2,6].includes(body[9]) || body[10] || body[11] || body[12])
        invalidLogo();
      header=body;
    } else if (!header) invalidLogo();
    else if (type==='IDAT') data.push(body);
    else if (type==='IEND' && !size) end=true;
    else if (!/^[a-z][a-zA-Z]{3}$/.test(type)) invalidLogo();
    pos=next;
  }
  if (!header || !end || !data.length) invalidLogo();
  const width=header.readUInt32BE(0),height=header.readUInt32BE(4);
  if (!width || !height || width>288 || height>120) invalidLogo();
  const stride=width*(header[9]===6?4:3)+1;
  let pixels;
  try { pixels=inflateSync(Buffer.concat(data),{maxOutputLength:height*stride}); }
  catch { invalidLogo(); }
  if (pixels.length!==height*stride) invalidLogo();
  for(let i=0;i<pixels.length;i+=stride) if (pixels[i]>4) invalidLogo();
  const clean=Buffer.concat([signature,chunk('IHDR',header),chunk('IDAT',deflateSync(pixels)),chunk('IEND',Buffer.alloc(0))]);
  if (clean.length>24576) invalidLogo();
  return clean;
}

export function initBranding(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS station_branding(
    station INTEGER PRIMARY KEY REFERENCES stations(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL, slogan TEXT NOT NULL, theme TEXT NOT NULL,
    logo BLOB, revision TEXT NOT NULL
  )`);
}

function identity(brand) {
  const src=brand.logo?prefix+Buffer.from(brand.logo).toString('base64'):'';
  return `<div class="station-identity" data-theme="${esc(brand.theme)}">
    <span class="station-stamp"${src?' hidden':''}>${icon('sound',25)}</span>
    <img class="station-logo" alt="" ${src?'src="'+src+'"':'hidden'}>
    <div><strong>${esc(brand.display_name)}</strong><small${brand.slogan?'':' hidden'}>${esc(brand.slogan)}</small></div>
  </div>`;
}

const current=(db,id)=>db.prepare('SELECT * FROM station_branding WHERE station=?').get(id);
export function publicBrand(db,stationId) {
  const brand=current(db,stationId);
  return brand ? identity(brand) : '';
}

function render(station,saved,status) {
  const fallback=station.name.trim().slice(0,80);
  const brand=saved || {display_name:fallback,slogan:'',theme:'coral'};
  const feedback=status==='saved'?'Station branding saved. Your shared pages now use the new look.':
    status==='reset'?'Radio Studio branding restored.':'';
  const colors=Object.entries(themes).map(([value,label])=>
    `<label data-theme="${value}"><input type="radio" name="theme" value="${value}"${brand.theme===value?' checked':''}>
      <span><i aria-hidden="true">${icon('tick',16)}</i>${label}</span></label>`).join('');
  return page('Station branding',`<div class="brand-workspace">
    <p class="overline">Workspace settings</p>
    <h1>Station branding</h1>
    <p>Give client reviews and phone recording invitations your station’s look.</p>
    ${feedback?`<p role="status" class="notice">${feedback}</p>`:''}
    <div class="brand-layout">
      <section class="brand-fields">
        <form method="post" action="/branding" id="brand-editor">
          <input name="revision" type="hidden" value="${esc(saved?.revision)}">
          <fieldset${station.expired?' disabled':''}>
            <legend>Station details</legend>
            <label>Display name<input required maxlength="80" name="name" value="${esc(brand.display_name)}"></label>
            <label>Tagline <small>Optional</small><input maxlength="110" name="slogan"
              placeholder="Your local voice" value="${esc(brand.slogan)}"></label>
            <fieldset class="brand-colors"><legend>Accent color</legend>${colors}</fieldset>
            <details id="brand-options"${brand.logo?' open':''}>
              <summary>${brand.logo?'Change logo':'Add a logo'} <small>Optional</small></summary>
              <label id="brand-pick" hidden>Station logo<input type="file" accept="image/png,image/jpeg" id="brand-file"></label>
              <input type="hidden" name="logo" value="">
              <small>PNG or JPEG up to 4 MiB. We resize it on your device and keep a small copy.</small>
              <noscript>Turn on JavaScript to upload a logo.</noscript>
              <label id="brand-remove"${brand.logo?'':' hidden'}><input type="checkbox" name="remove" value="1"> Use station icon instead</label>
              <p id="brand-upload" role="status"></p>
            </details>
            ${station.expired?'':`<button type="submit" class="button light">${icon('tick',17)} Save branding</button>
              <small>Saving updates existing links too. Your workspace name and sign-in stay the same.</small>`}
          </fieldset>
        </form>
        ${saved&&!station.expired?`<details id="brand-reset">
          <summary>Restore Radio Studio branding</summary>
          <p>This removes the custom name, tagline, color and logo from shared pages.</p>
          <form method="post" action="/branding">
            <input name="revision" type="hidden" value="${esc(saved.revision)}">
            <button type="submit" name="reset" value="1" class="quiet">Remove custom branding</button>
          </form>
        </details>`:''}
      </section>
      <section class="brand-preview" aria-label="Sample client page">
        <div class="brand-preview-title"><h2>Client preview</h2><span>Sample review</span></div>
        <div class="brand-sample" data-theme="${esc(brand.theme)}">
          ${identity(brand)}
          <div class="brand-art">
            <p class="eyebrow">Version 1 · 30 sec</p><h3>Weekend spotlight</h3>
            <div aria-hidden="true"><span>${icon('play',19)}</span><span class="brand-wave"></span>0:30</div>
          </div>
          <strong>How does it sound?</strong>
          <span class="brand-sample-button">${icon('tick',17)} Approve this recording</span>
        </div>
        <small>${saved?'Updates appear here as you edit.':'Your shared pages use Radio Studio branding until you save.'}</small>
      </section>
    </div>
    ${station.expired?'':'<script type="module" src="/branding-tools.js"></script>'}
  </div>`,station,{library:true});
}

function field(value,max,required=false) {
  if (typeof value!=='string' || /[\x00-\x1f\x7f\u2028\u2029]/.test(value) ||
      value.length>max || (required&&!value.trim())) invalid('Check the station name and tagline.');
  return value.trim();
}

export function registerBranding(app,db) {
  function owner(req,res,next) {
    if (req.station.role!=='owner') return res.sendStatus(403);
    next();
  }
  app.get('/branding',owner,(req,res)=>{
    res.send(render(req.station,current(db,req.station.id),req.query.status));
  });
  app.post('/branding',owner,(req,res)=>{
    if (req.station.expired) return res.sendStatus(403);
    const {revision,name,slogan='',theme,logo='',remove='',reset=''}=req.body || {};
    const id=req.station.id;
    if (!['','1'].includes(reset) || !['','1'].includes(remove)) invalid('Check the branding options.');
    const changed=transaction(db,()=>{
      const saved=current(db,id);
      if (revision!==(saved?.revision || '')) return false;
      if (reset) {
        db.prepare('DELETE FROM station_branding WHERE station=?').run(id);
        return true;
      }
      if (typeof theme!=='string' || !Object.hasOwn(themes,theme)) invalid('Choose a station color.');
      const display=field(name,80,true);
      const line=field(slogan,110);
      const image=remove?null:logo===''?saved?.logo || null:logoBytes(logo);
      db.prepare(`INSERT INTO station_branding(station,display_name,slogan,theme,logo,revision)
        VALUES(?,?,?,?,?,?) ON CONFLICT(station) DO UPDATE SET
        display_name=excluded.display_name,slogan=excluded.slogan,theme=excluded.theme,
        logo=excluded.logo,revision=excluded.revision`).run(id,display,line,theme,image,token());
      return true;
    });
    if (!changed) return res.status(409).send(page('Branding changed',
      '<p>These settings changed in another tab. <a href="/branding">Reopen branding</a> to see the latest version.</p>',req.station));
    res.redirect(303,'/branding?status='+(reset?'reset':'saved'));
  });
}
