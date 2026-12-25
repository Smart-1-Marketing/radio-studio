import { createHmac } from 'node:crypto';
import { transaction } from './db.js';
import { icon } from './icons.js';
import { esc,page } from './views.js';

const sample = 'Client name,Contact,Business facts\r\n"Lantern Books, Inc.",Rae,Open late on Fridays\r\nHarvest Café,,Fresh bread daily\r\n';
const labels = ['Client name','Contact','Business facts'];
const headers = [
  ['client name','name','client','business','company','business name','company name','advertiser'],
  ['contact','main contact','contact name','email','phone','contact info'],
  ['business facts','notes','brief notes','brief','facts']
];
const key = value=>value.normalize('NFC').toLowerCase();
function invalid(message) { throw Object.assign(new Error(message),{status:400}); }

// A quoted cell can contain delimiters, doubled quotes, or an entire paragraph.
function cells(source) {
  const rows = [];
  // Tabs copied from spreadsheets take precedence over commas in names.
  // Quoted tabs inside CSV cells should not change the delimiter.
  const separator=source.replace(/"(?:[^"]|"")*"/g,'').includes('\t')?'\t':',';
  let row=[], value='', quoted=false, closed=false;
  for (let i=0;i<=source.length;i++) {
    const ch=source[i] ?? '\n';
    if (quoted) {
      if (ch!=='"') value+=ch;
      else if (source[i+1]==='"') { value+='"'; i++; }
      else { quoted=false; closed=true; }
    } else if (ch===separator || ch==='\n') {
      row.push(value.trim());
      value=''; closed=false;
      if (ch==='\n') {
        if (row.some(Boolean)) rows.push(row);
        row=[];
      }
    } else if (closed) {
      if (ch!==' ') invalid('Check the text after a closing quote on row '+(rows.length+1)+'.');
    } else if (ch==='"' && !value.trim()) {
      value=''; quoted=true;
    } else value+=ch;
  }
  if (quoted) invalid('Close the quotation marks on row '+(rows.length+1)+'.');
  return rows;
}

function parse(source) {
  if (!source.trim()) invalid('Paste at least one client name.');
  if (source.includes('\0')) invalid('Remove unsupported characters from the sheet.');
  if (new URLSearchParams({rows:source.replace(/\n/g,'\r\n')}).toString().length>65000)
    invalid('This list is too long. Paste fewer rows at a time.');
  let rows=cells(source);
  if (!rows.length) invalid('Paste at least one client name.');
  const columns=rows[0].map(value=>headers.findIndex(aliases=>aliases.includes(key(value).replace(/[_-]+/g,' '))));
  const heading=columns.includes(0);
  if (!heading && columns.length>1 && columns.every(n=>n>0))
    invalid('Include a Client name column in your spreadsheet.');
  const order=heading ? columns : [0,1,2];
  if (heading) {
    if (columns.includes(-1) || new Set(columns).size!==columns.length)
      invalid('Use each header only once. Choose Client name, Contact or Business facts.');
    rows=rows.slice(1);
  }
  if (!rows.length) invalid('Add client rows below the header.');
  if (rows.length>100) invalid('Paste up to 100 clients at a time.');
  return rows.map((row,i)=>{
    const number=i+(heading?2:1);
    if (row.length>order.length) invalid('Row '+number+' has extra columns. Put quotes around fields with commas.');
    const [name,contact,brief_notes]=labels.map((label,n)=>{
      const value=row[order.indexOf(n)] || '';
      const limit=[120,160,2000][n];
      if (!n && !value) invalid('Add a client name on row '+number+'.');
      if (value.length>limit) invalid('Row '+number+' · '+label+' must be '+limit+' characters or less.');
      return n===2 ? value : value.replace(/[\n\t]+/g,' ');
    });
    return {name,contact,brief_notes};
  });
}

function sheet(station,source='',error='',rows=[],proof='') {
  const count=rows.filter(row=>!row.skip).length;
  const skipped=rows.length-count;
  const preview=rows.length>0;
  return page(preview?'Review clients':'Import clients',`<div class="client-studio cl-import">
    <a class="cl-back" href="/clients">${icon('back')} All clients</a>
    <h1>${preview?'Review clients':'Import clients'}</h1>
    <section class="cl-brand">
      ${error?`<p class="cl-warning" role="alert">${esc(error)}</p>`:''}
      <form method="post" action="/clients/import" autocomplete="off">
        ${preview?`<header><span>${icon('people')}</span><div><h2>${count} ready to add · ${skipped} skipped</h2>
          <small>Existing profiles stay unchanged. No messages will be sent.</small></div></header>
          <ul class="cl-preview">${rows.map(row=>`<li><div><strong>${esc(row.name)}</strong>
            ${row.contact?`<small>${esc(row.contact)}</small>`:''}
            ${row.brief_notes?`<p>${esc(row.brief_notes)}</p>`:''}</div>
            <span class="cl-badge ${row.skip?'':'cl-approved'}">${row.skip || 'New'}</span></li>`).join('')}</ul>
          ${count?`<input type="hidden" name="proof" value="${proof}">
            <button class="cl-cta" formaction="/clients/import/add">${icon('plus')} Add ${count} client${count===1?'':'s'}</button>`:''}
          <details class="cl-edit"${count?'':' open'}><summary>${icon('script')} Edit pasted rows ${icon('down')}</summary>`:''}
        <header><span>${icon('copy')}</span><div><h2>Paste from a spreadsheet</h2>
          <small>Copy up to 100 rows from Excel, Google Sheets or a CSV.</small></div></header>
        <div class="cl-example">${labels.map((label,i)=>`<div><b>${label}</b><span>${['Lantern Books','Rae','Open late on Fridays'][i]}</span></div>`).join('')}</div>
        <p>Only the name is required. Use this order or include headers to rearrange columns.</p>
        <label>Client rows<textarea name="rows" rows="6" required spellcheck="false" placeholder="Paste your rows here">\n${esc(source)}</textarea></label>
        <div class="cl-import-actions"><a class="cl-back" download href="/clients/import/template.csv">${icon('download')} CSV template</a>
          <button>${preview?'Refresh preview':'Preview clients'} ${icon('arrow')}</button></div>
        ${preview?'</details>':'<small>Check the list before saving. Matching names will be skipped.</small>'}
      </form></section><script defer src="/client-tools.js"></script></div>`,station,{library:true});
}

export function registerClientImport(app,db,save) {
  app.get('/clients/import',(req,res)=>req.station.expired ? res.redirect(303,'/usage') : res.send(sheet(req.station)));
  app.get('/clients/import/template.csv',(req,res)=>res.attachment('clients.csv').send('\uFEFF'+sample));
  const existing=db.prepare('SELECT name FROM clients WHERE station=?');
  const insert=db.prepare('INSERT INTO clients(station,name) VALUES (?,?)');
  function handle(req,res,adding) {
    if (typeof req.body?.rows!=='string') invalid('Paste your spreadsheet rows.');
    const source=req.body.rows.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
    const station=req.station.id;
    let rows;
    try { rows=parse(source); }
    catch (e) {
      if (e.status!==400) throw e;
      return res.status(400).send(sheet(req.station,source,e.message));
    }
    // Tie confirmation to the signed-in session and exact preview. Recheck
    // duplicate names inside the same write transaction as the inserts.
    function review() {
      const saved=new Set(existing.all(station).map(row=>key(row.name)));
      const seen=new Set();
      for (const row of rows) {
        const name=key(row.name);
        row.skip=saved.has(name)?'Saved':seen.has(name)?'Repeated':'';
        seen.add(name);
      }
      const proof=createHmac('sha256',req.sessionHash).update(JSON.stringify(['client-import',station,rows])).digest('hex');
      const ready=rows.filter(row=>!row.skip);
      if (adding && proof===req.body.proof && ready.length) {
        for (const row of ready) {
          const result=insert.run(station,row.name);
          save(station,{id:result.lastInsertRowid},row);
        }
        return {added:ready.length};
      }
      return {proof};
    }
    const result=adding ? transaction(db,review) : review();
    if (result.added) return res.redirect(303,'/clients?added='+result.added);
    const error=adding?'The list changed. Check this preview before adding clients.':'';
    res.status(adding?409:200).send(sheet(req.station,source,error,rows,result.proof));
  }
  app.post('/clients/import',(req,res)=>handle(req,res,false));
  app.post('/clients/import/add',(req,res)=>handle(req,res,true));
}
