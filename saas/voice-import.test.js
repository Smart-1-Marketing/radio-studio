import test from 'node:test';
import assert from 'node:assert/strict';
import { importVoice, micPCM, cutWav, readPCM } from './audio-tools.js';
import { validWav, recorder } from './delivery.js';

// Synthetic headers and decoded samples isolate browser codec support from
// the length, channel, metadata and transport rules applied to every import.
const mp3 = new Blob([Uint8Array.from([73,68,51,4,0,0,0,0,0,2,0,0,255,251,84,0])]);
const m4a = new Blob([Uint8Array.from([0,0,0,28]),'ftypM4A ',new Uint8Array(16)]);
function audio(rate,seconds=1) {
  const channels=[new Float32Array(rate*seconds).fill(.5),new Float32Array(rate*seconds).fill(-.25)];
  return {sampleRate:rate,numberOfChannels:2,length:rate*seconds,getChannelData:i=>channels[i]};
}
const duration=async()=>1;
const decode=async(_,rate)=>audio(rate);

test('MP3 and M4A voice imports preserve stereo, convert locally and use the studio WAV pipeline',async()=>{
  for (const [file,type] of [[mp3,'audio/mpeg'],[m4a,'audio/mp4']]) {
    const probe=async(_,mime)=>{assert.equal(mime,type);return 1;};
    const {wav,source}=await importVoice(file,false,{duration:probe,decode});
    assert.equal(wav.type,'audio/wav');
    assert.ok(validWav(Buffer.from(await wav.arrayBuffer())));
    assert.deepEqual([source.rate,source.frames,source.bits,source.channels],[48000,48000,16,2]);
    assert.equal(source.data.getInt16(source.offset,true),16384);
    assert.equal(source.data.getInt16(source.offset+2,true),-8192);
  }
});

test('Snap uses the consented one-shot format even for an imported stereo voice memo',async()=>{
  const {source,wav}=await importVoice(m4a,true,{duration,decode});
  const bytes=Buffer.from(await wav.arrayBuffer());
  assert.ok(validWav(bytes));
  assert.equal(bytes.length,44+44100*2);
  assert.deepEqual([source.rate,source.frames,source.bits,source.channels,source.offset],[44100,44100,16,1,44]);
  assert.equal(source.data.getInt16(44,true),4096);
  const edit=readPCM(await cutWav(source,4410,22050).arrayBuffer());
  assert.deepEqual([edit.frames,edit.rate,edit.channels,edit.offset],[17640,44100,1,44]);
  const html=recorder({id:1,target:15,script:'Hello'},'/snap','',true,null,true,'<input id="snap-consent" required>');
  assert.match(html,/id="audio-edit"[\s\S]*id="snap-consent"[\s\S]*Send recording/);
  assert.match(html,/Import my recording[\s\S]*\.mp3[\s\S]*\.m4a/);
  assert.doesNotMatch(html,/\/render|id="load-audio"/);
});

test('untouched studio WAV keeps original bytes while Snap drops extra chunks',async()=>{
  const source=micPCM([new Int16Array(30).fill(1000)],44100,30);
  const bytes=Buffer.from(await cutWav(source,0,30).arrayBuffer());
  const tagged=Buffer.concat([bytes.subarray(0,36),Buffer.from('LIST\x04\x00\x00\x00info'),bytes.subarray(36)]);
  tagged.writeUInt32LE(tagged.length-8,4);
  const file=new Blob([tagged]);
  const studio=await importVoice(file,false);
  const guest=await importVoice(file,true);
  assert.deepEqual(Buffer.from(await studio.wav.arrayBuffer()),tagged);
  assert.deepEqual(Buffer.from(await guest.wav.arrayBuffer()),bytes);
  const long=micPCM([],8000,8000*91);
  const recording=cutWav(long,0,long.frames);
  assert.equal((await importVoice(recording,false)).source.frames,long.frames);
  await assert.rejects(importVoice(recording,true),/90 seconds/);
});

test('compressed imports bound expansion both before and after decode and reject unsupported data',async()=>{
  let decodes=0;
  const blocked={duration:async()=>120,decode:()=>{decodes++;}};
  await assert.rejects(importVoice({size:12*1024*1024+1},false,blocked),/12 MiB/);
  await assert.rejects(importVoice(new File(['bad audio sample'],'x.mp3'),true,blocked),/PCM WAV/);
  await assert.rejects(importVoice(mp3,true,blocked),/90 seconds/);
  assert.equal(decodes,0);
  await assert.rejects(importVoice(m4a,true,{duration,decode:()=>{throw new Error('Unknown codec');}}),/M4A/);
  await assert.rejects(importVoice(mp3,true,{duration,decode:()=>({...audio(44100),length:44100*90+1})}),/90 seconds/);
  await assert.rejects(importVoice(mp3,false,{duration,decode:()=>({...audio(48000),numberOfChannels:3})}),/mono or stereo/);
  const canceled=audio(44100);
  canceled.getChannelData(1).fill(-.5);
  await assert.rejects(importVoice(mp3,true,{duration,decode:()=>canceled}),/mono/);
});

test('a long stereo memo folds to mono without truncating the read',async()=>{
  const {source,wav}=await importVoice(mp3,false,{duration:async()=>90,decode:()=>audio(48000,90)});
  assert.ok(wav.size<=12*1024*1024);
  assert.deepEqual([source.frames,source.rate,source.channels],[90*48000,48000,1]);
});
