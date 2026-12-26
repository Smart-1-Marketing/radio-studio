{
  const dashboard=document.querySelector('.ap-dash');
  const chooser=dashboard.querySelector('.ap-client');
  const batch=dashboard.querySelector('.ap-batch');
  chooser.querySelector('button').hidden=true;
  chooser.querySelector('select').addEventListener('change',()=>chooser.requestSubmit());
  const bar=dashboard.querySelector('.ap-filters');
  const rows=[...dashboard.querySelectorAll('[data-status]')];
  const chosen=batch?[...batch.querySelectorAll('input[name=take]')]:[];
  function count() {
    if (!batch) return;
    const picks=chosen.filter(el=>el.checked);
    const hidden=picks.filter(el=>el.closest('li').hidden).length;
    const n=picks.length;
    batch.querySelector('.ap-send button').disabled=!n || hidden>0;
    batch.querySelector('.ap-send strong').textContent=hidden?
      'Show all to include '+hidden+' hidden selection'+(hidden===1?'':'s'):
      n?n+' of 10 selected':'Select up to 10 spots';
    chosen.forEach(el=>{el.disabled=!el.checked && n>=10;});
  }
  if (bar) {
    const search=bar.querySelector('input');
    const tabs=[...bar.querySelectorAll('[data-filter]')];
    let filter='all';
    function update() {
      const term=search.value.trim().toLowerCase();
      rows.forEach(row=>{
        row.hidden=(filter!=='all' && row.dataset.status!==filter) ||
          !row.querySelector('.ap-title').textContent.toLowerCase().includes(term);
      });
      dashboard.querySelector('.ap-none').hidden=rows.some(row=>!row.hidden);
      count();
    }
    tabs.forEach(tab=>tab.addEventListener('click',()=>{
      filter=tab.dataset.filter;
      tabs.forEach(t=>t.setAttribute('aria-pressed',String(t===tab)));
      if (filter==='all') search.value='';
      update();
    }));
    search.addEventListener('input',update);
    bar.hidden=false;
    batch?.addEventListener('change',count);
    window.addEventListener('pageshow',update);
    update();
  }
}
