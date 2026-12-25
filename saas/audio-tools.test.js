import test from 'node:test';
import assert from 'node:assert/strict';
import { readPCM, micPCM, analyze, selectionPeak, cutWav, gainToTarget, deliveryWav, timing, slotProgress } from './audio-tools.js';
import { validWav, recorder } from './delivery.js';
import { savedAudioTools } from './audio-view.js';

const sampleRate=48000;
test('live slot clock follows captured samples through the last five seconds and keeps counting after target',()=>{
  for (const rate of [44100,48000]) for (const target of [15,30,60]) {
    const at=frames=>slotProgress(frames,rate,target);
    const limit=target*rate;
    assert.deepEqual(at(0),{elapsed:'0:00.0',stage:'reading',value:0,label:target+' sec left'});
    assert.equal(at(limit-rate*5-1).stage,'reading');
    assert.equal(at(limit-rate*5).stage,'ending');
    assert.equal(at(limit-1).label,'1 sec left');
    assert.equal(at(limit).label,'Target reached');
    assert.equal(at(limit+rate/10).label,'0.1 sec over');
    assert.equal(at(limit+rate).stage,'over');
    assert.equal(at(limit+rate).value,target);
    assert.equal(at(rate*60-1).elapsed,'0:59.9');
    assert.equal(at(rate*90).elapsed,'1:30.0');
  }
});

test('count-in is opt-in for producers and kept off guest recording pages',()=>{
  const spot={id:1,target:15,script:'Local coffee'};
  const studio=recorder(spot,'/spots/1','',false,null);
  assert.match(studio,/<input type="checkbox" id="count-in">/);
  assert.match(studio,/<progress id="slot-progress" hidden value="0" max="15"/);
  assert.match(studio,/id="count-cue" aria-hidden="true" hidden/);
  const guest=recorder(spot,'/snap/example','',false,null,true,'<input id="snap-consent">');
  assert.doesNotMatch(guest,/count-in|count-cue|slot-progress/);
  assert.match(guest,/id="snap-consent"/);
});

function stereo() {
  const left=new Float32Array(sampleRate*2);
  left.fill(-.5,sampleRate/2,sampleRate);
  const right=Float32Array.from(left,n=>-n);
  right[0]=.001;
  return {sampleRate,numberOfChannels:2,length:left.length,getChannelData:c=>[left,right][c]};
}

test('48 kHz delivery preserves stereo, pads short files, and never cuts a longer take',async()=>{
  const source=stereo();
  const blob=deliveryWav(source,15);
  const bytes=await blob.arrayBuffer();
  assert.ok(validWav(Buffer.from(bytes)));
  const wav=readPCM(bytes);
  assert.deepEqual([wav.channels,wav.rate,wav.bits,wav.frames],[2,48000,16,720000]);
  const first=wav.offset+wav.stride*sampleRate/2;
  assert.equal(wav.data.getInt16(first,true),-16384);
  assert.equal(wav.data.getInt16(first+2,true),16384);
  assert.ok(new Uint8Array(bytes,wav.offset+wav.stride*source.length).every(n=>n===0));
  const longer={...source,length:sampleRate*16,getChannelData:()=>new Float32Array(sampleRate*16)};
  assert.equal(deliveryWav(longer,15).size,44+sampleRate*16*4);
  assert.throws(()=>deliveryWav({...source,sampleRate:44100}));
  assert.throws(()=>deliveryWav({...source,length:sampleRate*181}));
  assert.throws(()=>deliveryWav({...source,numberOfChannels:3}));
});

test('trim detects quiet edges even on opposite-phase stereo and leaves a natural margin',async()=>{
  const raw=await deliveryWav(stereo()).arrayBuffer();
  const original=raw.slice(0);
  const source=readPCM(raw);
  const info=analyze(source);
  assert.equal(info.start,Math.round(.42*sampleRate));
  assert.equal(info.end,Math.round(1.18*sampleRate));
  assert.equal(info.peak,.5);
  assert.equal(selectionPeak(source,info,300,800),0);
  assert.equal(selectionPeak(source,info,sampleRate/2,sampleRate/2+1),.5);
  assert.equal(selectionPeak(source,info,sampleRate+1,sampleRate+15),0);
  const cut=readPCM(await cutWav(source,info.start,info.end,gainToTarget(info.peak)).arrayBuffer());
  assert.equal(cut.frames,info.end-info.start);
  assert.ok(Math.abs(analyze(cut).peak-10**(-3/20))<.0001);
  assert.deepEqual(raw,original);
  assert.deepEqual(await cutWav(source,0,source.frames).arrayBuffer(),raw);
  for (const [a,b] of [[-5,12],[10,1],[1,1],[.5,4],[1,source.frames+1]])
    assert.throws(()=>cutWav(source,a,b));
});

test('microphone assembly preserves sample order and silence never returns an empty selection',async()=>{
  const chunks=[Int16Array.of(-32768,-1),Int16Array.of(1,32767)];
  const wav=micPCM(chunks,44100,4);
  const bytes=await cutWav(wav,0,4).arrayBuffer();
  assert.ok(validWav(Buffer.from(bytes)));
  assert.deepEqual([...new Int16Array(bytes,44)],[-32768,-1,1,32767]);
  assert.equal(analyze(wav).peak,1);
  const silence=analyze(micPCM([new Int16Array(44100)],44100,44100));
  assert.deepEqual([silence.start,silence.end,silence.peak],[0,44100,0]);
  assert.equal(gainToTarget(0),1);
  assert.equal(gainToTarget(.004),1);
  assert.ok(gainToTarget(.006)<4);
});

test('8, 24 and 32 bit cuts preserve sample format, align odd data and reject bad headers',async()=>{
  for (const bits of [8,24,32]) {
    const stride=bits/8;
    const raw=new Uint8Array(stride*5);
    raw[stride-1]=bits===8 ? 192 : 64;
    raw[2*stride-1]=bits===8 ? 64 : 192;
    const pcm={data:new DataView(raw.buffer),offset:0,rate:44100,frames:5,channels:1,bits,stride};
    const bytes=await cutWav(pcm,0,3,.5).arrayBuffer();
    assert.equal(bytes.byteLength%2,0);
    assert.ok(validWav(Buffer.from(bytes)));
    const info=readPCM(bytes);
    assert.equal(info.bits,bits);
    assert.equal(info.frames,3);
    assert.equal(info.data.getUint8(44+stride-1),bits===8?160:32);
    assert.equal(info.data.getUint8(44+2*stride-1),bits===8?96:224);
    const corrupt=bytes.slice(0);
    new DataView(corrupt).setUint32(40,0xffffffff,true);
    assert.throws(()=>readPCM(corrupt));
    new DataView(bytes).setUint16(20,3,true);
    assert.throws(()=>readPCM(bytes));
  }
  assert.throws(()=>readPCM(new ArrayBuffer(12)));
});

test('slot comparison distinguishes overrun, underrun and exact fit, and renders the right target',()=>{
  assert.match(timing(30,30),/On target/);
  assert.match(timing(30.0001,30),/over/);
  assert.match(timing(29.5,30),/under/);
  const markup=savedAudioTools({id:1,target:60},{id:'key'});
  assert.match(markup,/data-target="60"/);
  assert.match(markup,/data-take="key"/);
  assert.match(markup,/16-bit PCM/);
});
