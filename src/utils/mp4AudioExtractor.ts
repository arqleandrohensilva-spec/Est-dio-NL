/**
 * Zero-dependency streaming ISO BMFF (MP4 / MOV / M4V) audio extractor.
 *
 * Designed for very large meeting recordings (10 GB – 100 GB+):
 * - Walks top-level box headers via File.slice() and supports 64-bit largesize boxes
 * - Jumps straight over multi-gigabyte mdat video payloads without reading them into RAM
 * - Supports both 32-bit (stco) and 64-bit (co64) chunk offset tables
 * - Extracts AAC (wrapped in ADTS headers), MP3, or PCM (downsampled to 16 kHz mono WAV)
 */

export interface BoxHeader {
  type: string;
  offset: number;
  size: number;
  headerSize: number;
}

export interface StscEntry {
  firstChunk: number; // 1-based
  samplesPerChunk: number;
  sampleDescriptionIndex: number;
}

export interface AudioSpecificConfigInfo {
  audioObjectType: number; // e.g. 2 for AAC-LC
  samplingFrequencyIndex: number;
  channelConfiguration: number;
  sampleRate: number;
}

export interface ParsedAudioTrack {
  codec: 'aac' | 'mp3' | 'pcm_s16le' | 'pcm_s16be' | 'pcm_u8';
  timescale: number;
  durationSec: number;
  sampleRate: number;
  channelCount: number;
  bitDepth: number;
  sampleSizes: number[]; // per-sample byte length
  constantSampleSize: number; // >0 if all samples share the same size
  sampleCount: number;
  stsc: StscEntry[];
  chunkOffsets: number[];
  aacConfig?: AudioSpecificConfigInfo;
}

export interface ExtractionProgress {
  phase: 'scanning' | 'extracting';
  ratio: number; // 0..1
  label: string;
  processedChunks?: number;
  totalChunks?: number;
}

export interface ExtractedAudioResult {
  file: File;
  codec: ParsedAudioTrack['codec'];
  durationSec: number;
  originalSizeBytes: number;
  extractedSizeBytes: number;
  sampleRate: number;
  channelCount: number;
}

const AAC_SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
];

const MAX_MOOV_BYTES = 250 * 1024 * 1024; // 250 MB safety cap

function readAscii(view: DataView, offset: number, length: number): string {
  let out = '';
  const end = Math.min(view.byteLength, offset + length);
  for (let i = offset; i < end; i += 1) {
    out += String.fromCharCode(view.getUint8(i));
  }
  return out;
}

function findChildBoxes(
  view: DataView,
  start: number,
  end: number
): BoxHeader[] {
  const boxes: BoxHeader[] = [];
  let pos = start;
  const safeEnd = Math.min(end, view.byteLength);
  while (pos + 8 <= safeEnd) {
    const size32 = view.getUint32(pos, false);
    const type = readAscii(view, pos + 4, 4);
    let headerSize = 8;
    let size = size32;

    if (size32 === 1) {
      if (pos + 16 > safeEnd) break;
      const big = view.getBigUint64(pos + 8, false);
      size = Number(big);
      headerSize = 16;
    } else if (size32 === 0) {
      size = safeEnd - pos;
    }

    if (!Number.isFinite(size) || size < headerSize || pos + size > safeEnd + 1) {
      break;
    }

    boxes.push({ type, offset: pos, size: Math.min(size, safeEnd - pos), headerSize });
    pos += size;
  }
  return boxes;
}

function findChild(view: DataView, start: number, end: number, targetType: string): BoxHeader | null {
  const boxes = findChildBoxes(view, start, end);
  return boxes.find((b) => b.type === targetType) ?? null;
}

/** Parse descriptor length (ISO 14496-1 expandable varint) */
function readDescriptorLength(
  view: DataView,
  offset: number,
  end: number
): { length: number; nextOffset: number } {
  let length = 0;
  let pos = offset;
  for (let i = 0; i < 4 && pos < end; i += 1) {
    const b = view.getUint8(pos);
    pos += 1;
    length = (length << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) break;
  }
  return { length, nextOffset: pos };
}

export function parseAudioSpecificConfig(bytes: Uint8Array): AudioSpecificConfigInfo | null {
  if (bytes.length < 2) return null;
  const b0 = bytes[0];
  const b1 = bytes[1];
  let audioObjectType = (b0 >> 3) & 0x1f;
  let samplingFrequencyIndex = ((b0 & 0x07) << 1) | ((b1 >> 7) & 0x01);
  let channelConfiguration = (b1 >> 3) & 0x0f;

  // Extended audio object type (31)
  if (audioObjectType === 31 && bytes.length >= 3) {
    audioObjectType = 32 + (((b0 & 0x07) << 3) | ((b1 >> 5) & 0x07));
    samplingFrequencyIndex = (b1 >> 1) & 0x0f;
    channelConfiguration = ((b1 & 0x01) << 3) | ((bytes[2] >> 5) & 0x07);
  }

  // Clamp HE-AAC / SBR object types to AAC-LC profile for ADTS header compatibility
  if (audioObjectType === 5 || audioObjectType === 29) {
    audioObjectType = 2;
  }

  if (samplingFrequencyIndex >= AAC_SAMPLE_RATES.length) {
    return null;
  }

  return {
    audioObjectType,
    samplingFrequencyIndex,
    channelConfiguration,
    sampleRate: AAC_SAMPLE_RATES[samplingFrequencyIndex],
  };
}

function findEsdsConfig(view: DataView, start: number, end: number): AudioSpecificConfigInfo | null {
  const safeEnd = Math.min(end, view.byteLength);
  // Skip FullBox version (1) + flags (3)
  let pos = start + 4;
  while (pos + 2 < safeEnd) {
    const tag = view.getUint8(pos);
    const { length, nextOffset } = readDescriptorLength(view, pos + 1, safeEnd);
    const payloadStart = nextOffset;
    const payloadEnd = Math.min(safeEnd, payloadStart + length);

    if (tag === 0x03) {
      // ES_Descriptor: ES_ID (2), flags (1)
      if (payloadStart + 3 >= payloadEnd) break;
      const flags = view.getUint8(payloadStart + 2);
      let inner = payloadStart + 3;
      if (flags & 0x80) inner += 2; // streamDependenceFlag
      if (flags & 0x40 && inner < payloadEnd) {
        const urlLen = view.getUint8(inner);
        inner += 1 + urlLen;
      }
      if (flags & 0x20) inner += 2; // OCRstreamFlag
      pos = inner;
      continue;
    }

    if (tag === 0x04) {
      // DecoderConfigDescriptor: 13 fixed bytes before DecoderSpecificInfo
      if (payloadStart + 13 >= payloadEnd) break;
      pos = payloadStart + 13;
      continue;
    }

    if (tag === 0x05) {
      const ascBytes = new Uint8Array(
        view.buffer,
        view.byteOffset + payloadStart,
        payloadEnd - payloadStart
      );
      return parseAudioSpecificConfig(ascBytes);
    }

    pos = payloadEnd;
  }
  return null;
}

function inferAacSampleRateIndex(sampleRate: number): number {
  let bestIdx = 3; // default 48000
  let bestDiff = Infinity;
  for (let i = 0; i < AAC_SAMPLE_RATES.length; i += 1) {
    const diff = Math.abs(AAC_SAMPLE_RATES[i] - sampleRate);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Generates a 7-byte ADTS header for a single raw AAC frame.
 */
export function buildAdtsHeader(
  aacFrameLength: number,
  audioObjectType: number,
  samplingFrequencyIndex: number,
  channelConfiguration: number
): Uint8Array {
  const frameLength = aacFrameLength + 7;
  const profile = Math.max(0, Math.min(3, audioObjectType - 1)); // ADTS profile = AOT - 1 (AAC-LC = 1)
  const sfIdx = samplingFrequencyIndex & 0x0f;
  const chCfg = Math.min(7, channelConfiguration & 0x07);

  const header = new Uint8Array(7);
  header[0] = 0xff;
  header[1] = 0xf1; // MPEG-4, Layer 0, no CRC
  header[2] = ((profile & 0x03) << 6) | ((sfIdx & 0x0f) << 2) | ((chCfg >> 2) & 0x01);
  header[3] = ((chCfg & 0x03) << 6) | ((frameLength >> 11) & 0x03);
  header[4] = (frameLength >> 3) & 0xff;
  header[5] = ((frameLength & 0x07) << 5) | 0x1f;
  header[6] = 0xfc;
  return header;
}

function parseMdhd(view: DataView, bodyStart: number): { timescale: number; duration: number } {
  const version = view.getUint8(bodyStart);
  if (version === 1) {
    // 1 (ver) + 3 (flags) + 8 (create) + 8 (mod) = 20
    const timescale = view.getUint32(bodyStart + 20, false);
    const duration = Number(view.getBigUint64(bodyStart + 24, false));
    return { timescale, duration };
  }
  // 1 (ver) + 3 (flags) + 4 (create) + 4 (mod) = 12
  const timescale = view.getUint32(bodyStart + 12, false);
  const duration = view.getUint32(bodyStart + 16, false);
  return { timescale, duration };
}

function parseStsdAudio(
  view: DataView,
  bodyStart: number,
  bodyEnd: number
): {
  codec: ParsedAudioTrack['codec'];
  sampleRate: number;
  channelCount: number;
  bitDepth: number;
  aacConfig?: AudioSpecificConfigInfo;
} | null {
  if (bodyStart + 8 > bodyEnd) return null;
  const entryCount = view.getUint32(bodyStart + 4, false);
  if (entryCount < 1) return null;

  const entries = findChildBoxes(view, bodyStart + 8, bodyEnd);
  for (const entry of entries) {
    const entryType = entry.type;
    const entryStart = entry.offset;
    const entryEnd = entry.offset + entry.size;
    if (entryEnd - entryStart < 36) continue;

    const qtVersion = view.getUint16(entryStart + 16, false);
    let channelCount = view.getUint16(entryStart + 24, false);
    let bitDepth = view.getUint16(entryStart + 26, false);
    let sampleRate = view.getUint32(entryStart + 32, false) >>> 16;
    let subBoxesStart = entryStart + 36;

    if (qtVersion === 1) {
      subBoxesStart = entryStart + 52;
    } else if (qtVersion === 2 && entryEnd - entryStart >= 72) {
      const floatSr = view.getFloat64(entryStart + 40, false);
      if (Number.isFinite(floatSr) && floatSr > 0) sampleRate = Math.round(floatSr);
      const ch32 = view.getUint32(entryStart + 48, false);
      if (ch32 > 0 && ch32 <= 32) channelCount = ch32;
      const bd32 = view.getUint32(entryStart + 56, false);
      if (bd32 > 0 && bd32 <= 64) bitDepth = bd32;
      subBoxesStart = entryStart + 72;
    }

    if (channelCount < 1) channelCount = 1;
    if (sampleRate < 8000) sampleRate = 48000;
    if (bitDepth < 8) bitDepth = 16;

    if (entryType === 'mp4a') {
      let aacConfig: AudioSpecificConfigInfo | null = null;
      const childBoxes = findChildBoxes(view, subBoxesStart, entryEnd);
      for (const child of childBoxes) {
        if (child.type === 'esds') {
          aacConfig = findEsdsConfig(view, child.offset + child.headerSize, child.offset + child.size);
        } else if (child.type === 'wave') {
          const waveChildren = findChildBoxes(
            view,
            child.offset + child.headerSize,
            child.offset + child.size
          );
          const nestedEsds = waveChildren.find((wc) => wc.type === 'esds');
          if (nestedEsds) {
            aacConfig = findEsdsConfig(
              view,
              nestedEsds.offset + nestedEsds.headerSize,
              nestedEsds.offset + nestedEsds.size
            );
          }
        }
      }

      if (!aacConfig) {
        aacConfig = {
          audioObjectType: 2,
          samplingFrequencyIndex: inferAacSampleRateIndex(sampleRate),
          channelConfiguration: Math.min(7, channelCount),
          sampleRate,
        };
      }

      return {
        codec: 'aac',
        sampleRate: aacConfig.sampleRate || sampleRate,
        channelCount: aacConfig.channelConfiguration || channelCount,
        bitDepth: 16,
        aacConfig,
      };
    }

    if (entryType === '.mp3' || entryType === 'mp3 ') {
      return { codec: 'mp3', sampleRate, channelCount, bitDepth: 16 };
    }

    if (entryType === 'sowt') {
      return { codec: 'pcm_s16le', sampleRate, channelCount, bitDepth: 16 };
    }

    if (entryType === 'twos' || entryType === 'lpcm') {
      return { codec: 'pcm_s16be', sampleRate, channelCount, bitDepth: bitDepth || 16 };
    }

    if (entryType === 'raw ') {
      return { codec: 'pcm_u8', sampleRate, channelCount, bitDepth: 8 };
    }
  }

  return null;
}

export function parseMoovForAudioTrack(moovBuffer: ArrayBuffer): ParsedAudioTrack | null {
  const view = new DataView(moovBuffer);
  if (view.byteLength < 16) return null;

  const moovHeaderSize =
    view.getUint32(0, false) === 1 ? 16 : 8;
  const topBoxes = findChildBoxes(view, moovHeaderSize, view.byteLength);
  const candidates: ParsedAudioTrack[] = [];

  for (const trak of topBoxes) {
    if (trak.type !== 'trak') continue;
    const trakStart = trak.offset + trak.headerSize;
    const trakEnd = trak.offset + trak.size;
    const mdia = findChild(view, trakStart, trakEnd, 'mdia');
    if (!mdia) continue;

    const mdiaStart = mdia.offset + mdia.headerSize;
    const mdiaEnd = mdia.offset + mdia.size;
    const hdlr = findChild(view, mdiaStart, mdiaEnd, 'hdlr');
    if (!hdlr) continue;
    const handlerType = readAscii(view, hdlr.offset + hdlr.headerSize + 8, 4);
    if (handlerType !== 'soun') continue;

    const mdhd = findChild(view, mdiaStart, mdiaEnd, 'mdhd');
    const mdhdInfo = mdhd
      ? parseMdhd(view, mdhd.offset + mdhd.headerSize)
      : { timescale: 48000, duration: 0 };

    const minf = findChild(view, mdiaStart, mdiaEnd, 'minf');
    if (!minf) continue;
    const stbl = findChild(
      view,
      minf.offset + minf.headerSize,
      minf.offset + minf.size,
      'stbl'
    );
    if (!stbl) continue;
    const stblStart = stbl.offset + stbl.headerSize;
    const stblEnd = stbl.offset + stbl.size;

    const stsd = findChild(view, stblStart, stblEnd, 'stsd');
    const stscBox = findChild(view, stblStart, stblEnd, 'stsc');
    const stszBox = findChild(view, stblStart, stblEnd, 'stsz');
    const stcoBox = findChild(view, stblStart, stblEnd, 'stco');
    const co64Box = findChild(view, stblStart, stblEnd, 'co64');

    if (!stsd || !stscBox || !stszBox || (!stcoBox && !co64Box)) continue;

    const audioInfo = parseStsdAudio(
      view,
      stsd.offset + stsd.headerSize,
      stsd.offset + stsd.size
    );
    if (!audioInfo) continue;

    // Parse stsc
    const stscStart = stscBox.offset + stscBox.headerSize;
    const stscCount = view.getUint32(stscStart + 4, false);
    const stsc: StscEntry[] = [];
    for (let i = 0; i < stscCount; i += 1) {
      const p = stscStart + 8 + i * 12;
      if (p + 12 > stscBox.offset + stscBox.size) break;
      stsc.push({
        firstChunk: view.getUint32(p, false),
        samplesPerChunk: view.getUint32(p + 4, false),
        sampleDescriptionIndex: view.getUint32(p + 8, false),
      });
    }

    // Parse stsz
    const stszStart = stszBox.offset + stszBox.headerSize;
    const constantSampleSize = view.getUint32(stszStart + 4, false);
    const sampleCount = view.getUint32(stszStart + 8, false);
    const sampleSizes: number[] = [];
    if (constantSampleSize === 0) {
      for (let i = 0; i < sampleCount; i += 1) {
        const p = stszStart + 12 + i * 4;
        if (p + 4 > stszBox.offset + stszBox.size) break;
        sampleSizes.push(view.getUint32(p, false));
      }
    }

    // Parse stco or co64 (64-bit offsets required for files > 4 GB!)
    const chunkOffsets: number[] = [];
    if (co64Box) {
      const cStart = co64Box.offset + co64Box.headerSize;
      const cCount = view.getUint32(cStart + 4, false);
      for (let i = 0; i < cCount; i += 1) {
        const p = cStart + 8 + i * 8;
        if (p + 8 > co64Box.offset + co64Box.size) break;
        chunkOffsets.push(Number(view.getBigUint64(p, false)));
      }
    } else if (stcoBox) {
      const cStart = stcoBox.offset + stcoBox.headerSize;
      const cCount = view.getUint32(cStart + 4, false);
      for (let i = 0; i < cCount; i += 1) {
        const p = cStart + 8 + i * 4;
        if (p + 4 > stcoBox.offset + stcoBox.size) break;
        chunkOffsets.push(view.getUint32(p, false));
      }
    }

    if (chunkOffsets.length === 0 || sampleCount === 0 || stsc.length === 0) {
      continue;
    }

    const durationSec =
      mdhdInfo.timescale > 0 ? Math.round(mdhdInfo.duration / mdhdInfo.timescale) : 0;

    candidates.push({
      ...audioInfo,
      timescale: mdhdInfo.timescale,
      durationSec,
      sampleSizes,
      constantSampleSize,
      sampleCount,
      stsc,
      chunkOffsets,
    });
  }

  if (candidates.length === 0) return null;
  // Prefer compressed AAC/MP3 first (much smaller uploads), then PCM.
  candidates.sort((a, b) => {
    const rank = (c: ParsedAudioTrack['codec']) =>
      c === 'aac' ? 0 : c === 'mp3' ? 1 : 2;
    return rank(a.codec) - rank(b.codec);
  });
  return candidates[0];
}

export async function scanTopLevelBoxes(file: File): Promise<BoxHeader[]> {
  const boxes: BoxHeader[] = [];
  let offset = 0;
  let guard = 0;

  while (offset + 8 <= file.size && guard < 20000) {
    guard += 1;
    const headerBuf = await file.slice(offset, Math.min(file.size, offset + 16)).arrayBuffer();
    if (headerBuf.byteLength < 8) break;
    const view = new DataView(headerBuf);
    const size32 = view.getUint32(0, false);
    const type = readAscii(view, 4, 4);

    let headerSize = 8;
    let size = size32;
    if (size32 === 1) {
      if (headerBuf.byteLength < 16) break;
      size = Number(view.getBigUint64(8, false));
      headerSize = 16;
    } else if (size32 === 0) {
      size = file.size - offset;
    }

    if (!Number.isFinite(size) || size < headerSize || offset + size > file.size + 1) {
      break;
    }

    boxes.push({ type, offset, size, headerSize });
    offset += size;
  }

  return boxes;
}

export function buildChunkPlan(
  track: ParsedAudioTrack
): Array<{ offset: number; totalBytes: number; sampleSizes: number[] }> {
  const plan: Array<{ offset: number; totalBytes: number; sampleSizes: number[] }> = [];
  let sampleCursor = 0;
  let stscIdx = 0;
  const totalChunks = track.chunkOffsets.length;

  for (let chunkIdx = 0; chunkIdx < totalChunks; chunkIdx += 1) {
    const chunkNumber1Based = chunkIdx + 1;
    while (
      stscIdx + 1 < track.stsc.length &&
      chunkNumber1Based >= track.stsc[stscIdx + 1].firstChunk
    ) {
      stscIdx += 1;
    }

    const samplesPerChunk = track.stsc[stscIdx].samplesPerChunk;
    const chunkSampleSizes: number[] = [];
    let totalBytes = 0;

    if (track.codec === 'pcm_s16le' || track.codec === 'pcm_s16be' || track.codec === 'pcm_u8') {
      // QuickTime PCM often sets stsz constantSampleSize to bytes per frame (e.g. 2 or 4)
      const bytesPerSample =
        track.constantSampleSize > 0
          ? track.constantSampleSize
          : Math.max(1, (track.bitDepth / 8) * track.channelCount);
      const bytesInChunk =
        track.constantSampleSize > 0
          ? samplesPerChunk * bytesPerSample
          : track.sampleSizes
              .slice(sampleCursor, sampleCursor + samplesPerChunk)
              .reduce((a, b) => a + b, 0);
      sampleCursor += samplesPerChunk;
      if (bytesInChunk > 0) {
        plan.push({
          offset: track.chunkOffsets[chunkIdx],
          totalBytes: bytesInChunk,
          sampleSizes: [bytesInChunk],
        });
      }
      continue;
    }

    for (let s = 0; s < samplesPerChunk && sampleCursor < track.sampleCount; s += 1) {
      const sz =
        track.constantSampleSize > 0
          ? track.constantSampleSize
          : track.sampleSizes[sampleCursor] || 0;
      sampleCursor += 1;
      if (sz > 0) {
        chunkSampleSizes.push(sz);
        totalBytes += sz;
      }
    }

    if (totalBytes > 0) {
      plan.push({
        offset: track.chunkOffsets[chunkIdx],
        totalBytes,
        sampleSizes: chunkSampleSizes,
      });
    }
  }

  return plan;
}

export function buildWavHeader(dataByteLength: number, sampleRate: number, channels: number): Uint8Array {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(off + i, s.charCodeAt(i));
  };
  const byteRate = sampleRate * channels * 2;
  const blockAlign = channels * 2;

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // 16-bit
  writeStr(36, 'data');
  view.setUint32(40, dataByteLength, true);
  return new Uint8Array(header);
}

/**
 * Downsamples interleaved PCM bytes into 16 kHz mono 16-bit little-endian samples
 * to keep even multi-hour ProRes/MOV PCM recordings compact for upload.
 */
export function downsamplePcmTo16kMono(
  input: Uint8Array,
  codec: 'pcm_s16le' | 'pcm_s16be' | 'pcm_u8',
  sampleRate: number,
  channels: number,
  targetRate = 16000
): Int16Array {
  const bytesPerChannel = codec === 'pcm_u8' ? 1 : 2;
  const frameBytes = Math.max(1, channels * bytesPerChannel);
  const totalFrames = Math.floor(input.byteLength / frameBytes);
  if (totalFrames === 0) return new Int16Array(0);

  const ratio = Math.max(1, sampleRate / targetRate);
  const outLength = Math.max(1, Math.floor(totalFrames / ratio));
  const out = new Int16Array(outLength);
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);

  for (let i = 0; i < outLength; i += 1) {
    const startFrame = Math.floor(i * ratio);
    const endFrame = Math.min(totalFrames, Math.max(startFrame + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    let count = 0;

    for (let f = startFrame; f < endFrame; f += 1) {
      const fOff = f * frameBytes;
      let frameSum = 0;
      for (let c = 0; c < channels; c += 1) {
        const sOff = fOff + c * bytesPerChannel;
        let sample = 0;
        if (codec === 'pcm_s16le') {
          sample = view.getInt16(sOff, true);
        } else if (codec === 'pcm_s16be') {
          sample = view.getInt16(sOff, false);
        } else {
          sample = (view.getUint8(sOff) - 128) << 8;
        }
        frameSum += sample;
      }
      sum += frameSum / channels;
      count += 1;
    }

    const averaged = count > 0 ? Math.round(sum / count) : 0;
    out[i] = Math.max(-32768, Math.min(32767, averaged));
  }

  return out;
}

export function buildFfmpegShrinkCommand(fileName: string): string {
  const safeName = (fileName || 'reuniao.mp4').replace(/"/g, '');
  const base = safeName.replace(/\.[^.]+$/, '') || 'reuniao';
  return `ffmpeg -i "${safeName}" -vn -ac 1 -ar 16000 -b:a 48k "${base}-audio.mp3"`;
}

export async function extractAudioFromLargeMp4(
  file: File,
  onProgress?: (p: ExtractionProgress) => void
): Promise<ExtractedAudioResult> {
  onProgress?.({
    phase: 'scanning',
    ratio: 0.02,
    label: 'Lendo estrutura do vídeo sem carregar os gigabytes na memória...',
  });

  const topBoxes = await scanTopLevelBoxes(file);
  const moovBox = topBoxes.find((b) => b.type === 'moov');
  if (!moovBox) {
    throw new Error(
      'Este formato não é MP4/MOV compatível com extração direta no navegador (ex.: MKV ou AVI). Use o comando FFmpeg abaixo para extrair o áudio em segundos e suba na aba Áudio.'
    );
  }
  if (moovBox.size > MAX_MOOV_BYTES) {
    throw new Error(
      'O índice interno deste vídeo é muito grande para o navegador. Use o comando FFmpeg abaixo para extrair o áudio em segundos e suba na aba Áudio.'
    );
  }

  const moovBuf = await file
    .slice(moovBox.offset, moovBox.offset + moovBox.size)
    .arrayBuffer();
  const track = parseMoovForAudioTrack(moovBuf);
  if (!track) {
    throw new Error(
      'Não foi possível encontrar uma trilha de áudio compatível (AAC, MP3 ou PCM) neste vídeo. Use o comando FFmpeg abaixo para gerar um MP3 leve e suba na aba Áudio.'
    );
  }

  const chunkPlan = buildChunkPlan(track);
  if (chunkPlan.length === 0) {
    throw new Error(
      'A trilha de áudio deste arquivo está fragmentada ou vazia. Use o comando FFmpeg abaixo para extrair o áudio em segundos.'
    );
  }

  const parts: BlobPart[] = [];
  let totalOutputBytes = 0;
  const baseName = file.name.replace(/\.[^.]+$/, '') || 'reuniao';
  const totalChunks = chunkPlan.length;
  const BATCH_SIZE = 16;

  // For PCM, write WAV header later once final data length is known
  const pcmMode =
    track.codec === 'pcm_s16le' || track.codec === 'pcm_s16be' || track.codec === 'pcm_u8';

  for (let i = 0; i < totalChunks; i += BATCH_SIZE) {
    const sliceEnd = Math.min(totalChunks, i + BATCH_SIZE);
    const buffers = await Promise.all(
      chunkPlan.slice(i, sliceEnd).map((c) =>
        file.slice(c.offset, c.offset + c.totalBytes).arrayBuffer()
      )
    );

    for (let j = 0; j < buffers.length; j += 1) {
      const chunk = chunkPlan[i + j];
      const raw = new Uint8Array(buffers[j]);

      if (track.codec === 'aac' && track.aacConfig) {
        // Compute total output length for this chunk (each sample + 7-byte ADTS header)
        const adtsLen = chunk.totalBytes + chunk.sampleSizes.length * 7;
        const out = new Uint8Array(adtsLen);
        let inPos = 0;
        let outPos = 0;
        for (const sz of chunk.sampleSizes) {
          if (inPos + sz > raw.byteLength) break;
          const adts = buildAdtsHeader(
            sz,
            track.aacConfig.audioObjectType,
            track.aacConfig.samplingFrequencyIndex,
            track.aacConfig.channelConfiguration
          );
          out.set(adts, outPos);
          outPos += 7;
          out.set(raw.subarray(inPos, inPos + sz), outPos);
          inPos += sz;
          outPos += sz;
        }
        const trimmed = outPos === out.byteLength ? out : out.slice(0, outPos);
        parts.push(trimmed as unknown as BlobPart);
        totalOutputBytes += trimmed.byteLength;
      } else if (track.codec === 'mp3') {
        parts.push(raw as unknown as BlobPart);
        totalOutputBytes += raw.byteLength;
      } else if (pcmMode) {
        const down = downsamplePcmTo16kMono(
          raw,
          track.codec as 'pcm_s16le' | 'pcm_s16be' | 'pcm_u8',
          track.sampleRate,
          track.channelCount,
          16000
        );
        const bytes = new Uint8Array(down.buffer, down.byteOffset, down.byteLength);
        parts.push(bytes as unknown as BlobPart);
        totalOutputBytes += bytes.byteLength;
      }
    }

    const done = sliceEnd;
    const ratio = done / totalChunks;
    onProgress?.({
      phase: 'extracting',
      ratio,
      processedChunks: done,
      totalChunks,
      label: `Extraindo áudio direto do arquivo (${Math.round(ratio * 100)}%)...`,
    });
  }

  let mimeType = 'audio/aac';
  let ext = '.aac';
  let finalParts: BlobPart[] = parts;
  let finalSampleRate = track.sampleRate;
  let finalChannels = track.channelCount;

  if (track.codec === 'mp3') {
    mimeType = 'audio/mpeg';
    ext = '.mp3';
  } else if (pcmMode) {
    mimeType = 'audio/wav';
    ext = '.wav';
    const wavHeader = buildWavHeader(totalOutputBytes, 16000, 1);
    finalParts = [wavHeader as unknown as BlobPart, ...parts];
    totalOutputBytes += wavHeader.byteLength;
    finalSampleRate = 16000;
    finalChannels = 1;
  }

  const outFile = new File([new Blob(finalParts, { type: mimeType })], `${baseName}-audio${ext}`, {
    type: mimeType,
  });

  return {
    file: outFile,
    codec: track.codec,
    durationSec: track.durationSec,
    originalSizeBytes: file.size,
    extractedSizeBytes: outFile.size,
    sampleRate: finalSampleRate,
    channelCount: finalChannels,
  };
}
