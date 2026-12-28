import 'dotenv/config';
import { rehearsal } from './rehearsal.js';
import { createSuiteApprovalSender } from './suite-approval.js';
import { checkAccess, checkProduction } from './production-check.js';
import { createApprovalSender, startApprovalWorker } from './approval-mail.js';
import { createDirector, createCampaignWriter, stockVoices } from './director.js';
import { createEdisonVoice } from './edison-voice.js';
import { openDatabase, issueInvite } from './db.js';
import { createResetSender, initRecovery, ownerRescue } from './recovery.js';
import { initTeam } from './team.js';
import { initOperator, setOperator } from './operator.js';
import { createBilling, startBilling } from './stripe-config.js';
import { createResearchProvider } from './research.js';
import { createApp } from './app.js';

const db = openDatabase(process.env.RADIO_SAAS_DATA_DIR || './data/workspaces');
if (process.argv[2] === 'check-billing') {
  const billing = await createBilling();
  if (!billing) console.log('Stripe is off. Unlinked workspaces use manual approvals.');
  else {
    console.log(billing.live ? 'Live Stripe prices' : 'Test Stripe prices');
    for (const [kind,price] of Object.entries(billing.prices))
      console.log(kind, (price.amount/100).toFixed(2), 'USD');
  }
  db.close();
} else if (process.argv[2] === 'invite') {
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
  const researchBusiness = createResearchProvider({key:process.env.OPENAI_API_KEY,model:process.env.RADIO_SAAS_RESEARCH_MODEL});
  const writeScripts = process.env.OPENAI_API_KEY ? (await import('../src/services/openai.js')).writeScripts : null;
  const writerOptions={key:process.env.OPENAI_API_KEY,model:process.env.RADIO_SAAS_DIRECTOR_MODEL};
  const director=createDirector(writerOptions);
  const campaignWriter=createCampaignWriter(writerOptions);
  const voices=stockVoices(process.env);
  let renderVoice;
  if (process.env.ELEVENLABS_API_KEY && process.env.RADIO_SAAS_VOICE_ID) {
    const { renderAudio } = await import('../src/services/elevenlabs.js');
    const { normalizeForSpeech } = await import('../src/services/speech.js');
    renderVoice = (script,read='natural') => renderAudio({voiceId:voices[read],
      energy:read==='upbeat'?'energetic':read==='warm'?'laid_back':'conversational',
      script:normalizeForSpeech(script).spoken});
  }
  const billing = startBilling();
  if (billing?.live && url.protocol!=='https:') throw new Error('Live billing requires an HTTPS origin.');
  const sendApprovalMail=createSuiteApprovalSender(url.origin) || createApprovalSender();
  const proof=await rehearsal({origin:url.origin,root:process.env.RADIO_SAAS_DATA_DIR,
    config:process.env.RADIO_SAAS_REHEARSAL}).catch(()=>console.error('Radio rehearsal unavailable.'));
  if (proof) console.log('Radio rehearsal ready.');
  createApp({db,rehearsal:proof,billing,director,campaignWriter,sendApprovalMail,stockReads:Object.keys(voices),edisonVoice:createEdisonVoice(),origin:url.origin,researchBusiness,writeScripts,renderVoice,sendReset:createResetSender()}).listen(port, () => {
    console.log('Radio Studio workspace at ' + url.origin);
    if (proof && process.env.RADIO_SAAS_REHEARSAL) void proof.verify(port).then(bytes=>{
      if (bytes) console.log('Radio rehearsal PASS review locked approval download bytes='+bytes);
    }).catch(()=>console.error('Radio rehearsal verification failed.'));
  });
  startApprovalWorker({db,origin:url.origin,sendApprovalMail});
  if (sendApprovalMail?.ready) void sendApprovalMail.ready().then(ready=>
    console.log('Radio Studio Suite approvals '+(ready?'available':'waiting for EDISON')));
  void checkAccess({db,origin:url.origin}).catch(()=>console.error('Radio Studio access check unavailable.'));
  void checkProduction({db,origin:url.origin,director,renderVoice})
    .catch(()=>console.error('Radio Studio production check unavailable.'));
}
