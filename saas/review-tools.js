const audio = document.querySelector('.review-console audio');
const clock = seconds=>Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0');
const more = document.querySelector('#feedback');
const note = document.querySelector('textarea[name=note]');
const stamp = document.querySelector('#timestamp');
if (more) {
  const panel = document.querySelector('#feedback-panel');
  const cancel = document.querySelector('#cancel-feedback');
  const approve = document.querySelector('[value=approved]');
  more.hidden = cancel.hidden = false;
  panel.querySelector('summary').hidden = true;
  const edit = open=>{
    panel.open = open;
    panel.hidden = !open;
    approve.hidden = more.hidden = open;
    approve.disabled = open;
    note.required = open;
    if (open) note.focus();
  };
  edit(false);
  more.onclick = ()=>edit(true);
  cancel.onclick = ()=>{ edit(false); more.focus(); };
  stamp.onclick = ()=>{
    const marker = '['+clock(audio.currentTime)+'] ';
    if (note.value.length+marker.length>note.maxLength) return;
    audio.pause();
    note.setRangeText(marker,note.selectionStart,note.selectionEnd,'end');
    note.focus();
  };
}

const deck = document.querySelector('.review-deck');
const canvas = deck.querySelector('canvas');
const button = deck.querySelector('button');
const slider = deck.querySelector('input');
const time = deck.querySelector('output');
const ctx = canvas.getContext('2d');
function nativePlayer() {
  audio.hidden = false;
  deck.hidden = true;
}
audio.addEventListener('error',()=>{
  nativePlayer();
  document.querySelector('#player-error').textContent='Couldn’t load the recording. Refresh or ask the studio for a new link.';
});
async function setup() {
  if (stamp) stamp.hidden = false;
  if (!ctx || !window.OfflineAudioContext || !(audio.duration>0 && audio.duration<=180)) return;
  // Display amplitude from this recording only. Keep native controls on older devices.
  try {
    const response = await fetch(audio.src,{redirect:'error'});
    if (!response.ok) return;
    const decoder = new OfflineAudioContext(1,1,16000);
    const decoded = await decoder.decodeAudioData(await response.arrayBuffer());
    const samples = decoded.getChannelData(0);
    const peaks = new Array(150).fill(0);
    for (let i=0;i<samples.length;i++) {
      const index = Math.floor(i*peaks.length/samples.length);
      peaks[index] = Math.max(peaks[index],Math.abs(samples[i]));
    }
    const max = Math.max(.001,...peaks);
    function paint() {
      const ratio = audio.currentTime/audio.duration;
      time.textContent = clock(audio.currentTime)+' / '+clock(audio.duration);
      slider.value = Math.round(1000*ratio);
      slider.setAttribute('aria-valuetext',time.textContent);
      ctx.clearRect(0,0,canvas.width,canvas.height);
      peaks.forEach((peak,i)=>{
        const h = Math.max(6,140*Math.sqrt(peak/max));
        ctx.fillStyle = i<ratio*peaks.length ? '#8df1cc' : '#8ca0b6';
        ctx.fillRect(8*i,75-h/2,5,h);
      });
    }
    function state() {
      button.setAttribute('aria-pressed',String(!audio.paused));
      button.title = audio.paused?'Play':'Pause';
      button.setAttribute('aria-label',button.title+' recording');
    }
    slider.oninput = ()=>{audio.currentTime = audio.duration*slider.value/1000;paint();};
    button.onclick = ()=>audio.paused ? audio.play().catch(nativePlayer) : audio.pause();
    audio.onplay = audio.onpause = state;
    audio.ontimeupdate = paint;
    state();
    paint();
    deck.hidden = false;
    audio.hidden = true;
  } catch { nativePlayer(); }
}
if (audio.readyState>0) setup();
else audio.addEventListener('loadedmetadata',setup,{once:true});
