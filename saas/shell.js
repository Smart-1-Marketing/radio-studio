const accounts = document.querySelector('.studio-account');
const launcher = document.querySelector('#launcher');
if (accounts) {
  document.addEventListener('click',event=>{
    if (!accounts.contains(event.target)) accounts.open = false;
  });
  document.addEventListener('keydown',event=>{
    if (event.key==='Escape' && accounts.open) {
      accounts.open = false;
      accounts.querySelector('summary').focus();
    }
  });
  const current = location.pathname.split('/')[1];
  for (const a of document.querySelectorAll('.topnav a')) {
    if (a.pathname==='/' ? ['', 'spots'].includes(current) : a.pathname==='/'+current)
      a.setAttribute('aria-current','page');
  }
}
if (launcher && launcher.showModal) {
  const button = document.querySelector('#launch-button');
  const input = launcher.querySelector('input[type=search]');
  const links = [...launcher.querySelectorAll('a')];
  const suggest = launcher.querySelector('output');
  button.hidden = false;
  const open = ()=>{
    launcher.showModal();
    input.focus();
    input.select();
  };
  button.addEventListener('click',open);
  launcher.querySelector('button[type=button]').onclick = ()=>launcher.close();
  launcher.addEventListener('click',event=>{ if (event.target===launcher) launcher.close(); });
  document.addEventListener('keydown',event=>{
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==='k' && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      open();
    }
  });
  input.oninput = ()=>{
    const term = input.value.trim().toLowerCase();
    for (const a of links) a.hidden = !a.textContent.toLowerCase().includes(term);
    suggest.hidden = !term;
    suggest.textContent = term ? 'Press Enter to search commercials for “'+input.value.trim()+'”' : '';
  };
}
for (const node of document.querySelectorAll('time[data-local]')) {
  const time = new Date(node.dateTime);
  if (Number.isFinite(+time)) node.textContent = time.toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
}
document.addEventListener('play',event=>{
  if (event.target.tagName==='AUDIO') for (const audio of document.querySelectorAll('audio')) {
    if (event.target!==audio) audio.pause();
  }
},true);

const inbox = document.querySelector('#updates-bell');
if (inbox) {
  const badge = inbox.querySelector('span');
  if (location.pathname==='/updates') inbox.setAttribute('aria-current','page');
  let lastCheck=Date.now();
  let checking=false;
  async function syncCount() {
    // Leave forms, unsaved recordings and focus exactly where they are.
    if (checking || document.hidden || Date.now()-lastCheck<10000) return;
    checking=true;
    lastCheck=Date.now();
    try {
      const response=await fetch('/updates/count',{redirect:'manual'});
      if (!response.ok) return;
      const {unread}=await response.json();
      if (!Number.isSafeInteger(unread) || unread<0) return;
      badge.textContent=unread>99?'99+':String(unread);
      badge.hidden=!unread;
      inbox.setAttribute('aria-label','Updates, '+unread+' unread');
    } catch { /* The next navigation also refreshes the server-rendered count. */ }
    finally { checking=false; }
  }
  window.addEventListener('pageshow',syncCount);
  document.addEventListener('visibilitychange',syncCount);
  setInterval(syncCount,45000);
}

const printCopy=document.querySelector('#print-copy');
if (printCopy && window.print) {
  printCopy.hidden=false;
  printCopy.onclick=()=>window.print();
}
