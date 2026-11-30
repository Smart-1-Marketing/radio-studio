// The worklet sends signed 16-bit mono PCM from the browser's audio thread.
class Microphone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.remaining = sampleRate * 90;
    this.port.onmessage = () => { this.remaining = 0; };
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (input && this.remaining>0) {
      const pcm = Int16Array.from(input.subarray(0,this.remaining), sample =>
        Math.round(Math.max(-1,Math.min(1,sample)) * (sample<0 ? 32768 : 32767)));
      this.remaining -= pcm.length;
      this.port.postMessage(pcm,[pcm.buffer]);
    }
    if (this.remaining>0) return true;
    this.port.postMessage('done');
    return false;
  }
}
registerProcessor('station-microphone', Microphone);
