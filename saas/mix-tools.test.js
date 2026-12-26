import test from 'node:test';
import assert from 'node:assert/strict';
import { autoMix } from './mix-tools.js';
import { deliveryWav, readPCM } from './audio-tools.js';
import { mixPanel } from './mix.js';

const rate=48000;
function samples(seconds,...values) {
  const data=values.map(value=>new Float32Array(seconds*rate).fill(value));
  return {
    numberOfChannels:data.length,sampleRate:rate,length:data[0].length,
    getChannelData:i=>data[i]
  };
}
const close=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-5,actual+' and '+expected);

test('mixing is opt-in and keeps local audio controls independent of forms',()=>{
  const spot={id:7,version:4,target:60};
  assert.equal(mixPanel(spot,null),'');
  const html=mixPanel(spot,{id:'a'.repeat(64)});
  assert.match(html,/data-version="4"/);
  assert.match(html,/data-target="60"/);
  assert.match(html,/Save mix as new version/);
  assert.doesNotMatch(html,/<form|autoplay|https?:/i);
});

test('automatic mix keeps both inputs unchanged, loops, fades music only and fills the requested slot',async()=>{
  const voice=samples(2,.2);
  const music=samples(1,.1,-.1);
  const mix=autoMix(voice,music,{target:15});
  assert.equal(mix.loop,true);
  assert.equal(mix.numberOfChannels,2);
  const left=mix.getChannelData(0);
  const right=mix.getChannelData(1);
  close(left[0],.2);
  assert.ok(left[rate]>.2 && right[rate]<.2);
  assert.ok(left[3*rate]>.04 && right[3*rate]<-.04);
  close(left[3*rate],-right[3*rate]);
  assert.ok(left[14*rate]>left[14.9*rate]);
  close(left.at(-1),0);
  assert.equal(mix.lanes[0].at(-1),0);
  assert.ok(mix.lanes[1].at(-1)>0);
  const file=readPCM(await deliveryWav(mix).arrayBuffer());
  assert.deepEqual([file.rate,file.frames,file.channels,file.bits],[48000,15*48000,2,16]);
  assert.deepEqual(voice.getChannelData(0),samples(2,.2).getChannelData(0));
  assert.deepEqual(music.getChannelData(1),samples(1,-.1).getChannelData(0));
});

test('music dips before speech, holds through short pauses, then recovers',()=>{
  const voice=samples(3,0);
  voice.getChannelData(0).fill(.3,rate,1.5*rate);
  const music=samples(3,.25);
  const mix=autoMix(voice,music,{target:15,fill:false,dip:12,fade:.1});
  const data=mix.getChannelData(0);
  const quiet=data[.5*rate];
  assert.ok(data[.99*rate]<quiet*.35);
  assert.ok(data[1.2*rate]>.3 && data[1.2*rate]<.3+quiet*.3);
  assert.ok(data[1.6*rate]<quiet*.3);
  assert.ok(data[2.8*rate]>quiet*.97);
  const flat=autoMix(voice,music,{target:15,fill:false,dip:0,fade:.1});
  close(flat.getChannelData(0)[1.2*rate],.3+quiet);
  assert.equal(flat.loop,false);
  assert.equal(flat.length,voice.length);
});

test('a chosen music offset is used on every loop, crossfades smooth the seam',()=>{
  const voice=samples(3,.25);
  const music=samples(2,.2);
  const bed=music.getChannelData(0);
  bed.fill(-.2,0,rate);
  bed.fill(-.2,1.8*rate);
  const data=autoMix(voice,music,{target:15,fill:false,offset:1,dip:0}).getChannelData(0);
  assert.ok(data[.5*rate]>.25 && data[.9*rate]<.25);
  assert.ok(data[rate]>.25 && data[1.5*rate]>.25);
  for (let i=.94*rate;i<rate;i++) assert.ok(Math.abs(data[i+1]-data[i])<.0002);
});

test('oversized stereo folds to mono within storage limits and never cuts an overrun',async()=>{
  const voice=samples(90,.9);
  const mix=autoMix(voice,samples(1,.7,.3),{target:60,dip:0,level:-2});
  assert.equal(mix.mono,true);
  assert.equal(mix.length,voice.length);
  const wav=deliveryWav(mix);
  assert.ok(wav.size<=12*1024*1024);
  assert.equal(readPCM(await wav.arrayBuffer()).channels,1);
  let peak=0;
  for (const sample of mix.getChannelData(0)) peak=Math.max(peak,Math.abs(sample));
  close(peak,10**(-1/20));
  assert.throws(()=>autoMix(voice,samples(1,.7,-.7),{target:60}),/cancel/);
});

test('rejects silent, corrupt, excessively long or unsupported audio and invalid settings',()=>{
  const voice=samples(3,.2);
  const music=samples(2,.1);
  const defaults={target:15};
  for (const bad of [samples(.5,.2),samples(1,0),samples(1,NaN),samples(1,1,1,1),{...music,length:181*rate}])
    assert.throws(()=>autoMix(voice,bad,defaults),/audible/);
  for (const bad of [samples(1,0),{...voice,length:90*rate+1},{...voice,sampleRate:44100}])
    assert.throws(()=>autoMix(bad,music,defaults),/voice/);
  for (const settings of [{target:25},{dip:-1},{level:22},{fade:0},{offset:2},{offset:Infinity}])
    assert.throws(()=>autoMix(voice,music,{...defaults,...settings}),/settings/);
});
