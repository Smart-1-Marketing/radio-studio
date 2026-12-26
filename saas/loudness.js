import { icon } from './icons.js';

// This control only appears in the signed-in editor for a saved take.
export function loudnessPanel(spot,take) {
  return `<div id="loudness" hidden data-spot="${Number(spot.id)}" data-target="${Number(spot.target)}"
      data-source="/spots/${Number(spot.id)}/audio?take=${encodeURIComponent(take.id)}">
    <div class="level-head">
      <button class="quiet" type="button" id="check-loudness">${icon('levels',17)} Check loudness</button>
      <strong id="level-heading" hidden>Saved take levels</strong>
      <small id="level-target">−24 LUFS · −2 dBTP ceiling</small>
    </div>
    <p role="status" id="level-status" tabindex="-1"></p>
    <div id="level-results" hidden>
      <div class="level-measures">
        <div>Integrated loudness<strong id="level-integrated"></strong></div>
        <div>True peak estimate<strong id="level-peak"></strong></div>
      </div>
      <p id="level-note"></p>
      <button type="button" id="level-prepare">Prepare adjusted WAV</button>
      <div id="level-copy" hidden>
        <audio aria-label="Adjusted WAV preview" controls preload="metadata"></audio>
        <small id="level-verified" role="status"></small>
        <a class="button" download>${icon('download',16)} Download adjusted WAV</a>
      </div>
      <small id="level-description">Local copy only. The saved recording and client approval stay unchanged.</small>
      <details>
        <summary>Advanced options</summary>
        <label>Loudness target
          <select id="level-preset">
            <option value="broadcast">Broadcast · −24 LUFS</option>
            <option value="ebu">EBU · −23 LUFS</option>
            <option value="digital">Digital · −16 LUFS</option>
            <option value="custom">Custom target</option>
          </select>
        </label>
        <div class="level-custom" hidden>
          <label>Target (LUFS)<input id="level-goal" type="number" required value="-24" min="-36" max="-10" step=".5"></label>
          <label>Ceiling (dBTP)<input id="level-limit" type="number" required value="-2" min="-9" max="-1" step=".5"></label>
        </div>
        <small id="level-format"></small>
        <p>Use your station’s delivery spec. This checks integrated loudness within 1 LU of the target and estimates peaks at 4× oversampling. It does not certify compliance.</p>
        <p>Adjusted copies use constant gain with at most 12 dB of boost. No compression, timing edits or changes to the original.</p>
      </details>
    </div>
  </div><script type="module" src="/loudness-tools.js"></script>`;
}
