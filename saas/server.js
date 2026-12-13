import 'dotenv/config';
import { openDatabase, issueInvite } from './db.js';
import { createResetSender, initRecovery, ownerRescue } from './recovery.js';
import { initTeam } from './team.js';
import { initOperator, setOperator } from './operator.js';
import { createApp } from './app.js';

const db = openDatabase(process.env.RADIO_SAAS_DATA_DIR || './data/workspaces');
if (process.argv[2] === 'invite') {
  console.log(issueInvite(db));
  db.close();
} else if (process.argv[2] === 'recover-owner') {
  initTeam(db);
  initRecovery(db);
  console.log(ownerRescue(db,process.argv[3],process.argv[4]));
  db.close();
} else if (process.argv[2] === 'operator') {
  const [action,station,email] = process.argv.slice(3);
  if (!['grant','revoke'].includes(action) || !email) throw new Error('Use npm run saas:operator -- grant|revoke WORKSPACE_ID OWNER_EMAIL');
  initTeam(db);
  initOperator(db);
  setOperator(db,station,email,action==='grant');
  db.close();
  console.log(action==='grant'?'Operator enabled. Sign in again and open Usage.':'Operator access removed.');
} else {
  const port = Number(process.env.PORT || 3100);
  const url = new URL(process.env.RADIO_SAAS_URL || process.env.RENDER_EXTERNAL_URL || 'http://localhost:' + port);
  if (url.protocol !== 'https:' && !['localhost','127.0.0.1','[::1]'].includes(url.hostname))
    throw new Error('Set RADIO_SAAS_URL to the public HTTPS origin.');
  const writeScripts = process.env.OPENAI_API_KEY ? (await import('../src/services/openai.js')).writeScripts : null;
  let renderVoice;
  if (process.env.ELEVENLABS_API_KEY && process.env.RADIO_SAAS_VOICE_ID) {
    const { renderAudio } = await import('../src/services/elevenlabs.js');
    const { normalizeForSpeech } = await import('../src/services/speech.js');
    renderVoice = script => renderAudio({voiceId:process.env.RADIO_SAAS_VOICE_ID, script:normalizeForSpeech(script).spoken});
  }
  createApp({db,origin:url.origin,writeScripts,renderVoice,sendReset:createResetSender()}).listen(port, () => console.log('Radio Studio workspace at ' + url.origin));
}
