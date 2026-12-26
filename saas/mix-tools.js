// Mix on the producer’s device. Only a finished, explicitly saved WAV leaves it.
import { deliveryWav, readPCM, timing } from './audio-tools.js';

const rate=48000;
const limit=12*1024*1024;
const block=rate/100;
const toGain=db=>10**(db/20);
const voiceError='Use a saved voice up to 90 seconds with audible speech.';
const bedError='Choose an audible mono or stereo PCM WAV or MP3 between 1 second and 3 minutes.';

function channelsOf(audio,voice) {
  if (audio?.sampleRate!==rate || ![1,2].includes(audio.numberOfChannels) ||
      !Number.isInteger(audio.length) || audio.length<(voice?1:rate) ||
      audio.length>rate*(voice?90:180)) throw new Error(voice?voiceError:bedError);
  return Array.from({length:audio.numberOfChannels},(_,i)=>audio.getChannelData(i));
}

// The stronger channel controls both sides so stereo movement never pans the
// ducking. Measure active 10 ms blocks to avoid boosting a bed with a long tail.
function levels(data,start,end,voice) {
  const rms=new Float32Array(Math.ceil((end-start)/block));
  for (let b=0;b<rms.length;b++) {
    const from=start+b*block;
    const to=Math.min(end,from+block);
    for (const channel of data) {
      let energy=0;
      for (let i=from;i<to;i++) energy+=channel[i]*channel[i];
      if (!Number.isFinite(energy)) throw new Error(voice?voiceError:bedError);
      rms[b]=Math.max(rms[b],Math.sqrt(energy/(to-from)));
    }
  }
  const active=rms.filter(value=>value>.0001).sort();
  if (!active.length) throw new Error(voice?voiceError:bedError);
  return {rms,reference:active[Math.floor(.8*active.length)]};
}

// Look ahead 60 ms, hold for short pauses, then return the bed smoothly.
function duckEnvelope(voice,count,depth) {
  const points=new Float32Array(count+1);
  const quiet=toGain(-depth);
  let last=-1000;
  let gain=1;
  for (let b=0;b<=count;b++) {
    for (let n=b;n<=b+6 && n<voice.rms.length;n++) {
      if (voice.rms[n]>voice.reference*.12) last=n;
    }
    gain+=b-last<14?(quiet-gain)*.65:(1-gain)*.04;
    points[b]=gain;
  }
  return points;
}

export function autoMix(voice,bed,{target,fill=true,level=-8,dip=8,offset=0,fade=.8}) {
  const dry=channelsOf(voice,true);
  const music=channelsOf(bed,false);
  const length=Math.max(voice.length,fill?target*rate:0);
  if (![15,30,60].includes(target) || ![level,dip,offset,fade].every(Number.isFinite) ||
      level< -26 || level> -2 || dip<0 || dip>18 || offset<0 ||
      offset*rate>bed.length-rate || fade<.1 || fade>3) throw new Error('Check the mix settings.');
  const first=Math.round(offset*rate);
  const spoken=levels(dry,0,voice.length,true);
  const track=levels(music,first,Math.min(first+length,bed.length),false);
  const gain=Math.min(toGain(12),toGain(level)*spoken.reference/track.reference);
  const envelope=duckEnvelope(spoken,Math.ceil(length/block),dip);
  const stereo=Math.max(dry.length,music.length)===2;
  // Never truncate a take to fit the server's per-file cap.
  const mono=stereo && 44+length*4>limit;
  const channels=stereo&&!mono?2:1;
  const output=Array.from({length:channels},()=>new Float32Array(length));
  const crossfade=Math.round(.06*rate);
  const fadeOut=Math.min(Math.round(fade*rate),Math.floor(length/2));
  const fadeIn=Math.min(Math.round(.08*rate),Math.floor(length/2));
  const lanes=[new Float32Array(180),new Float32Array(180)];
  let peak=0;
  let index=first;
  const loop=length>bed.length-first;
  for (let i=0;i<length;i++) {
    const b=Math.floor(i/block);
    const volume=envelope[b]+(envelope[b+1]-envelope[b])*(i%block)/block;
    const fades=Math.min(1,i/(fadeIn||1),(length-1-i)/(fadeOut||1));
    const scale=gain*volume*fades;
    const overlap=index-(bed.length-crossfade);
    const lane=Math.floor(i*lanes[0].length/length);
    for (let c=0;c<channels;c++) {
      const source=music[c%music.length];
      let musicSample=mono&&music.length===2?(source[index]+music[1][index])/2:source[index];
      if (loop && overlap>=0) {
        const next=first+overlap;
        const start=mono&&music.length===2?(source[next]+music[1][next])/2:source[next];
        musicSample+=(start-musicSample)*overlap/crossfade;
      }
      const bedSample=musicSample*scale;
      const vocal=i>=voice.length?0:mono&&dry.length===2?(dry[0][i]+dry[1][i])/2:dry[c%dry.length][i];
      output[c][i]=vocal+bedSample;
      peak=Math.max(peak,Math.abs(output[c][i]));
      lanes[0][lane]=Math.max(lanes[0][lane],Math.abs(vocal));
      lanes[1][lane]=Math.max(lanes[1][lane],Math.abs(bedSample));
    }
    if (++index===bed.length) index=first+crossfade;
  }
  if (mono && (!lanes[0].some(v=>v>.0001) || !lanes[1].some(v=>v>.0001)))
    throw new Error('The stereo channels cancel in mono. Use a shorter or mono recording and try again.');
  // Scale all channels together. Sample peak headroom is separate from the
  // saved version's broadcast loudness and true peak checks.
  const ceiling=toGain(-1);
  if (peak>ceiling) for (const channel of output) {
    const trim=ceiling/peak;
    for (let i=0;i<length;i++) channel[i]*=trim;
  }
  return {length,sampleRate:rate,numberOfChannels:channels,getChannelData:c=>output[c],loop,mono,lanes};
}

async function decode(buffer,voice) {
  const message=voice?voiceError:bedError;
  const wav=new DataView(buffer).getUint32(0)===0x52494646;
  if (wav) {
    const pcm=readPCM(buffer);
    if (pcm.frames>pcm.rate*(voice?90:180)) throw new Error(message);
  } else {
    // Read compressed file duration before allocating decoded samples.
    const probe=new Audio();
    const src=URL.createObjectURL(new Blob([buffer],{type:'audio/mpeg'}));
    try {
      await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error(message)),10000);
        probe.onloadedmetadata=()=>{ clearTimeout(timer); resolve(); };
        probe.onerror=()=>{ clearTimeout(timer); reject(new Error(message)); };
        probe.preload='metadata';
        probe.src=src;
      });
      if (!Number.isFinite(probe.duration) || probe.duration>(voice?90:180)+.1) throw new Error(message);
    } finally {
      probe.removeAttribute('src');
      URL.revokeObjectURL(src);
    }
  }
  const context=new OfflineAudioContext(2,1,rate);
  const audio=await context.decodeAudioData(buffer);
  channelsOf(audio,voice);
  return audio;
}

function draw(canvas,lanes,position,solo) {
  const ctx=canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0,0,canvas.width,canvas.height);
  const center=canvas.height/4;
  lanes.forEach((lane,n)=>{
    const max=Math.max(.00001,...lane);
    const step=canvas.width/lane.length;
    ctx.fillStyle=n===0?'#8df1cc':'#ffa180';
    lane.forEach((peak,i)=>{
      const height=Math.max(1.5,center*1.7*Math.sqrt(peak/max));
      ctx.globalAlpha=n && solo ? .12 : i/lane.length<position?1:.62;
      ctx.fillRect(i*step,center*(1+2*n)-height/2,step*.7,height);
    });
  });
  ctx.globalAlpha=1;
  ctx.fillStyle='#fff';
  ctx.fillRect(position*canvas.width,0,2,canvas.height);
}

function setup(panel) {
  if (!window.OfflineAudioContext) return;
  const {spot,version,take}=panel.dataset;
  const target=Number(panel.dataset.target);
  const el=id=>panel.querySelector('#mix-'+id);
  const file=el('file'), save=el('save'), player=el('preview'), work=el('work');
  const dry=el('dry'), wet=el('wet'), download=el('download'), status=el('status');
  const inputs=panel.querySelector('fieldset');
  const canvas=panel.querySelector('canvas');
  const script=document.querySelector('#script-words');
  const source='/spots/'+spot+'/audio?take='+take;
  const controls=['level','dip','offset','fade'];
  const fill=el('fill');
  let voice,bed,lanes,request,blob,url,timer,dryURL,resume;
  let solo=false, saving=false;
  const locked=()=>script && (script.readOnly || script.value!==script.defaultValue);
  function availability() {
    const conflict=Boolean(locked());
    save.disabled=conflict || saving || !blob;
    el('locked').hidden=!conflict || work.hidden;
  }
  if (script) {
    new MutationObserver(availability).observe(script,{attributes:true,attributeFilter:['readonly']});
    script.addEventListener('input',availability);
    document.querySelector('#edit-script')?.addEventListener('click',()=>queueMicrotask(availability));
  }

  function repaint() {
    if (lanes) draw(canvas,lanes,player.currentTime/(fill.checked?target:voice.duration),solo);
  }
  function playback() {
    return {position:player.currentTime,playing:!player.paused};
  }
  function listen(dryOnly,{position,playing}=playback()) {
    player.pause();
    solo=dryOnly;
    dry.setAttribute('aria-pressed',String(solo));
    wet.setAttribute('aria-pressed',String(!solo));
    player.setAttribute('aria-label',solo?'Original recording':'Preview with music');
    player.onloadedmetadata=()=>{
      player.currentTime=position<player.duration?position:0;
      repaint();
      if (playing && panel.open) player.play().catch(()=>{});
    };
    player.src=solo?dryURL:url;
    repaint();
  }
  dry.onclick=()=>{ if (!solo) listen(true); };
  wet.onclick=()=>{ if (solo) listen(false); };
  player.ontimeupdate=repaint;
  panel.ontoggle=()=>{
    if (!panel.open) {
      if (resume) resume.playing=false;
      player.pause();
    }
  };
  function release() {
    clearTimeout(timer);
    player.onloadedmetadata=null;
    player.pause();
    player.removeAttribute('src');
    player.load();
    if (url) URL.revokeObjectURL(url);
    url=blob=lanes=null;
    download.removeAttribute('href');
    availability();
  }
  function render() {
    try {
      const settings={target,fill:fill.checked};
      for (const key of controls) settings[key]=Number(el(key).value);
      const out=autoMix(voice,bed,settings);
      lanes=out.lanes;
      blob=deliveryWav(out);
      request=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('');
      url=URL.createObjectURL(blob);
      download.download='spot-'+spot+'-mix.wav';
      download.href=url;
      el('length').textContent=timing(out.length/rate,target);
      const format=out.numberOfChannels===2?'Stereo':'Mono';
      el('format').textContent=format+' · 48 kHz · 16-bit WAV'+(out.loop?' · Music looped':'')+
        (out.length>voice.length?' · Music extends '+((out.length-voice.length)/rate).toFixed(2)+' s beyond the voice':'')+
        (out.mono?' · Folded to mono to fit the 12 MiB limit. Check both tracks.':'');
      listen(false,resume);
      status.textContent='';
      work.hidden=false;
    } catch (error) {
      release();
      status.textContent=error.message || 'Unable to preview this mix. Try a shorter file.';
    }
    availability();
  }
  function labels() {
    for (const key of controls) {
      const units=key==='level'||key==='dip'?' dB':' s';
      el(key+'-value').textContent=el(key).value+units;
      el(key).setAttribute('aria-valuetext',el(key).value+units);
    }
  }
  function defaults() {
    for (const key of controls) el(key).value=el(key).defaultValue;
    const spare=target-voice.duration;
    fill.checked=spare>0 && spare<=3;
    fill.parentElement.hidden=spare<=0;
    el('offset').max=Math.floor((bed.duration-1)*10)/10;
    el('offset').disabled=Number(el('offset').max)===0;
    labels();
  }
  function update() {
    if (saving || !bed) return;
    labels();
    resume ??= playback();
    release();
    dry.disabled=wet.disabled=true;
    status.textContent='Updating the mix…';
    timer=setTimeout(()=>{
      render();
      resume=undefined;
      dry.disabled=wet.disabled=!blob;
    },180);
  }
  for (const key of controls) el(key).oninput=update;
  fill.onchange=update;
  el('reset').onclick=()=>{ defaults(); update(); };

  const tracks=[...panel.querySelectorAll('[data-bed]')];
  file.onchange=()=>previewTrack(file.files[0]);
  for (const button of tracks) button.onclick=()=>{
    file.value='';
    previewTrack(null,button);
  };
  async function previewTrack(chosen,track) {
    if ((!chosen && !track) || saving || file.disabled) return;
    for (const button of tracks) button.setAttribute('aria-pressed','false');
    release();
    bed=null;
    resume=undefined;
    work.hidden=true;
    if (chosen && (chosen.size<4 || chosen.size>32*1024*1024 || !/\.(wav|mp3)$/i.test(chosen.name))) {
      status.textContent='Choose a PCM WAV or MP3 up to 32 MiB.';
      file.value='';
      return;
    }
    inputs.disabled=file.disabled=true;
    try {
      if (!voice) {
        status.textContent='Loading the saved voice…';
        const response=await fetch(source,{redirect:'error'});
        if (!response.ok) throw new Error();
        // Keep the exact dry recording local across A/B comparisons.
        const original=await response.blob();
        voice=await decode(await original.arrayBuffer(),true);
        dryURL=URL.createObjectURL(original);
      }
      status.textContent='Balancing music with the voice…';
      const music=track?await fetch('/beds/'+track.dataset.bed+'.mp3',{redirect:'error'}):chosen;
      if (track && !music.ok) throw new Error();
      bed=await decode(await music.arrayBuffer(),false);
      if (track) track.setAttribute('aria-pressed','true');
      defaults();
      render();
      dry.disabled=wet.disabled=!blob;
    } catch {
      status.textContent=voice?bedError:'Reopen the spot and check the saved voice. Use audio up to 90 seconds.';
      file.value='';
    } finally { inputs.disabled=file.disabled=false; }
  }

  save.onclick=async()=>{
    if (!blob || saving || locked()) return;
    player.pause();
    status.textContent='Saving a separate version…';
    saving=true;
    inputs.disabled=true;
    availability();
    try {
      const query='?take='+take+'&version='+version+'&request_id='+request;
      const response=await fetch('/spots/'+spot+'/mix'+query,{
        method:'POST',headers:{'Content-Type':'audio/wav'},body:blob,redirect:'error'
      });
      const result=await response.json();
      if (!response.ok && typeof result.error==='string') {
        status.textContent=result.error;
        return;
      }
      if (!response.ok || !/^\/spots\/[1-9]\d*#recording$/.test(result.url)) throw new Error();
      if (locked()) {
        const open=document.createElement('a');
        open.href=result.url;
        open.textContent='Open saved mix';
        status.replaceChildren('Mix saved. Keep your edits before leaving. ',open);
      } else location.assign(result.url);
    } catch {
      status.textContent='Couldn’t confirm the save. Retry this mix or download a local copy.';
    } finally {
      saving=false;
      inputs.disabled=false;
      availability();
    }
  };
  panel.hidden=false;
}

if (typeof document!=='undefined') {
  const panel=document.querySelector('#mix');
  if (panel) setup(panel);
}
