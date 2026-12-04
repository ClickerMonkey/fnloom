/**
 * The composer's dictation microphone as PCM (`MicrophonePcm` in src/chat/state/voice.ts): an AudioWorklet that turns
 * the microphone's float samples, at the audio context's rate, into 16-bit mono PCM at the rate the hub hears
 * (`processorOptions.rate`, 24 kHz), resampled by linear interpolation, and posts it about every 100 ms. A `flush`
 * message posts what is left, then `flushed`. Plain JS in `public/`: a worklet loads from its own same-origin URL
 * (the hub's CSP allows no blob: scripts).
 */
class PcmCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.rate = options.processorOptions.rate;
    // input samples per output sample
    this.step = sampleRate / this.rate;
    // where the next output sample falls, in input samples; -1 is the previous block's last sample
    this.position = -1;
    this.last = 0;
    this.out = [];
    this.size = Math.round(this.rate / 10);
    this.port.onmessage = (event) => {
      if (event.data === 'flush') {
        this.post();
        this.port.postMessage('flushed');
      }
    };
  }

  post() {
    if (this.out.length === 0) return;
    const pcm = Int16Array.from(this.out);
    this.out = [];
    this.port.postMessage(pcm.buffer, [pcm.buffer]);
  }

  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (input !== undefined && input.length > 0) {
      const at = (i) => (i < 0 ? this.last : input[i]);
      while (this.position < input.length - 1) {
        const index = Math.floor(this.position);
        const fraction = this.position - index;
        const value = at(index) * (1 - fraction) + at(index + 1) * fraction;
        const clamped = Math.max(-1, Math.min(1, value));
        this.out.push(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff);
        this.position += this.step;
      }
      this.position -= input.length;
      this.last = input[input.length - 1];
      if (this.out.length >= this.size) this.post();
    }
    return true;
  }
}

registerProcessor('pcm-capture', PcmCapture);
