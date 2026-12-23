class ErAudioDesktopAudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.capacity = 48000;
    this.left = new Float32Array(this.capacity);
    this.right = new Float32Array(this.capacity);
    this.read = 0;
    this.length = 0;
    this.port.onmessage = ({ data }) => {
      if (!(data instanceof ArrayBuffer) || data.byteLength % 8 !== 0) return;
      const samples = new Float32Array(data);
      const frames = samples.length / 2;
      const first = Math.max(0, frames - this.capacity);
      for (let frame = first; frame < frames; frame++) {
        if (this.length === this.capacity) {
          this.read = (this.read + 1) % this.capacity;
          this.length--;
        }
        const index = (this.read + this.length) % this.capacity;
        const left = samples[frame * 2];
        const right = samples[(frame * 2) + 1];
        this.left[index] = Number.isFinite(left) ? Math.max(-1, Math.min(1, left)) : 0;
        this.right[index] = Number.isFinite(right) ? Math.max(-1, Math.min(1, right)) : 0;
        this.length++;
      }
    };
  }

  process(_inputs, outputs) {
    const [left, right] = outputs[0];
    if (!left || !right) return true;
    for (let frame = 0; frame < left.length; frame++) {
      if (this.length) {
        left[frame] = this.left[this.read];
        right[frame] = this.right[this.read];
        this.read = (this.read + 1) % this.capacity;
        this.length--;
      } else {
        left[frame] = 0;
        right[frame] = 0;
      }
    }
    return true;
  }
}

registerProcessor('eraudio-desktop-audio', ErAudioDesktopAudioProcessor);
