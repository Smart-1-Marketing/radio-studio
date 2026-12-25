(() => {
  const rowsInput=document.querySelector('.cl-import textarea');
  if (rowsInput) {
    const add=rowsInput.form.querySelector('[formaction]');
    rowsInput.addEventListener('input',()=>{
      if (add) add.disabled=rowsInput.value!==rowsInput.defaultValue;
      const encoded=new URLSearchParams({rows:rowsInput.value.replace(/\n/g,'\r\n')});
      rowsInput.setCustomValidity(encoded.toString().length>65000?'This list is too long. Paste fewer rows at a time.':'');
    });
  }
  const panel = document.querySelector('[data-directory]');
  if (!panel) return;
  const filters = Array.from(panel.querySelectorAll('[data-filter]'));
  const rows = Array.from(panel.querySelectorAll('[data-groups]'),row=>({
    row,
    groups:row.dataset.groups.split(' '),
    text:Array.from(row.querySelector('.cl-match').children,child=>child.textContent).join(' ').toLowerCase()
  }));
  const search = panel.querySelector('input[type="search"]');
  let selected = 'all';
  function apply() {
    const key = search?.value.trim().toLowerCase() || '';
    const totals = new Map();
    let visible = 0;
    for (const {row,groups,text} of rows) {
      const match = text.includes(key);
      if (match) for (const group of ['all',...groups]) totals.set(group,(totals.get(group)||0)+1);
      row.hidden = !match || (selected!=='all' && !groups.includes(selected));
      if (row.hidden) {
        row.querySelector('audio')?.pause();
      } else {
        visible++;
        for (const badge of row.querySelectorAll('.cl-activity [data-badge]')) {
          badge.hidden = (selected==='all' ? groups[0] : selected)!==badge.dataset.badge;
        }
      }
    }
    for (const button of filters) {
      button.setAttribute('aria-pressed',String(button.dataset.filter===selected));
      button.querySelector('span').textContent = totals.get(button.dataset.filter)||0;
    }
    panel.querySelector('.cl-empty').hidden = visible>0;
  }
  if (filters.length) {
    panel.querySelector('.cl-filters').hidden = false;
    for (const button of filters) button.addEventListener('click',()=>{
      selected = button.dataset.filter;
      apply();
    });
    // A server-filtered list may not contain everything needed by the next query.
    if (search && !search.defaultValue) {
      // Keep searches for private contacts out of the URL in modern browsers.
      search.form.hidden = false;
      search.form.querySelector('button')?.remove();
      search.form.addEventListener('submit',event=>event.preventDefault());
      search.addEventListener('input', apply);
      apply();
    }
  }
  panel.addEventListener('play',event=>{
    for (const audio of panel.querySelectorAll('audio')) if (audio!==event.target) audio.pause();
  },true);
  const add = document.querySelector('#add-client input');
  document.querySelector('a[href="#add-client"]')?.addEventListener('click',()=>add?.focus({preventScroll:true}));
})();
