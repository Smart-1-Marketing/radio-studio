const words = document.querySelector('#script-words');
if (words) {
  const count = document.querySelector('#word-count');
  const clock = document.querySelector('#read-clock');
  const updateTiming = () => {
    const dirty = words.value!==words.defaultValue;
    const controls = document.querySelector('#record-actions');
    if (controls) controls.disabled = dirty;
    const link = document.querySelector('.record-link');
    if (link) link.hidden = dirty;
    document.querySelector('#save-reminder').hidden = !dirty;
    for (const button of document.querySelectorAll('#client-review form[action$="/share"] button, #recording form[action$="/versions"] button, #snap form[action$="/snap"] button'))
      button.disabled = dirty;
    const total = words.value.trim().split(/\s+/).filter(Boolean).length;
    count.textContent = total + (total === 1 ? ' word' : ' words');
    clock.textContent = 'About ' + Math.ceil(total / Number(clock.dataset.rate)) + ' sec to read';
  };
  words.addEventListener('input', updateTiming);
  window.addEventListener('pageshow',updateTiming);
}

const client = document.querySelector('#draft-client');
if (client) {
  const brief = document.querySelector('#draft-brief');
  let previous = '';
  client.addEventListener('change', () => {
    const next = client.selectedOptions[0].dataset.brief || '';
    if (!brief.value.trim() || brief.value === previous) brief.value = next;
    previous = next;
  });
}

const copyLink = document.querySelector('#copy-link');
if (copyLink) copyLink.onclick = async () => {
  const link = document.querySelector('#review-link');
  const message = document.querySelector('#copy-status');
  const label = copyLink.dataset.label || 'Link';
  try {
    await navigator.clipboard.writeText(link.value);
    message.textContent = ' ' + label + ' copied.';
  } catch {
    link.focus();
    link.select();
    message.textContent = ' Select Copy to copy this ' + label.toLowerCase() + '.';
  }
};
