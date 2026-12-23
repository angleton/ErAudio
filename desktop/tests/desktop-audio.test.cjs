const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'desktop-audio-worklet.js'), 'utf8');

function processor() {
  let Processor;
  class AudioWorkletProcessor {
    constructor() { this.port = {}; }
  }
  vm.runInNewContext(source, {
    ArrayBuffer, Float32Array, Number, Math, AudioWorkletProcessor,
    registerProcessor(name, value) {
      assert.equal(name, 'eraudio-desktop-audio');
      Processor = value;
    },
  });
  return new Processor();
}

test('desktop audio worklet plays captured stereo frames without echoing invalid samples', () => {
  const node = processor();
  node.port.onmessage({ data: new Float32Array([0.25, -0.5, NaN, 2]).buffer });
  const left = new Float32Array(3);
  const right = new Float32Array(3);
  assert.equal(node.process([], [[left, right]]), true);
  assert.deepEqual([...left], [0.25, 0, 0]);
  assert.deepEqual([...right], [-0.5, 1, 0]);
});

test('desktop audio worklet bounds queued frames and keeps the most recent audio', () => {
  const node = processor();
  const input = new Float32Array((48000 + 2) * 2);
  input[0] = 0.9;
  input[4] = 0.25;
  input[5] = -0.25;
  input[input.length - 2] = 0.5;
  input[input.length - 1] = -0.5;
  node.port.onmessage({ data: input.buffer });
  assert.equal(node.length, 48000);
  const left = new Float32Array(48000);
  const right = new Float32Array(48000);
  node.process([], [[left, right]]);
  assert.equal(left[0], 0.25);
  assert.equal(right[0], -0.25);
  assert.equal(left.at(-1), 0.5);
  assert.equal(right.at(-1), -0.5);
  assert.equal(node.length, 0);
});
