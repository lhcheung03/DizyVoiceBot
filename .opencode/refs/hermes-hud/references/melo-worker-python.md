# MeloTTS Persistent Worker — Python Script

Written to `/tmp/melo_worker.py` by the Hermes HUD backend. Loaded via `exec(open("/tmp/melo_worker.py").read())` to avoid esbuild template literal parsing issues with complex Python code embedded in Node.js.

```python
from melo.api import TTS
import sys
import base64

tts = TTS(language='EN')
while True:
  line = sys.stdin.readline()
  if not line:
    break
  line = line.strip()
  if not line:
    continue
  if line == 'PING':
    print('PONG')
    sys.stdout.flush()
    continue
  if line.startswith('SPEAK|'):
    parts = line.split('|', 2)
    msg_id = parts[1]
    text = parts[2] if len(parts) > 2 else ''
    try:
      decoded = base64.b64decode(text.encode()).decode('utf-8')
    except:
      decoded = text
    out_path = '/tmp/melo_out_' + msg_id + '.wav'
    tts.tts_to_file(decoded, 0, output_path=out_path, speed=1.2)
    print('READY|' + msg_id)
    sys.stdout.flush()
    with open(out_path, 'rb') as f:
      data = f.read()
    print(base64.b64encode(data).decode())
    sys.stdout.flush()
    try: import os; os.unlink(out_path)
    except: pass
  elif line == 'QUIT':
    break
```

## Key Points

- Worker stays alive between requests — TTS model loaded once, reused
- Communication via stdin/stdout pipe — newline-delimited messages
- WAV file written to `/tmp/melo_out_<jobId>.wav`, then base64-encoded and streamed back
- Temp files cleaned up after base64 transmission
- Node.js must handle partial reads — `on('data')` may arrive in chunks; accumulate in buffer until newline found

## Protocol

| Direction | Format | Example |
|-----------|--------|---------|
| Node→Python | `SPEAK\|<id>\|<base64_text>` | `SPEAK\|1234567\|SGVsbG8=` |
| Python→Node | `READY\|<id>\n<base64_wav>` | `READY\|1234567\nUklGRi...` |
| Node→Python | `PING` | Ping to check if process alive |
| Python→Node | `PONG` | Alive response |
| Node→Python | `QUIT` | Shutdown the worker |

## CRITICAL BUG — Python stdout pipe buffering (TTS always timeouts)

**SYMPTOM**: All `/api/speak` and `/api/voice` TTS calls timeout after 30s. Python's `print()` output never arrives at Node.js `meloProcess.stdout.on('data')`. The `[MeloTTS]` log shows TTS completes successfully, but Node.js never receives the `READY|{jobId}` signal.

**ROOT CAUSE**: When Python is spawned via `spawn('python3', ['-c', ...])` with stdin/stdout pipes, Python's stdout is **fully buffered at the C library level** (`setvbuf`). `flush=True` on `print()` only flushes userland stdio — it does NOT force the kernel pipe buffer to drain. Node.js `on('data')` never fires. tqdm output goes to stderr (visible in logs as `[MeloTTS]`) not stdout, confirming stdout is pipe-buffered.

**WORKAROUND — File-based instead of stdout-based**:
Python worker writes WAV to `/tmp/melo_out_<jobId>.wav`, signals done on **stderr** (not stdout). Node.js watches `meloProcess.stderr.on('data')` for the READY line, then reads the file directly. This completely bypasses the stdout pipe buffering problem.

```python
# In melo_worker.py — stderr for signaling, file for data delivery
out_path = f'/tmp/melo_out_{msg_id}.wav'
tts.tts_to_file(decoded, 0, output_path=out_path, speed=1.2)
sys.stderr.write(f'READY|{msg_id}\n')
sys.stderr.flush()
# Node.js reads /tmp/melo_out_{msg_id}.wav directly — no stdout pipe needed
```

**ALTERNATIVE**: Set `PYTHONUNBUFFERED=1` env var in the spawn call — less reliable across Python versions.

## Corrected Node.js Handler Pattern (stderr-based, file delivery)

```javascript
let buf = '';
meloProcess.stderr.on('data', (d) => {
  // stderr IS line-buffered by default for child processes, unlike stdout
  buf += d.toString();
  const idx = buf.indexOf('\n');
  if (idx === -1) return;
  const line = buf.slice(0, idx).trim();
  buf = buf.slice(idx + 1);
  if (!line.startsWith('READY|')) return;
  const jobId = line.split('|')[1];
  const wavPath = `/tmp/melo_out_${jobId}.wav`;
  // Read the WAV file directly — no stdout pipe buffering
  if (fs.existsSync(wavPath)) {
    const audioBuffer = fs.readFileSync(wavPath);
    const base64Audio = audioBuffer.toString('base64');
    try { fs.unlinkSync(wavPath); } catch {}
    pendingJob.resolve(base64Audio);
    pendingJob = null;
  }
});
```

Note: This replaces the old stdout-based handler documented below. The stdin→Python protocol stays the same (`SPEAK|{id}|{text}`), but Python's data delivery moves to the filesystem + stderr signaling.

## Old (broken) Node.js Handler Pattern — DO NOT USE

```javascript
// THIS FAILS — stdout pipe buffering prevents data from arriving
let buf = '';
meloProcess.stdout.on('data', (d) => {
  buf += d.toString();
  const idx = buf.indexOf('\n');
  if (idx === -1) return;
  const line = buf.slice(0, idx);
  buf = buf.slice(idx + 1);
  if (line.startsWith('READY|') || line.trim() === 'PONG') {
    meloReady = true;
  }
  if (meloQueue.length > 0) {
    const job = meloQueue.shift();
    job.resolve(line + '\n' + buf);
    buf = '';
  }
});
```

## Speaker IDs for MeloTTS-English
- `0` = EN-US (default)
- `1` = EN-BR
- `2` = EN_INDIA
- `3` = EN-AU
- `4` = EN-Default

Current config uses `0` (EN-US) at `speed=1.2`.