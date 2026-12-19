import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSrtFromReel,
  clampSegment,
  computeTimelineBounds,
  filterReels,
  formatInstagramCaption,
  formatTimecode,
  getActiveCueText,
  parseTimecode,
  sanitizeFileSlug,
} from './meetingMath';
import type { ReelClip } from '../types';

const sampleReel: ReelClip = {
  id: 'r1',
  order: 1,
  title: 'Erro que afasta clientes qualificados',
  objective: 'captacao',
  status: 'pronto',
  startSec: 735,
  endSec: 785,
  hookText: 'Você está perdendo clientes antes da reunião começar.',
  whyItWorks: 'Abre com dor direta e entrega ajuste imediato.',
  retentionLevel: 'alta',
  speaker: 'Henrique',
  ctaText: 'Comente DIAGNÓSTICO para receber o roteiro.',
  caption: 'Muitos escritórios tentam explicar tudo no primeiro contato.',
  hashtags: ['#arquitetura', 'captacaodeclientes'],
  recommendedSlot: 'Ter · 19:00',
  scheduledDay: 'Ter',
  scheduledTime: '19:00',
  framingMode: 'crop',
  panX: 0,
  captionStyle: 'editorial',
  showCaptions: true,
  showHookBanner: true,
  showCtaCard: true,
  cues: [
    { startOffsetSec: 0, endOffsetSec: 4, text: 'Você perde o cliente antes da proposta.' },
    { startOffsetSec: 4, endOffsetSec: 12, text: 'Mostre diagnóstico antes de preço.' },
  ],
};

test('formatTimecode handles minutes and 1h+ meetings accurately', () => {
  assert.equal(formatTimecode(65), '01:05');
  assert.equal(formatTimecode(3661), '01:01:01');
  assert.equal(formatTimecode(-10), '00:00');
});

test('parseTimecode accepts mm:ss and hh:mm:ss and rejects invalid input', () => {
  assert.equal(parseTimecode('12:30'), 750);
  assert.equal(parseTimecode('01:15:10'), 4510);
  assert.equal(parseTimecode('01:75:00'), null);
  assert.equal(parseTimecode(''), null);
});

test('clampSegment enforces min, max, and meeting duration bounds', () => {
  assert.deepEqual(clampSegment(100, 102, 3600), { startSec: 100, endSec: 110 });
  assert.deepEqual(clampSegment(100, 400, 3600, 10, 120), { startSec: 100, endSec: 220 });
  assert.deepEqual(clampSegment(3595, 3650, 3600, 10, 120), { startSec: 3590, endSec: 3600 });
});

test('computeTimelineBounds returns clamped percentages', () => {
  assert.deepEqual(computeTimelineBounds(900, 1800, 3600), {
    leftPct: 25,
    widthPct: 25,
  });
  assert.deepEqual(computeTimelineBounds(0, 10, 0), {
    leftPct: 0,
    widthPct: 0,
  });
});

test('buildSrtFromReel formats valid SRT blocks', () => {
  const srt = buildSrtFromReel(sampleReel);
  assert.match(srt, /^1\n00:00:00,000 --> 00:00:04,000\nVocê perde o cliente antes da proposta\./);
  assert.match(srt, /2\n00:00:04,000 --> 00:00:12,000\nMostre diagnóstico antes de preço\./);
});

test('getActiveCueText picks matching cue and handles boundaries', () => {
  assert.equal(getActiveCueText(sampleReel, 1.5), 'Você perde o cliente antes da proposta.');
  assert.equal(getActiveCueText(sampleReel, 6.2), 'Mostre diagnóstico antes de preço.');
  assert.equal(getActiveCueText(sampleReel, 99), 'Mostre diagnóstico antes de preço.');
});

test('formatInstagramCaption normalizes hashtags and includes CTA', () => {
  const caption = formatInstagramCaption(sampleReel);
  assert.ok(caption.includes('Comente DIAGNÓSTICO para receber o roteiro.'));
  assert.ok(caption.includes('#arquitetura #captacaodeclientes'));
});

test('filterReels filters by objective, status, and keyword query', () => {
  const other: ReelClip = {
    ...sampleReel,
    id: 'r2',
    title: 'Como defender o valor do projeto',
    objective: 'objecao',
    status: 'rascunho',
    hashtags: ['#vendas'],
  };
  assert.equal(filterReels([sampleReel, other], { objective: 'captacao', status: 'todos', query: '' }).length, 1);
  assert.equal(filterReels([sampleReel, other], { objective: 'todos', status: 'rascunho', query: '' }).length, 1);
  assert.equal(filterReels([sampleReel, other], { objective: 'todos', status: 'todos', query: 'defender' }).length, 1);
  assert.equal(filterReels([sampleReel, other], { objective: 'captacao', status: 'publicado', query: '' }).length, 0);
});

test('sanitizeFileSlug strips accents and unsafe chars', () => {
  assert.equal(sanitizeFileSlug('Diagnóstico de Captação! 2026'), 'diagnostico-de-captacao-2026');
});
