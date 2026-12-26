import test from 'node:test';
import assert from 'node:assert/strict';
import { gainPlan, measureLoudness, adjustedWav, readCopy } from './loudness-tools.js';
import { deliveryWav } from './audio-tools.js';
import { loudnessPanel } from './loudness.js';

const sampleRate=48000;
function signal(seconds,value,numberOfChannels=1) {
  const length=seconds*sampleRate;
  const channels=Array.from({length:numberOfChannels},(_,c)=>Float32Array.from(
    {length},(_,i)=>value(i/sampleRate,c)));
  return {sampleRate,numberOfChannels,length,getChannelData:c=>channels[c]};
}
const sine=(hz,amplitude=.1)=>t=>Math.sin(2*Math.PI*hz*t)*amplitude;
const close=(actual,want,tolerance=.06)=>assert.ok(Math.abs(actual-want)<tolerance,
  'measured '+actual+' vs '+want);

// Independent reference: quantized 16-bit fixtures fed through FFmpeg's
// ebur128=peak=true filter. Keep CI independent of external executables.
test('K-weighting, overlapping gates and stereo energy agree with ebur128',async()=>{
  const cases=[
    [signal(1,sine(1000)),-23],
    [signal(4,(t,c)=>sine(1000)(t)*(c?-1:1),2),-20],
    [signal(2,sine(25)),-34.1],
    [signal(5,t=>sine(400,t<3?.01:.1)(t)),-24.1],
    [signal(3.25,t=>sine(1000)(t)*Math.abs(Math.sin(t*5))),-25.9]
  ];
  for(const [audio,want] of cases) {
    const reading=measureLoudness(readCopy(await deliveryWav(audio).arrayBuffer()));
    close(reading.integrated,want);
    close(reading.truePeakDb,-20);
    assert.equal(reading.clipped,false);
  }
});

test('interpolation exposes peaks between samples and flags full-scale plateaus',()=>{
  const high=measureLoudness(signal(.5,t=>Math.sin(Math.PI/4+2*Math.PI*12000*t)*.1));
  close(high.peakDb,-23.01);
  assert.ok(high.truePeakDb>high.peakDb+2.9);
  assert.ok(high.truePeakDb< -19);
  assert.equal(high.clipped,false);
  assert.equal(measureLoudness(signal(.5,t=>Math.min(1,sine(440,1.25)(t)))).clipped,true);
  assert.equal(measureLoudness(signal(.5,t=>t===0 ? 1 : 0)).clipped,false);
});

test('silence, sub-gate material and sub-block clips have no gain recommendation',()=>{
  for(const audio of [signal(.5,()=>0),signal(.5,sine(1000,.00001)),signal(.39,sine(440))]) {
    const reading=measureLoudness(audio);
    assert.equal(reading.integrated,-Infinity);
    assert.equal(gainPlan(reading,-24,-2),null);
  }
  const valid=signal(.4,sine(1000));
  close(measureLoudness(valid).integrated,-23);
  assert.throws(()=>measureLoudness({...valid,sampleRate:44100}));
  assert.throws(()=>measureLoudness({...valid,numberOfChannels:6}));
  assert.throws(()=>measureLoudness({...valid,length:sampleRate*181}));
  assert.throws(()=>measureLoudness(signal(.4,()=>NaN)));
});

test('adjusted copies preserve channels, duration and source while respecting boost and peak limits',async()=>{
  const audio=signal(1,(t,c)=>sine(1000)(t)*(c?-1:1),2);
  const before=audio.getChannelData(0).slice();
  const reading=measureLoudness(audio);
  for (const [target,ceiling] of [[-24,-2],[-23,-1],[-16,-1]]) {
    const plan=gainPlan(reading,target,ceiling);
    const copy=readCopy(await adjustedWav(audio,plan).arrayBuffer());
    assert.equal(copy.sampleRate,48000);
    assert.equal(copy.numberOfChannels,2);
    assert.equal(copy.length,audio.length);
    const result=measureLoudness(copy);
    close(result.integrated,target);
    assert.ok(result.truePeakDb<=ceiling);
    assert.deepEqual(audio.getChannelData(0),before);
  }
  const quiet=measureLoudness(signal(1,sine(1000,.001)));
  assert.equal(gainPlan(quiet,-24,-2).gain,12);
  assert.equal(gainPlan(quiet,-24,-2).limited,true);
  const hot=signal(1,t=>t===.5 ? 1 : sine(1000,.025)(t));
  const reduced=gainPlan(measureLoudness(hot),-24,-2);
  assert.ok(reduced.limited && reduced.gain<0);
  const cooled=measureLoudness(readCopy(await adjustedWav(hot,reduced).arrayBuffer()));
  assert.ok(cooled.truePeakDb<=-2 && cooled.integrated< -25);
  assert.throws(()=>gainPlan(quiet,-55,-2));
  assert.throws(()=>gainPlan(quiet,-24,0));
  assert.throws(()=>adjustedWav(audio,{gain:13}));
});

test('loudness controls use only a take-pinned saved recording and local exports',()=>{
  const panel=loudnessPanel({id:7,target:30,script:'Private script'},{id:'x?&"',review:'private'});
  assert.match(panel,/Check loudness/);
  assert.match(panel,/Advanced options/);
  assert.match(panel,/\/spots\/7\/audio\?take=x%3F%26%22/);
  assert.match(panel,/download/);
  assert.doesNotMatch(panel,/private|<form|action=|https?:/i);
});
