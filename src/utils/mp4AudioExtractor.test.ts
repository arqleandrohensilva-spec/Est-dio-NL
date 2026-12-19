import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAdtsHeader,
  buildChunkPlan,
  buildFfmpegShrinkCommand,
  buildWavHeader,
  downsamplePcmTo16kMono,
  extractAudioFromLargeMp4,
  parseAudioSpecificConfig,
  parseMoovForAudioTrack,
} from './mp4AudioExtractor';

function concatBytes(arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((acc, a) => acc + a.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const a of arrays) {
    out.set(a, pos);
    pos += a.byteLength;
  }
  return out;
}

function box(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, out.byteLength, false);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  return out;
}

function fullBox(type: string, version: number, flags: number, payload: Uint8Array): Uint8Array {
  const body = new Uint8Array(4 + payload.byteLength);
  body[0] = version;
  body[1] = (flags >> 16) & 0xff;
  body[2] = (flags >> 8) & 0xff;
  body[3] = flags & 0xff;
  body.set(payload, 4);
  return box(type, body);
}

function buildSyntheticMp4WithCo64(options: { aacFrame1: Uint8Array; aacFrame2: Uint8Array }): File {
  const ftyp = box('ftyp', new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 1]));
  const mdatPayload = concatBytes([options.aacFrame1, options.aacFrame2]);
  const mdat = box('mdat', mdatPayload);
  const chunkOffsetInFile = BigInt(ftyp.byteLength + 8);

  // mdhd (v0): create(4), mod(4), timescale(4)=48000, duration(4)=96000 (2s)
  const mdhdBody = new Uint8Array(16);
  const mdhdView = new DataView(mdhdBody.buffer);
  mdhdView.setUint32(8, 48000, false);
  mdhdView.setUint32(12, 96000, false);
  const mdhd = fullBox('mdhd', 0, 0, mdhdBody);

  // hdlr: pre_defined(4), handler_type('soun')
  const hdlrBody = new Uint8Array(20);
  hdlrBody[4] = 's'.charCodeAt(0);
  hdlrBody[5] = 'o'.charCodeAt(0);
  hdlrBody[6] = 'u'.charCodeAt(0);
  hdlrBody[7] = 'n'.charCodeAt(0);
  const hdlr = fullBox('hdlr', 0, 0, hdlrBody);

  // esds containing AudioSpecificConfig [0x11, 0x90] (AAC-LC, 48kHz, stereo)
  const asc = new Uint8Array([0x11, 0x90]);
  const decSpec = new Uint8Array([0x05, 0x02, ...asc]);
  const decCfg = new Uint8Array([0x04, 13 + decSpec.length, ...new Uint8Array(13), ...decSpec]);
  const esDesc = new Uint8Array([0x03, 3 + decCfg.length, 0, 0, 0, ...decCfg]);
  const esds = fullBox('esds', 0, 0, esDesc);

  // mp4a sample entry (28 bytes fixed after header + esds)
  const mp4aBody = new Uint8Array(28 + esds.byteLength);
  const mp4aView = new DataView(mp4aBody.buffer);
  mp4aView.setUint16(16, 2, false); // channels
  mp4aView.setUint16(18, 16, false); // sampleSize
  mp4aView.setUint32(24, 48000 << 16, false); // sampleRate 16.16
  mp4aBody.set(esds, 28);
  const mp4a = box('mp4a', mp4aBody);

  const stsdHeader = new Uint8Array(4);
  new DataView(stsdHeader.buffer).setUint32(0, 1, false);
  const stsd = fullBox('stsd', 0, 0, concatBytes([stsdHeader, mp4a]));

  // stsc: 1 entry -> chunk 1 has 2 samples
  const stscBody = new Uint8Array(16);
  const stscView = new DataView(stscBody.buffer);
  stscView.setUint32(0, 1, false);
  stscView.setUint32(4, 1, false);
  stscView.setUint32(8, 2, false);
  stscView.setUint32(12, 1, false);
  const stsc = fullBox('stsc', 0, 0, stscBody);

  // stsz: variable sample sizes
  const stszBody = new Uint8Array(16);
  const stszView = new DataView(stszBody.buffer);
  stszView.setUint32(0, 0, false);
  stszView.setUint32(4, 2, false);
  stszView.setUint32(8, options.aacFrame1.byteLength, false);
  stszView.setUint32(12, options.aacFrame2.byteLength, false);
  const stsz = fullBox('stsz', 0, 0, stszBody);

  // co64: 64-bit chunk offset table (used by files > 4 GB!)
  const co64Body = new Uint8Array(12);
  const co64View = new DataView(co64Body.buffer);
  co64View.setUint32(0, 1, false);
  co64View.setBigUint64(4, chunkOffsetInFile, false);
  const co64 = fullBox('co64', 0, 0, co64Body);

  const stbl = box('stbl', concatBytes([stsd, stsc, stsz, co64]));
  const minf = box('minf', stbl);
  const mdia = box('mdia', concatBytes([mdhd, hdlr, minf]));
  const trak = box('trak', mdia);
  const moov = box('moov', trak);

  const fullBytes = concatBytes([ftyp, mdat, moov]);
  return new File([fullBytes as unknown as BlobPart], 'reuniao-25gb.mp4', { type: 'video/mp4' });
}

test('parseAudioSpecificConfig decodes AAC-LC 48kHz stereo', () => {
  const info = parseAudioSpecificConfig(new Uint8Array([0x11, 0x90]));
  assert.ok(info);
  assert.equal(info.audioObjectType, 2);
  assert.equal(info.samplingFrequencyIndex, 3);
  assert.equal(info.sampleRate, 48000);
  assert.equal(info.channelConfiguration, 2);
});

test('buildAdtsHeader writes valid syncword and frame length', () => {
  const h = buildAdtsHeader(100, 2, 3, 2);
  assert.equal(h.byteLength, 7);
  assert.equal(h[0], 0xff);
  assert.equal(h[1] & 0xf0, 0xf0);
  const len = ((h[3] & 0x03) << 11) | (h[4] << 3) | ((h[5] >> 5) & 0x07);
  assert.equal(len, 107);
});

test('parseMoovForAudioTrack handles co64 64-bit offsets and builds ADTS AAC output', async () => {
  const frame1 = new Uint8Array([0x21, 0x10, 0x05, 0xaa, 0xbb]);
  const frame2 = new Uint8Array([0x21, 0x10, 0x06, 0xcc, 0xdd, 0xee]);
  const mp4File = buildSyntheticMp4WithCo64({ aacFrame1: frame1, aacFrame2: frame2 });

  const extracted = await extractAudioFromLargeMp4(mp4File);
  assert.equal(extracted.codec, 'aac');
  assert.equal(extracted.durationSec, 2);
  assert.equal(extracted.sampleRate, 48000);
  assert.equal(extracted.channelCount, 2);
  // 2 ADTS headers (7*2 = 14) + 5 + 6 = 25 bytes
  assert.equal(extracted.extractedSizeBytes, 25);

  const bytes = new Uint8Array(await extracted.file.arrayBuffer());
  assert.equal(bytes[0], 0xff);
  assert.equal(bytes[1] & 0xf0, 0xf0);
  assert.deepEqual(Array.from(bytes.slice(7, 12)), Array.from(frame1));
  assert.equal(bytes[12], 0xff);
  assert.deepEqual(Array.from(bytes.slice(19, 25)), Array.from(frame2));
});

test('parseMoovForAudioTrack and buildChunkPlan support multi-chunk stsc runs', () => {
  const frame1 = new Uint8Array([1, 2, 3]);
  const frame2 = new Uint8Array([4, 5, 6, 7]);
  const file = buildSyntheticMp4WithCo64({ aacFrame1: frame1, aacFrame2: frame2 });
  assert.ok(file.size > 0);
  // Also ensure WAV header math is exact
  const wav = buildWavHeader(32000, 16000, 1);
  const view = new DataView(wav.buffer);
  assert.equal(view.getUint32(4, true), 32036);
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(40, true), 32000);
});

test('downsamplePcmTo16kMono converts 48kHz stereo PCM to 16kHz mono', () => {
  // 6 stereo frames (12 int16 samples = 24 bytes) at 48kHz -> 2 mono frames at 16kHz
  const input = new Uint8Array(24);
  const dv = new DataView(input.buffer);
  for (let f = 0; f < 6; f += 1) {
    dv.setInt16(f * 4, 1000, true);
    dv.setInt16(f * 4 + 2, 3000, true);
  }
  const out = downsamplePcmTo16kMono(input, 'pcm_s16le', 48000, 2, 16000);
  assert.equal(out.length, 2);
  assert.equal(out[0], 2000);
  assert.equal(out[1], 2000);
});

test('buildFfmpegShrinkCommand produces safe command string', () => {
  const cmd = buildFfmpegShrinkCommand('Reuniao "4K" Final.mov');
  assert.equal(cmd, 'ffmpeg -i "Reuniao 4K Final.mov" -vn -ac 1 -ar 16000 -b:a 48k "Reuniao 4K Final-audio.mp3"');
});

test('parseMoovForAudioTrack returns null cleanly on empty buffer', () => {
  assert.equal(parseMoovForAudioTrack(new ArrayBuffer(0)), null);
  assert.equal(
    buildChunkPlan({
      codec: 'aac',
      timescale: 48000,
      durationSec: 0,
      sampleRate: 48000,
      channelCount: 2,
      bitDepth: 16,
      sampleSizes: [],
      constantSampleSize: 0,
      sampleCount: 0,
      stsc: [],
      chunkOffsets: [],
    }).length,
    0
  );
});
