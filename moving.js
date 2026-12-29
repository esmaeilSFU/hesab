// The website moved from GitHub Pages to its own address. Browsers keep each address's data apart, so a budget
// saved only on the device can't follow by itself. The old address keeps working and shows how to move.
// None of this appears at the new address or in the store apps.
import { icon } from './icons.js';
import { isOldSite, SITE } from './native.js';

const HOST = new URL(SITE).host;
const LATER = 'hesab.moveLater';
const waiting = () => Number(localStorage.getItem(LATER) || 0) > Date.now();
export const later = () => localStorage.setItem(LATER, String(Date.now() + 3 * 86400000));

/** What to do, in order, for where this budget is saved. */
export function moveSteps(mode, { phone = false } = {}) {
  const open = phone
    ? `Open <b>${HOST}</b> in your browser and add it to your Home Screen. Then open Hesab from the new icon`
    : `Open <b>${HOST}</b>`;
  const check = `Check that your budget is there${phone ? ', then remove the old icon' : ''}. From now on, use only the new Hesab`;
  if (mode === 'local') return ['Save a backup file with the button below', open, 'Tap <b>More options</b>, then <b>Restore from a backup</b>, and choose the file', check];
  if (mode === 'cloud') return [open, 'Tap <b>Sign in</b> and use the same account. Your budget comes with it', check];
  if (mode === 'google') return [open, 'Tap <b>More options</b>, then <b>Use a Google Sheet</b>, and choose the same sheet', check];
  if (mode === 'sheet') return [open, 'Tap <b>Start my budget</b>. In <b>Settings</b>, open <b>Data & sync</b>, then <b>Advanced</b>, and enter the same script URL and token', check];
  return [open];
}

export const bannerHTML = () => (!isOldSite() || waiting() ? '' : `<div class="install-banner" role="dialog" aria-label="Hesab has a new address">
    <div class="ib-head">
      <img class="ib-icon" src="icon.svg" alt="">
      <div class="ib-t"><b>Hesab has a new address</b><small>${HOST}</small></div>
      <button class="ib-x" data-act="moveLater" aria-label="Not now">${icon('close', 16, 2.4)}</button>
    </div>
    <button class="primary slim" data-act="moveGuide">Show me how to move</button>
  </div>`);

/** For someone who has no budget here yet: nothing to move, just start at the new address. */
export const welcomeHTML = () => (!isOldSite() ? '' : `<div class="card move-card"><b>Hesab has a new address</b>
    <small>Starting fresh? Start there, so you won’t have to move later.</small>
    <a class="primary slim" href="${SITE}">Open ${HOST}</a></div>`);

export function guideHTML(mode, { phone, pending = 0 } = {}) {
  return `
    <div class="sheet-h"><span style="width:56px"></span><b>Move to the new address</b><button type="button" class="txt-btn" data-close>Done</button></div>
    <div class="sheet-scroll">
      ${pending ? `<p class="hint"><b>${pending} change${pending === 1 ? ' hasn’t' : 's haven’t'} synced yet.</b> Sync before you move, or ${pending === 1 ? 'it' : 'they'} will stay behind.</p>` : ''}
      <ol class="steps">${moveSteps(mode, { phone }).map((s, i) => `<li><span class="step-n">${i + 1}</span><span>${s}</span></li>`).join('')}</ol>
      ${mode === 'local' ? `<button type="button" class="primary" id="moveBackup">Save backup file</button>` : ''}
      <a class="${mode === 'local' ? 'ghost' : 'primary'}" href="${SITE}" target="_blank" rel="noopener">Open ${HOST}</a>
      <p class="hint center">${mode === 'local' ? 'Your budget is saved only on this device, so it can’t move by itself. ' : ''}Nothing is deleted here.</p>
    </div>`;
}
