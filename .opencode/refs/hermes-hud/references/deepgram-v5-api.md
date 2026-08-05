# Deepgram SDK v5 — Critical API Differences

## STT API — Correct (v5)
```javascript
const { DeepgramClient } = require('@deepgram/sdk');
const deepgram = new DeepgramClient(apiKey);

await deepgram.listen.v1.media.transcribeFile(
  fs.createReadStream(audioPath),
  { model: 'nova-2', smart_format: true }
);
```

Key differences from pre-v5:
- Named export is `DeepgramClient`, not `Deepgram`
- `transcription.syncPrerecorded()` → `listen.v1.media.transcribeFile()`
- Pass ReadStream, not raw buffer + mimetype

## TTS API — MUST USE REST FETCH, NOT SDK (v5.3.0)

**The SDK's `toBuffer()` method does NOT exist in v5.3.0.**

`speak.v1.audio.generate()` returns `HttpResponsePromise<BinaryResponse>` which has `arrayBuffer()` but NOT `toBuffer()`. Attempting to call `.toBuffer()` throws a TypeError.

**Correct approach — raw fetch:**
```javascript
const response = await fetch(
  'https://api.deepgram.com/v1/speak?model=aura-2-thalia-en',
  {
    method: 'POST',
    headers: {
      'Authorization': `Token ${dgKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ text })
  }
);
// response is raw WAV binary
const arrayBuffer = await response.arrayBuffer();
const buffer = Buffer.from(arrayBuffer); // Node.js Buffer
const base64Audio = buffer.toString('base64');
```

Authorization MUST be `Token <key>`, NOT `Bearer <key>`. `Bearer` returns 401.

## Models Available

- **STT**: `nova-2` (fastest/cheapest), `nova-3` (more accurate), `base` (multilingual)
- **TTS**: `aura-2-thalia-en` (Aura 2, female English), `aura-2-asteria-en`, `aura-2-luna-en`, `aura-2-hades-en`, `aura-2-orpheus-en`, `aura-2-astra-en`
- Full list: https://console.deepgram.com/docs/models/tts

## Free Tier

- 300 minutes/month at console.deepgram.com
- No credit card required
- First key tried (`6634d7...`) returned 401 — replaced with working key in `server/.env`
- Current working key: `26493597f58cba662bb49d48248a8a54edbc3f28`