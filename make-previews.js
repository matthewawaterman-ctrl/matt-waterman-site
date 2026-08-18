#!/usr/bin/env node
/* ============================================================
   make-previews.js — cut 30-second previews using only tools
   that already exist on your Mac (afconvert + Node).
   No Homebrew, no ffmpeg, nothing to install.

   RUN:   node make-previews.js
   ============================================================ */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const DUR      = 30;                 // preview length, seconds
const FADE_IN  = 0.4;
const FADE_OUT = 2.0;
const SRC_DIR  = 'source';
const OUT_DIR  = path.join('public', 'audio');
const TMP_DIR  = path.join(require('os').tmpdir(), 'mw-previews');

/* slug | source file | start time (M:SS or seconds) */
const TRACKS = [
  ['annalies-tang',       'farewell-words.wav',        '1:58'],
  ['nunya',               'better-year.wav',           '0:42'],
  ['wrong-idea',          'the-original.wav',          '2:51'],
  ['dont-worry',          'dont-worry.wav',            '2:32'],
  ['who-loves-you',       'sun-will-always-shine.wav', '3:54'],
  ['pill-head',           'pill-head.wav',             '2:14'],
  ['treats',              'body-like-that.m4a',        '0:00'],
  ['vol-1',               'diamonds-in-the-sky.m4a',   '2:26'],
  ['preach-goddamn-it',   'we-are-legend.m4a',         '1:52'],
  ['people-let-you-down', 'old-ghosts.wav',            '2:40'],
  ['piling-it-on',        'piling-it-on.wav',          '0:57'],
];

/* ---------- helpers ---------- */

function secs(t) {
  const p = String(t).split(':').map(Number);
  return p.length === 2 ? p[0] * 60 + p[1] : p[0];
}

function human(bytes) {
  return bytes > 1048576 ? (bytes / 1048576).toFixed(1) + ' MB'
                         : Math.round(bytes / 1024) + ' KB';
}

/* Read a PCM WAV into { fmt, data, sampleRate, channels, bits } */
function readWav(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a WAV: ' + file);
  }
  let pos = 12, fmt = null, data = null;
  while (pos + 8 <= buf.length) {
    const id   = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === 'fmt ') {
      fmt = {
        channels:   buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bits:       buf.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      data = buf.subarray(body, body + size);
      break;
    }
    pos = body + size + (size % 2);
  }
  if (!fmt || !data) throw new Error('malformed WAV: ' + file);
  return { ...fmt, data };
}

function writeWav(file, { channels, sampleRate, bits, data }) {
  const blockAlign = channels * (bits / 8);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVE', 8);
  head.write('fmt ', 12);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);                      // PCM
  head.writeUInt16LE(channels, 22);
  head.writeUInt32LE(sampleRate, 24);
  head.writeUInt32LE(sampleRate * blockAlign, 28);
  head.writeUInt16LE(blockAlign, 32);
  head.writeUInt16LE(bits, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([head, data]));
}

/* Slice DUR seconds starting at `start`, with fades at both ends. 16-bit only. */
let lastClipSeconds = 0;

function trim(wav, start) {
  const frameBytes = wav.channels * 2;
  const total      = Math.floor(wav.data.length / frameBytes);
  const from       = Math.min(Math.floor(start * wav.sampleRate), total);
  const want       = Math.floor(DUR * wav.sampleRate);
  const count      = Math.min(want, total - from);
  if (count <= 0) throw new Error('start time is past the end of the file');

  const out    = Buffer.alloc(count * frameBytes);
  wav.data.copy(out, 0, from * frameBytes, (from + count) * frameBytes);

  const inN  = Math.floor(FADE_IN  * wav.sampleRate);
  const outN = Math.floor(FADE_OUT * wav.sampleRate);
  for (let f = 0; f < count; f++) {
    let g = 1;
    if (f < inN)              g = f / inN;
    if (f > count - outN)     g = Math.min(g, (count - f) / outN);
    if (g === 1) continue;
    for (let c = 0; c < wav.channels; c++) {
      const o = f * frameBytes + c * 2;
      out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(out.readInt16LE(o) * g))), o);
    }
  }
  lastClipSeconds = count / wav.sampleRate;
  return { ...wav, data: out, bits: 16 };
}

/* ---------- run ---------- */

if (!fs.existsSync(SRC_DIR)) {
  console.error('No source/ folder. Run:\n  mkdir -p source && mv public/audio/*.wav public/audio/*.m4a source/');
  process.exit(1);
}
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(TMP_DIR, { recursive: true });

let made = 0, skipped = 0;

for (const [slug, file, start] of TRACKS) {
  const src = path.join(SRC_DIR, file);
  if (!fs.existsSync(src)) {
    console.log(`  skip   ${slug}   (nothing at ${src})`);
    skipped++;
    continue;
  }
  try {
    const norm = path.join(TMP_DIR, slug + '-in.wav');
    const cut  = path.join(TMP_DIR, slug + '-cut.wav');
    const dest = path.join(OUT_DIR, slug + '.m4a');

    // 1. normalise anything (m4a, 24-bit, odd rates) to 16-bit 44.1k stereo WAV
    execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@44100', '-c', '2', src, norm]);

    // 2. slice + fade in pure JS
    writeWav(cut, trim(readWav(norm), secs(start)));

    // 3. encode to AAC — small, and every browser plays it
    execFileSync('afconvert', ['-f', 'm4af', '-d', 'aac', '-b', '128000', '-s', '3', cut, dest]);

    fs.unlinkSync(norm); fs.unlinkSync(cut);
    const short = lastClipSeconds < DUR - 0.2
      ? `  <-- only ${lastClipSeconds.toFixed(1)}s, track ends early`
      : '';
    console.log(`  built  ${slug}.m4a   from ${start}   (${human(fs.statSync(dest).size)})${short}`);
    made++;
  } catch (e) {
    console.log(`  FAIL   ${slug}   ${e.message.split('\n')[0]}`);
    skipped++;
  }
}

console.log(`\n${made} built, ${skipped} skipped.\n`);
console.log('Everything below should be well under 1 MB:');
for (const f of fs.readdirSync(OUT_DIR).sort()) {
  const s = fs.statSync(path.join(OUT_DIR, f));
  if (s.isFile()) console.log(`  ${f.padEnd(28)} ${human(s.size)}`);
}
console.log('\nIf that looks right:  deploysite');
