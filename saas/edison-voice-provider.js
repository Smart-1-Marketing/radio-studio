// Private voice creation is opt-in, independent of stock narration.
export function createEdisonVoice(env=process.env,request=fetch) {
  if (env.RADIO_SAAS_EDISON_VOICE!=='1' || !env.ELEVENLABS_API_KEY) return;
  const headers={'xi-api-key':env.ELEVENLABS_API_KEY};
  const call=(path,options)=>request('https://api.elevenlabs.io/v1/'+path,{
    redirect:'error',signal:AbortSignal.timeout(60_000),headers,...options
  });
  const checked=voice=>{
    if (typeof voice!=='string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(voice)) throw new Error('Invalid voice.');
    return voice;
  };
  return {
    scheduled:true,
    async clone(bytes,reference) {
      const data=new FormData();
      data.append('name','Edison '+reference);
      data.append('files',new Blob([bytes],{type:'audio/wav'}),'reading.wav');
      const response=await call('voices/add',{method:'POST',body:data});
      if (!response.ok) throw new Error('Voice creation failed.');
      const result=await response.json();
      return {id:checked(result.voice_id),needsVerification:result.requires_verification!==false || Boolean(result.library_voice_match)};
    },
    async speak(voice,text,speed=1) {
      const response=await call('text-to-speech/'+checked(voice)+'?output_format=mp3_44100_128',{
        method:'POST',headers:{...headers,'Content-Type':'application/json',Accept:'audio/mpeg'},
        body:JSON.stringify({text,model_id:'eleven_multilingual_v2',voice_settings:{speed,stability:0.5,similarity_boost:0.75}})
      });
      if (!response.ok || !response.headers.get('content-type')?.startsWith('audio/mpeg')) throw new Error('Render failed.');
      const parts=[];
      let length=0;
      for await (const part of response.body) {
        length+=part.length;
        if (length>12*1024*1024) throw new Error('Audio too large.');
        parts.push(part);
      }
      if (!length) throw new Error('Audio missing.');
      return Buffer.concat(parts);
    },
    async find(reference) {
      if (!/^[a-f0-9]{32}$/.test(reference)) throw new Error('Invalid reference.');
      const name='Edison '+reference;
      const params=new URLSearchParams({search:name,category:'cloned',page_size:100});
      const response=await request('https://api.elevenlabs.io/v2/voices?'+params,{
        headers,redirect:'error',signal:AbortSignal.timeout(15000)
      });
      if (!response.ok) throw new Error('Voice reconciliation pending.');
      const result=await response.json();
      const matches=result.voices.filter(v=>v.name===name && v.category==='cloned');
      if (result.has_more || matches.length>1) throw new Error('Check provider references.');
      return matches.length ? checked(matches[0].voice_id) : null;
    },
    async remove(voice) {
      const response=await call('voices/'+checked(voice),{method:'DELETE'});
      if (response.status===404) return;
      if (!response.ok || (await response.json()).status!=='ok') throw new Error('Deletion pending.');
    }
  };
}
