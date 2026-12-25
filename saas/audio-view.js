// A local conversion never changes the studio take or the client's approved file.
export function savedAudioTools(spot,take) {
  const target = [15,30,60].includes(spot.target) ? spot.target : 30;
  return `<div id="audio-export" hidden data-take="${encodeURIComponent(take.id)}" data-target="${target}"
      data-spot="${spot.id}">
    <div class="audio-summary">
      <strong>Delivery check</strong>
      <span class="audio-duration">Reading duration…</span>
    </div>
    <details>
      <summary>Export a 48 kHz WAV</summary>
      <p>Create a 16-bit PCM copy on this device. Keeps the original channel count and leaves your saved recording unchanged.</p>
      <button id="prepare-export" type="button">Prepare WAV</button>
      <div class="export-ready" hidden>
        <label hidden><input type="checkbox" id="pad-export"> Add silence at the end to reach exactly ${target} sec</label>
        <a class="button" download>Download WAV</a>
      </div>
      <small role="status"></small>
    </details>
  </div><script type="module" src="/audio-tools.js"></script>`;
}
