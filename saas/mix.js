import { beds } from './direction.js';
import { icon } from './icons.js';

export function mixPanel(spot,take) {
  if (!take) return '';
  return `<details id="mix" hidden data-spot="${spot.id}" data-version="${spot.version}"
      data-target="${spot.target}" data-take="${encodeURIComponent(take.id)}">
    <summary>${icon('sound',18)} Add background music</summary>
    <p>Choose music you have permission to use in this commercial. We’ll loop it, fade the edges and lower it under your voice.</p>
    <fieldset>
      <div class="mix-beds" role="group" aria-label="Studio music">${Object.entries(beds).map(([key,title])=>
        `<button type="button" data-bed="${key}" aria-pressed="false"${spot.direction?.bed===key?' data-best':''}>${icon('sound',16)} ${title}${spot.direction?.bed===key?' · Pick':''}</button>`).join('')}</div>
      <label class="mix-source">Or upload your music
        <input id="mix-file" type="file" accept=".wav,.mp3,audio/wav,audio/mpeg" aria-describedby="mix-limits"></label>
      <small id="mix-limits">PCM WAV or MP3 · Up to 32 MiB and 3 minutes. Only the finished mix is sent when you save.</small>
      <div id="mix-work" hidden>
        <div class="mix-console">
          <div class="mix-top">
            <div class="mix-switch" role="group" aria-label="Compare recordings">
              <button type="button" aria-pressed="true" id="mix-wet">With music</button>
              <button type="button" aria-pressed="false" id="mix-dry">Voice only</button>
            </div>
            <output id="mix-length"></output>
          </div>
          <div class="mix-lanes" aria-hidden="true">
            <div><span>Voice</span><span>Music</span></div>
            <canvas height="128" width="1000"></canvas>
          </div>
          <audio id="mix-preview" controls preload="metadata" aria-label="Preview with music"></audio>
        </div>
        <small id="mix-format"></small>
        <details id="mix-settings">
          <summary>Advanced options</summary>
          <div class="mix-grid">
            <label>Music level <output id="mix-level-value"></output>
              <input id="mix-level" type="range" min="-26" max="-2" step="1" value="-8"></label>
            <label>Extra dip during speech <output id="mix-dip-value"></output>
              <input id="mix-dip" type="range" min="0" max="18" step="1" value="8"></label>
            <label>Start in track <output id="mix-offset-value"></output>
              <input id="mix-offset" type="range" min="0" max="0" step="0.1" value="0"></label>
            <label>Fade out <output id="mix-fade-value"></output>
              <input id="mix-fade" type="range" min="0.1" max="3" step="0.1" value="0.8"></label>
          </div>
          <label class="mix-fill"><input type="checkbox" id="mix-fill"> Keep music playing to the ${spot.target}-second mark</label>
          <button type="button" class="quiet" id="mix-reset">Reset mix</button>
        </details>
        <div class="mix-bottom">
          <button type="button" id="mix-save" class="button light">${icon('plus',17)} Save mix as new version</button>
          <a id="mix-download" download>${icon('download',17)} Download mixed WAV</a>
        </div>
        <small>Your original voice and review stay intact. The new version needs its own approval.</small>
      </div>
    </fieldset>
    <p role="status" id="mix-status"></p>
    <small hidden id="mix-locked">Save or discard your other edits before saving this mix.</small>
  </details><script type="module" src="/mix-tools.js"></script>`;
}
