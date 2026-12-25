(() => {
  const chunkSize = 4 * 1024 * 1024;
  const encoder = new TextEncoder();

  async function identify(file) {
    if (!globalThis.crypto?.subtle) throw new Error('Secure file identification is unavailable in this browser.');
    const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const wav = header.length >= 12 && String.fromCharCode(...header.slice(0, 4)) === 'RIFF'
      && String.fromCharCode(...header.slice(8, 12)) === 'WAVE';
    const mp3 = header.length >= 3 && (String.fromCharCode(...header.slice(0, 3)) === 'ID3'
      || (header[0] === 0xff && (header[1] & 0xe0) === 0xe0));
    if (!wav && !mp3) throw new Error('This file is not a supported MP3 or WAV file.');
    const source = wav ? 'wav' : 'mp3';
    let digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode('ErAudio local audio v1')));
    for (let offset = 0; offset < file.size; offset += chunkSize) {
      const chunk = await file.slice(offset, offset + chunkSize).arrayBuffer();
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', chunk));
      const combined = new Uint8Array(digest.length + hash.length);
      combined.set(digest);
      combined.set(hash, digest.length);
      digest = new Uint8Array(await crypto.subtle.digest('SHA-256', combined));
    }
    const id = btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return { videoId: `file_${id}`, source };
  }

  globalThis.ErAudioLocalAudio = { identify };
})();
