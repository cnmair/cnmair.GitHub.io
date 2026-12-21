/* The upstream LAME encoder stays in a separate, replaceable file. */
importScripts("./vendor/lame.all.js");

let encoder;
let parts;
function pcm16(floats) {
  const out = new Int16Array(floats.length);
  for (let i = 0; i < floats.length; i++) {
    const v = Math.max(-1, Math.min(1, floats[i]));
    out[i] = Math.round(v * (v < 0 ? 32768 : 32767));
  }
  return out;
}
self.onmessage = ({data}) => {
  try {
    switch (data.type) {
      case "start":
        encoder = new lamejs.Mp3Encoder(data.channels, data.sampleRate, 192);
        parts = [];
        self.postMessage({type:"next"});
        break;
      case "pcm": {
        const left = pcm16(data.left);
        const right = data.right ? pcm16(data.right) : undefined;
        const bytes = encoder.encodeBuffer(left, right);
        if (bytes.length) parts.push(bytes);
        self.postMessage({type:"next"});
        break;
      }
      case "end": {
        const last = encoder.flush();
        if (last.length) parts.push(last);
        self.postMessage({type:"done", blob:new Blob(parts, {type:"audio/mpeg"})});
        parts = [];
        break;
      }
    }
  } catch {
    self.postMessage({type:"error"});
  }
};
