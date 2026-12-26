const form=document.querySelector('#brand-editor');
const sample=document.querySelector('.brand-sample');
const preview=sample.querySelector('.station-identity');
const image=preview.querySelector('img');
const original=image.getAttribute('src') || '';
const fields=form.elements;
const file=document.querySelector('#brand-file');
const remove=document.querySelector('#brand-remove');
const message=document.querySelector('#brand-upload');
const button=form.querySelector('button[type=submit]');
let sequence=0;

function update() {
  preview.querySelector('strong').textContent=fields.namedItem('name').value.trim() || 'Station name';
  const line=preview.querySelector('small');
  line.textContent=fields.slogan.value.trim();
  line.hidden=!line.textContent;
  sample.dataset.theme=preview.dataset.theme=fields.theme.value;
  const src=fields.logo.value || original;
  remove.hidden=!src;
  const visible=Boolean(src && !fields.remove.checked);
  if (!visible) image.removeAttribute('src');
  else if (image.getAttribute('src')!==src) image.src=src;
  image.hidden=!visible;
  preview.querySelector('.station-stamp').hidden=visible;
}

// Reject files outside the accepted formats before passing bytes to an image
// decoder. Downscale progressively to keep even photographic marks compact.
async function resize(source) {
  if (source.size>4*1024*1024) throw new Error('Choose a logo up to 4 MiB.');
  const bytes=new Uint8Array(await source.slice(0,8).arrayBuffer());
  const png=source.type==='image/png' && [137,80,78,71,13,10,26,10].every((b,i)=>b===bytes[i]);
  const jpeg=source.type==='image/jpeg' && bytes[0]===255 && bytes[1]===216 && bytes[2]===255;
  if (!png&&!jpeg) throw new Error('Choose a PNG or JPEG logo.');
  const bitmap=await createImageBitmap(source);
  try {
    if (!bitmap.width || !bitmap.height || bitmap.width*bitmap.height>24000000)
      throw new Error('Choose an image up to 24 megapixels.');
    const canvas=document.createElement('canvas');
    let scale=Math.min(1,288/bitmap.width,120/bitmap.height);
    for (let i=0;i<7;i++) {
      canvas.width=Math.max(1,Math.floor(bitmap.width*scale));
      canvas.height=Math.max(1,Math.floor(bitmap.height*scale));
      const context=canvas.getContext('2d');
      context.imageSmoothingQuality='high';
      context.drawImage(bitmap,0,0,canvas.width,canvas.height);
      const result=canvas.toDataURL('image/png');
      if (result.startsWith('data:image/png;base64,') && result.length<29000) return result;
      scale*=.8;
    }
    throw new Error('Choose a smaller image or a simpler logo.');
  } finally { bitmap.close(); }
}

form.addEventListener('input',update);
file.onchange=async()=>{
  const id=++sequence;
  const selected=file.files[0];
  button.disabled=Boolean(selected);
  if (!selected) { message.textContent=''; return; }
  message.textContent='Preparing your logo…';
  try {
    const src=await resize(selected);
    if (id!==sequence) return;
    fields.logo.value=src;
    fields.remove.checked=false;
    message.textContent='Logo ready to save.';
    update();
  } catch (error) {
    if (id!==sequence) return;
    message.textContent=error.name==='Error'?error.message:'Couldn’t open this image. Try another PNG or JPEG.';
  } finally {
    if (id===sequence) {
      button.disabled=false;
      file.value='';
    }
  }
};
form.onsubmit=event=>{
  if (button.disabled) event.preventDefault();
  if (fields.remove.checked) fields.logo.value='';
};
document.querySelector('#brand-pick').hidden=!window.createImageBitmap;
if (!window.createImageBitmap) message.textContent='Use a recent browser to add a logo.';
update();
