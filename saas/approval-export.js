import { Readable, pipeline } from 'node:stream';
import { strToU8, Zip, ZipPassThrough } from 'fflate';

export const slug = s => String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-zA-Z0-9]+/g,'-').slice(0,65).replace(/^-|-$/g,'') || 'commercial';

export function approvalReceipt(row,file) {
  return [row.title.replace(/[\r\n\u2028\u2029]+/g,' '),'Version '+row.edition,'Target length · '+row.target+' seconds',
    'Approved recording · '+file,'Approved via a shared review link',
    row.decided?'Decision recorded · '+new Date(row.decided).toUTCString():'Decision date unavailable',
    row.reviewer?'Reviewer name as entered · '+row.reviewer.replace(/[\u2028\u2029]+/g,' '):'No reviewer name supplied'].join('\r\n');
}

// ZipPassThrough emits synchronously. Drain each small batch before pushing
// more data so a slow connection never queues an entire recording or archive.
function* collectionFiles(items,read,producer) {
  const chunks=[];
  const zip=new Zip((error,chunk)=>{
    if (error) throw error;
    chunks.push(chunk);
  });
  function* entry(name,bytes) {
    const file=new ZipPassThrough(name);
    zip.add(file);
    const step=64*1024;
    for (let pos=0;pos<bytes.length;pos+=step) {
      file.push(bytes.subarray(pos,pos+step),false);
      yield* chunks;
      chunks.length=0;
    }
    file.push(new Uint8Array(0),true);
    yield* chunks;
    chunks.length=0;
  }
  try {
    for (const item of items) {
      // Fetch each exact approved take only when the client can receive it.
      // If access changed mid-export, close the stream without a valid ZIP.
      const row=read(item);
      if (!row) throw new Error('Collection unavailable.');
      const name=String(item.number).padStart(2,'0')+'-'+slug(row.title)+'-V'+row.edition+'-'+row.target+'s';
      const audio=name+(row.mime==='audio/wav'?'.wav':'.mp3');
      const prefix=producer?name+'/':'';
      yield* entry(prefix+audio,row.audio);
      if (producer) {
        yield* entry(prefix+'Script.txt',strToU8(row.script));
        yield* entry(prefix+'Approval.txt',strToU8(approvalReceipt(row,audio)));
      }
    }
    zip.end();
    yield* chunks;
  } finally {
    zip.terminate();
  }
}

// At most one 12 MiB take per export, with a cap across all workspaces on
// the same process. The ordinary per-recording download remains independent.
let inFlight=0;
export function sendCollectionZip(req,res,items,read,producer) {
  if (inFlight>=6) {
    res.set('Retry-After','10');
    throw Object.assign(new Error('Several exports are running. Try again shortly or download each spot individually.'),{status:503});
  }
  res.attachment(producer?'approved-delivery.zip':'approved-spots.zip').type('application/zip');
  if (req.method==='HEAD') return res.end();
  const source=Readable.from(collectionFiles(items,read,producer),{objectMode:false});
  inFlight++;
  // pipeline destroys both streams on a failed read or a disconnected client.
  pipeline(source,res,()=>{ inFlight--; });
}
