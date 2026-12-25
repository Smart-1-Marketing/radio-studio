const searchForm = document.querySelector('.library-search');
searchForm.querySelector('select').addEventListener('change',()=>searchForm.requestSubmit());
const clock = seconds => Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0');
for (const toggle of document.querySelectorAll('.audition-toggle')) {
  const row = toggle.closest('li');
  const audio = row.querySelector('audio');
  const bar = row.querySelector('.audition-flow');
  const time = bar.querySelector('output');
  const slider = bar.querySelector('input');
  const title = row.querySelector('.spot-title').textContent;
  function pressed(value) {
    toggle.setAttribute('aria-pressed',String(value));
    toggle.setAttribute('aria-label',(value?'Pause ':'Play ')+title);
  }
  toggle.hidden = false;
  toggle.onclick = async ()=>{
    if (!audio.paused) return audio.pause();
    try { await audio.play(); }
    catch {
      pressed(false);
      bar.hidden = false;
      slider.hidden = true;
      time.textContent = 'Reopen the spot to listen.';
    }
  };
  audio.onplay = ()=>{
    bar.hidden = false;
    slider.hidden = false;
    pressed(true);
  };
  audio.onpause = ()=>pressed(false);
  audio.ontimeupdate = ()=>{
    if (!Number.isFinite(audio.duration)) return;
    slider.value = audio.currentTime/audio.duration*1000;
    time.textContent = clock(audio.currentTime)+' / '+clock(audio.duration);
    slider.setAttribute('aria-valuetext',time.textContent);
  };
  slider.oninput = ()=>{ if (Number.isFinite(audio.duration)) audio.currentTime = slider.value/1000*audio.duration; };
  audio.onended = ()=>{ bar.hidden = true; pressed(false); };
}
