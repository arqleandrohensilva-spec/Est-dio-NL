import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import multer from 'multer';
import { GoogleGenAI } from '@google/genai';
import { createServer as createViteServer } from 'vite';

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

const UPLOAD_DIR = path.resolve(os.tmpdir(), 'cortelab-uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_TTL_MS = 3 * 60 * 60 * 1000; // 3 hours

const ALLOWED_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.webm',
  '.mkv',
  '.m4v',
  '.avi',
  '.mp3',
  '.wav',
  '.m4a',
  '.ogg',
  '.aac',
  '.flac',
]);

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v', '.avi']);

interface StoredMedia {
  filePath: string;
  mimeType: string;
  originalName: string;
  isVideo: boolean;
  durationSec: number;
  createdAt: number;
}

const sessionMediaStore = new Map<string, StoredMedia>();

interface PendingUpload {
  filePath: string;
  originalName: string;
  mimeType: string;
  expectedBytes: number;
  receivedBytes: number;
  createdAt: number;
}

const pendingChunkUploads = new Map<string, PendingUpload>();
const MAX_CHUNK_BYTES = 10 * 1024 * 1024; // 10 MB safety cap per chunk
const MAX_UPLOAD_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB cap for extracted audio/media

function safeResolveInUploadDir(fileName: string): string {
  const resolved = path.resolve(UPLOAD_DIR, fileName);
  if (!resolved.startsWith(UPLOAD_DIR + path.sep)) {
    throw new Error('Caminho de arquivo inválido.');
  }
  return resolved;
}

function removeFileQuietly(filePath: string) {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore cleanup failures
  }
}

function pruneExpiredSessions() {
  const now = Date.now();
  for (const [id, entry] of sessionMediaStore.entries()) {
    if (now - entry.createdAt > SESSION_TTL_MS) {
      removeFileQuietly(entry.filePath);
      sessionMediaStore.delete(id);
    }
  }
  for (const [id, pending] of pendingChunkUploads.entries()) {
    if (now - pending.createdAt > SESSION_TTL_MS) {
      removeFileQuietly(pending.filePath);
      pendingChunkUploads.delete(id);
    }
  }
}

setInterval(pruneExpiredSessions, 30 * 60 * 1000).unref();

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    cb(null, UPLOAD_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const safeExt = ALLOWED_EXTENSIONS.has(ext) ? ext : '.bin';
    cb(null, `${crypto.randomUUID()}${safeExt}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: 2 * 1024 * 1024 * 1024, // 2 GB limit for 1h+ meeting recordings
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = (file.mimetype || '').toLowerCase();
    if (
      ALLOWED_EXTENSIONS.has(ext) ||
      mime.startsWith('video/') ||
      mime.startsWith('audio/')
    ) {
      cb(null, true);
    } else {
      cb(
        new Error(
          'Formato não suportado. Envie vídeo (MP4, MOV, WebM, MKV) ou áudio (MP3, WAV, M4A, OGG).'
        )
      );
    }
  },
});

function createGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    const err = new Error(
      'Chave da API Gemini não configurada. Verifique a variável GEMINI_API_KEY em Settings > Secrets.'
    );
    (err as Error & { statusCode?: number }).statusCode = 500;
    throw err;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function mapGeminiError(error: unknown): { status: number; message: string } {
  const raw = error instanceof Error ? error.message : String(error);
  const lower = raw.toLowerCase();
  if (lower.includes('api_key_invalid') || lower.includes('permission_denied') || lower.includes('403')) {
    return {
      status: 403,
      message:
        'Acesso recusado pela API Gemini. Confira sua chave em Settings > Secrets.',
    };
  }
  if (lower.includes('resource_exhausted') || lower.includes('429') || lower.includes('quota')) {
    return {
      status: 429,
      message:
        'Limite de cota da API Gemini atingido no momento. Aguarde alguns instantes ou verifique sua chave em Settings > Secrets.',
    };
  }
  if (lower.includes('não configurada')) {
    return { status: 500, message: raw };
  }
  return {
    status: 502,
    message: raw || 'Falha ao analisar a reunião com Gemini.',
  };
}

async function probeDurationSeconds(filePath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'default=noprint_wrappers=1:nokey=1',
      filePath,
    ]);
    const parsed = parseFloat(stdout.trim());
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0;
  } catch {
    return 0;
  }
}

async function extractCompactAudio(inputPath: string, outputPath: string): Promise<void> {
  // Mono 16kHz 40kbps MP3 keeps a 1h meeting around ~18 MB (and 3h ~54 MB) while preserving speech clarity.
  await execFileAsync(
    'ffmpeg',
    [
      '-y',
      '-i',
      inputPath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-b:a',
      '40k',
      outputPath,
    ],
    { timeout: 15 * 60 * 1000 }
  );
}

const ANALYSIS_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'Título claro e objetivo da reunião em pt-BR.' },
    summary: {
      type: 'string',
      description: 'Resumo executivo em 2 a 4 frases em pt-BR cobrindo os temas centrais.',
    },
    keyTakeaways: {
      type: 'array',
      items: { type: 'string' },
      description: 'De 3 a 5 aprendizados práticos ou decisões extraídas da reunião.',
    },
    detectedDurationSec: {
      type: 'integer',
      description: 'Duração estimada ou real da reunião em segundos.',
    },
    reels: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Título editorial curto para o Reel (máx 60 caracteres).' },
          objective: {
            type: 'string',
            enum: ['captacao', 'autoridade', 'objecao', 'prova_social', 'bastidores'],
          },
          startSec: {
            type: 'integer',
            description: 'Segundo exato de início do corte na reunião.',
          },
          endSec: {
            type: 'integer',
            description: 'Segundo exato de término do corte na reunião (entre 25 e 75 segundos após startSec).',
          },
          hookText: {
            type: 'string',
            description: 'Frase de gancho magnética para os primeiros 3 segundos (máx 90 caracteres).',
          },
          whyItWorks: {
            type: 'string',
            description: 'Explicação objetiva de por que este corte retém atenção e gera captação.',
          },
          retentionLevel: {
            type: 'string',
            enum: ['alta', 'media'],
          },
          speaker: {
            type: 'string',
            description: 'Nome ou papel de quem fala no trecho (ex: Apresentador, Especialista, Cliente).',
          },
          ctaText: {
            type: 'string',
            description: 'Chamada para ação direta para captação no Instagram (ex: Comente ROTEIRO).',
          },
          caption: {
            type: 'string',
            description: 'Legenda envolvente em pt-BR pronta para postar no Instagram (2 a 4 parágrafos curtos).',
          },
          hashtags: {
            type: 'array',
            items: { type: 'string' },
            description: '4 a 6 hashtags estratégicas começando com #.',
          },
          scheduledDay: {
            type: 'string',
            enum: ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'],
          },
          scheduledTime: {
            type: 'string',
            description: 'Horário sugerido no formato HH:MM (ex: 19:00).',
          },
          cues: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                startOffsetSec: { type: 'number', description: 'Offset em segundos a partir do início do Reel.' },
                endOffsetSec: { type: 'number', description: 'Offset final em segundos.' },
                text: { type: 'string', description: 'Trecho curto de legenda (máx 65 caracteres).' },
              },
              required: ['startOffsetSec', 'endOffsetSec', 'text'],
            },
          },
        },
        required: [
          'title',
          'objective',
          'startSec',
          'endSec',
          'hookText',
          'whyItWorks',
          'retentionLevel',
          'speaker',
          'ctaText',
          'caption',
          'hashtags',
          'scheduledDay',
          'scheduledTime',
          'cues',
        ],
      },
    },
  },
  required: ['title', 'summary', 'keyTakeaways', 'detectedDurationSec', 'reels'],
} as const;

interface RawAnalysisReel {
  title: string;
  objective: string;
  startSec: number;
  endSec: number;
  hookText: string;
  whyItWorks: string;
  retentionLevel: string;
  speaker: string;
  ctaText: string;
  caption: string;
  hashtags: string[];
  scheduledDay: string;
  scheduledTime: string;
  cues: Array<{ startOffsetSec: number; endOffsetSec: number; text: string }>;
}

interface RawAnalysisOutput {
  title: string;
  summary: string;
  keyTakeaways: string[];
  detectedDurationSec: number;
  reels: RawAnalysisReel[];
}

function normalizeAnalysisResult(
  parsed: RawAnalysisOutput,
  knownDurationSec: number,
  fallbackCta: string
) {
  const durationSec = Math.max(
    knownDurationSec,
    Number.isFinite(parsed.detectedDurationSec) ? Math.round(parsed.detectedDurationSec) : 0,
    ...parsed.reels.map((r) => Math.max(0, Math.round(r.endSec || 0))),
    60
  );

  const validObjectives = new Set([
    'captacao',
    'autoridade',
    'objecao',
    'prova_social',
    'bastidores',
  ]);
  const validDays = new Set(['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom']);
  const dayFallback = ['Ter', 'Qui', 'Sex', 'Seg', 'Qua', 'Sáb', 'Dom'];

  const reels = (parsed.reels || []).map((raw, idx) => {
    const startSec = Math.max(0, Math.min(Math.round(raw.startSec || 0), Math.max(0, durationSec - 15)));
    const rawEnd = Math.round(raw.endSec || startSec + 45);
    const endSec = Math.max(startSec + 15, Math.min(rawEnd, Math.min(durationSec, startSec + 100)));
    const clipLen = endSec - startSec;
    const objective = validObjectives.has(raw.objective) ? raw.objective : 'captacao';
    const scheduledDay = validDays.has(raw.scheduledDay)
      ? raw.scheduledDay
      : dayFallback[idx % dayFallback.length];
    const scheduledTime = /^\d{2}:\d{2}$/.test(raw.scheduledTime || '')
      ? raw.scheduledTime
      : idx % 2 === 0
      ? '19:00'
      : '12:30';

    const cues = Array.isArray(raw.cues)
      ? raw.cues
          .filter((c) => c && typeof c.text === 'string' && c.text.trim())
          .map((c) => {
            const s = Math.max(0, Math.min(Number(c.startOffsetSec) || 0, clipLen - 0.5));
            const e = Math.max(s + 0.5, Math.min(Number(c.endOffsetSec) || s + 3, clipLen));
            return {
              startOffsetSec: Number(s.toFixed(1)),
              endOffsetSec: Number(e.toFixed(1)),
              text: c.text.trim(),
            };
          })
      : [];

    return {
      id: `reel-${crypto.randomUUID().slice(0, 8)}`,
      order: idx + 1,
      title: (raw.title || `Destaque ${idx + 1}`).trim(),
      objective,
      status: 'rascunho' as const,
      startSec,
      endSec,
      hookText: (raw.hookText || '').trim(),
      whyItWorks: (raw.whyItWorks || 'Trecho direto e relevante para atração de leads.').trim(),
      retentionLevel: raw.retentionLevel === 'media' ? 'media' : 'alta',
      speaker: (raw.speaker || 'Apresentador').trim(),
      ctaText: (raw.ctaText || fallbackCta || 'Envie uma mensagem para saber mais.').trim(),
      caption: (raw.caption || '').trim(),
      hashtags: Array.isArray(raw.hashtags)
        ? raw.hashtags
            .map((h) => String(h).trim())
            .filter(Boolean)
            .slice(0, 8)
        : [],
      recommendedSlot: `${scheduledDay} · ${scheduledTime}`,
      scheduledDay,
      scheduledTime,
      framingMode: 'crop' as const,
      panX: 0,
      captionStyle: 'editorial' as const,
      showCaptions: true,
      showHookBanner: true,
      showCtaCard: true,
      cues:
        cues.length > 0
          ? cues
          : [{ startOffsetSec: 0, endOffsetSec: clipLen, text: (raw.hookText || raw.title).trim() }],
    };
  });

  return {
    title: (parsed.title || 'Reunião analisada').trim(),
    summary: (parsed.summary || '').trim(),
    keyTakeaways: Array.isArray(parsed.keyTakeaways)
      ? parsed.keyTakeaways.map((t) => String(t).trim()).filter(Boolean)
      : [],
    durationSec,
    reels,
  };
}

function buildSystemInstruction(options: {
  targetAudience: string;
  goalCta: string;
  tone: string;
  desiredReels: number;
  knownDurationSec: number;
}): string {
  const durHint =
    options.knownDurationSec > 0
      ? `A gravação completa tem ${options.knownDurationSec} segundos (${Math.floor(options.knownDurationSec / 60)} minutos). Distribua os destaques ao longo de toda a reunião e respeite estritamente os limites de tempo entre 0 e ${options.knownDurationSec} segundos.`
      : 'Identifique com precisão a duração e distribua os destaques ao longo de toda a reunião.';

  return [
    'Você é um diretor sênior de estratégia de conteúdo e editor de Reels focado em captação de clientes no Instagram no Brasil.',
    'Sua tarefa é analisar reuniões longas (1 hora ou mais), mapear os momentos de maior valor estratégico, objeções respondidas, provas sociais, viradas de chave e ensinamentos diretos, e transformar esses trechos em múltiplos Reels independentes e magnéticos.',
    durHint,
    `Gere exatamente ${options.desiredReels} Reels distintos e complementares (misturando captação, autoridade e quebra de objeção sempre que houver material real).`,
    options.targetAudience
      ? `Público-alvo desejado: ${options.targetAudience}.`
      : 'Escreva para tomadores de decisão e clientes potenciais em português do Brasil.',
    options.tone ? `Tom de voz: ${options.tone}.` : 'Tom de voz: claro, confiante, consultivo e direto, sem clichês.',
    options.goalCta
      ? `CTA principal de captação para inspirar os fechamentos: ${options.goalCta}.`
      : 'Inclua chamadas para ação naturais que incentivem comentários qualificados ou mensagens diretas.',
    'Cada Reel deve ter entre 25 e 75 segundos (startSec/endSec), um gancho forte para os 3 primeiros segundos, legendas divididas em cues curtos (com startOffsetSec/endOffsetSec relativos ao início do corte), legenda completa pronta para Instagram e hashtags relevantes.',
    'Retorne EXCLUSIVAMENTE JSON válido no schema solicitado, em português do Brasil.',
  ].join('\n');
}

async function waitForGeminiFileActive(ai: GoogleGenAI, fileName: string, timeoutMs = 4 * 60 * 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const file = await ai.files.get({ name: fileName });
    if (file.state === 'ACTIVE') return file;
    if (file.state === 'FAILED') {
      throw new Error('O processamento do arquivo pela API Gemini falhou.');
    }
    await new Promise((resolve) => setTimeout(resolve, 2500));
  }
  throw new Error('Tempo limite excedido ao preparar o arquivo para análise.');
}

async function main() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.post('/api/analyze-transcript', async (req, res) => {
    try {
      const {
        transcript = '',
        title = '',
        targetAudience = '',
        goalCta = '',
        tone = 'Consultivo e direto',
        desiredReels = 5,
        durationMinutes = 0,
      } = req.body ?? {};

      const cleanTranscript = String(transcript).trim();
      if (cleanTranscript.length < 80) {
        res.status(400).json({
          error:
            'Cole uma transcrição ou roteiro com pelo menos 80 caracteres para que a análise encontre bons destaques.',
        });
        return;
      }

      const clampedReels = Math.max(2, Math.min(10, Math.round(Number(desiredReels) || 5)));
      const knownDurationSec =
        Number.isFinite(Number(durationMinutes)) && Number(durationMinutes) > 0
          ? Math.round(Number(durationMinutes) * 60)
          : 0;

      const ai = createGeminiClient();
      const systemInstruction = buildSystemInstruction({
        targetAudience: String(targetAudience).trim(),
        goalCta: String(goalCta).trim(),
        tone: String(tone).trim(),
        desiredReels: clampedReels,
        knownDurationSec,
      });

      const interaction = await ai.interactions.create({
        model: 'gemini-4-hydrogen',
        system_instruction: systemInstruction,
        input: `Analise esta transcrição de reunião${title ? ` intitulada "${String(title).trim()}"` : ''} e gere ${clampedReels} Reels prontos para captação e postagem no Instagram.\n\nTRANSCRIÇÃO:\n${cleanTranscript.slice(0, 180000)}`,
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: ANALYSIS_RESPONSE_SCHEMA as unknown as Record<string, unknown>,
        },
      });

      const text = interaction.output_text?.trim();
      if (!text) {
        throw new Error('A análise não retornou conteúdo. Tente novamente com um trecho mais detalhado.');
      }

      const parsed = JSON.parse(text) as RawAnalysisOutput;
      const normalized = normalizeAnalysisResult(parsed, knownDurationSec, String(goalCta).trim());
      if (String(title).trim()) {
        normalized.title = String(title).trim();
      }
      res.json({ result: normalized });
    } catch (error) {
      const mapped = mapGeminiError(error);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  async function runMediaAnalysis(options: {
    originalPath: string;
    originalName: string;
    mimeType: string;
    fileSize: number;
    isVideo: boolean;
    title: string;
    targetAudience: string;
    goalCta: string;
    tone: string;
    desiredReels: number;
    hintDurationSec?: number;
  }) {
    let audioTempPath = '';
    let geminiFileName = '';
    let keepOriginalForCutting = false;

    try {
      const ai = createGeminiClient();
      const probedDuration = await probeDurationSeconds(options.originalPath);
      const durationSec = probedDuration > 0 ? probedDuration : Math.max(0, Math.round(options.hintDurationSec || 0));

      // Extract compact mono 16kHz MP3 so multi-hour recordings upload rapidly to Gemini Files API.
      let pathToUpload = options.originalPath;
      let mimeToUpload = options.mimeType || (options.isVideo ? 'video/mp4' : 'audio/mp3');
      if (
        options.isVideo ||
        options.fileSize > 30 * 1024 * 1024 ||
        mimeToUpload.includes('wav') ||
        mimeToUpload.includes('aac') ||
        mimeToUpload.includes('flac')
      ) {
        audioTempPath = safeResolveInUploadDir(`${crypto.randomUUID()}.mp3`);
        await extractCompactAudio(options.originalPath, audioTempPath);
        pathToUpload = audioTempPath;
        mimeToUpload = 'audio/mp3';
      }

      const uploaded = await ai.files.upload({
        file: pathToUpload,
        config: {
          mimeType: mimeToUpload,
          displayName: (options.originalName || 'reuniao').slice(0, 80),
        },
      });

      if (!uploaded.name || !uploaded.uri) {
        throw new Error('Falha ao enviar o arquivo para processamento.');
      }
      geminiFileName = uploaded.name;

      const readyFile = await waitForGeminiFileActive(ai, uploaded.name);
      const systemInstruction = buildSystemInstruction({
        targetAudience: options.targetAudience,
        goalCta: options.goalCta,
        tone: options.tone,
        desiredReels: options.desiredReels,
        knownDurationSec: durationSec,
      });

      const mediaBlock = mimeToUpload.startsWith('video/')
        ? {
            type: 'video' as const,
            uri: readyFile.uri || uploaded.uri,
            mime_type: mimeToUpload,
          }
        : {
            type: 'audio' as const,
            uri: readyFile.uri || uploaded.uri,
            mime_type: mimeToUpload,
          };

      const interaction = await ai.interactions.create({
        model: 'gemini-4-hydrogen',
        system_instruction: systemInstruction,
        input: [
          mediaBlock,
          {
            type: 'text',
            text: `Analise integralmente esta reunião${options.title ? ` ("${options.title}")` : ''}. Identifique os ${options.desiredReels} melhores momentos com potencial de captação e autoridade no Instagram, informando os timestamps reais (startSec e endSec), ganchos de 3s, legendas com cues e CTAs.`,
          },
        ],
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: ANALYSIS_RESPONSE_SCHEMA as unknown as Record<string, unknown>,
        },
      });

      const text = interaction.output_text?.trim();
      if (!text) {
        throw new Error('A análise não retornou destaques válidos.');
      }

      const parsed = JSON.parse(text) as RawAnalysisOutput;
      const normalized = normalizeAnalysisResult(parsed, durationSec, options.goalCta);
      if (options.title) {
        normalized.title = options.title;
      }

      let sessionVideoId: string | undefined;
      if (options.isVideo) {
        sessionVideoId = crypto.randomUUID();
        sessionMediaStore.set(sessionVideoId, {
          filePath: options.originalPath,
          mimeType: options.mimeType || 'video/mp4',
          originalName: options.originalName || 'reuniao.mp4',
          isVideo: true,
          durationSec: normalized.durationSec,
          createdAt: Date.now(),
        });
        keepOriginalForCutting = true;
      }

      return {
        ...normalized,
        sessionVideoId,
      };
    } finally {
      if (audioTempPath) {
        removeFileQuietly(audioTempPath);
      }
      if (!keepOriginalForCutting) {
        removeFileQuietly(options.originalPath);
      }
      if (geminiFileName) {
        try {
          const aiCleanup = createGeminiClient();
          await aiCleanup.files.delete({ name: geminiFileName });
        } catch {
          // ignore cleanup error
        }
      }
    }
  }

  // Chunked upload endpoints so multi-hour extracted audio bypasses proxy single-request limits
  app.post('/api/upload/init', (req, res) => {
    const { fileName = 'audio.aac', mimeType = 'application/octet-stream', totalBytes = 0 } =
      req.body ?? {};
    const expectedBytes = Number(totalBytes);
    if (!Number.isFinite(expectedBytes) || expectedBytes <= 0 || expectedBytes > MAX_UPLOAD_TOTAL_BYTES) {
      res.status(400).json({
        error:
          'Tamanho de áudio inválido para envio. Para vídeos gigantes (ex.: 25 GB), use a extração local de áudio antes do envio.',
      });
      return;
    }

    const rawExt = path.extname(String(fileName)).toLowerCase();
    const safeExt = ALLOWED_EXTENSIONS.has(rawExt) ? rawExt : '.aac';
    const uploadId = crypto.randomUUID();
    const filePath = safeResolveInUploadDir(`chunk-${uploadId}${safeExt}`);
    fs.writeFileSync(filePath, Buffer.alloc(0));

    pendingChunkUploads.set(uploadId, {
      filePath,
      originalName: String(fileName).slice(0, 120),
      mimeType: String(mimeType).slice(0, 80),
      expectedBytes,
      receivedBytes: 0,
      createdAt: Date.now(),
    });

    res.json({ uploadId });
  });

  app.post(
    '/api/upload/chunk',
    express.raw({ type: 'application/octet-stream', limit: '10mb' }),
    (req, res) => {
      const uploadId = String(req.query.uploadId || '');
      const offset = Number(req.query.offset);
      if (!UUID_REGEX.test(uploadId)) {
        res.status(400).json({ error: 'Identificador de envio inválido.' });
        return;
      }
      const pending = pendingChunkUploads.get(uploadId);
      if (!pending || !fs.existsSync(pending.filePath)) {
        res.status(404).json({ error: 'Sessão de envio não encontrada ou expirada.' });
        return;
      }
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (buf.byteLength === 0 || buf.byteLength > MAX_CHUNK_BYTES) {
        res.status(400).json({ error: 'Tamanho de bloco inválido.' });
        return;
      }
      if (!Number.isFinite(offset) || offset < 0 || offset + buf.byteLength > pending.expectedBytes + 1024) {
        res.status(400).json({ error: 'Offset de envio fora do limite esperado.' });
        return;
      }

      try {
        const fd = fs.openSync(pending.filePath, 'r+');
        try {
          fs.writeSync(fd, buf, 0, buf.byteLength, offset);
        } finally {
          fs.closeSync(fd);
        }
        pending.receivedBytes = Math.max(pending.receivedBytes, offset + buf.byteLength);
        res.json({ ok: true, receivedBytes: pending.receivedBytes });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Erro ao gravar bloco de áudio.',
        });
      }
    }
  );

  app.delete('/api/upload/:uploadId', (req, res) => {
    const uploadId = String(req.params.uploadId || '');
    if (UUID_REGEX.test(uploadId)) {
      const pending = pendingChunkUploads.get(uploadId);
      if (pending) {
        removeFileQuietly(pending.filePath);
        pendingChunkUploads.delete(uploadId);
      }
    }
    res.json({ ok: true });
  });

  app.post('/api/analyze-uploaded', async (req, res) => {
    const {
      uploadId,
      title = '',
      targetAudience = '',
      goalCta = '',
      tone = 'Consultivo e direto',
      desiredReels = 6,
      hintDurationSec = 0,
      sourceIsVideo = false,
    } = req.body ?? {};

    if (typeof uploadId !== 'string' || !UUID_REGEX.test(uploadId)) {
      res.status(400).json({ error: 'Identificador de envio inválido.' });
      return;
    }

    const pending = pendingChunkUploads.get(uploadId);
    if (!pending || !fs.existsSync(pending.filePath)) {
      res.status(404).json({ error: 'Arquivo enviado não encontrado. Tente enviar novamente.' });
      return;
    }
    pendingChunkUploads.delete(uploadId);

    const ext = path.extname(pending.originalName || pending.filePath).toLowerCase();
    const isVideo =
      !sourceIsVideo && (VIDEO_EXTENSIONS.has(ext) || pending.mimeType.startsWith('video/'));

    try {
      const clampedReels = Math.max(2, Math.min(10, Math.round(Number(desiredReels) || 6)));
      const result = await runMediaAnalysis({
        originalPath: pending.filePath,
        originalName: pending.originalName,
        mimeType: pending.mimeType,
        fileSize: fs.statSync(pending.filePath).size,
        isVideo,
        title: String(title).trim(),
        targetAudience: String(targetAudience).trim(),
        goalCta: String(goalCta).trim(),
        tone: String(tone).trim(),
        desiredReels: clampedReels,
        hintDurationSec: Number(hintDurationSec) || 0,
      });
      res.json({ result });
    } catch (error) {
      const mapped = mapGeminiError(error);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  app.post('/api/analyze-media', (req, res) => {
    upload.single('file')(req, res, async (uploadErr) => {
      if (uploadErr) {
        res.status(400).json({
          error:
            uploadErr instanceof Error
              ? uploadErr.message
              : 'Não foi possível receber o arquivo.',
        });
        return;
      }

      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'Selecione um arquivo de vídeo ou áudio.' });
        return;
      }

      const originalPath = safeResolveInUploadDir(file.filename);
      const ext = path.extname(file.originalname || file.filename).toLowerCase();
      const isVideo = VIDEO_EXTENSIONS.has(ext) || (file.mimetype || '').startsWith('video/');
      const clampedReels = Math.max(
        2,
        Math.min(10, Math.round(Number(req.body?.desiredReels) || 6))
      );

      try {
        const result = await runMediaAnalysis({
          originalPath,
          originalName: file.originalname || file.filename,
          mimeType: file.mimetype || (isVideo ? 'video/mp4' : 'audio/mp3'),
          fileSize: file.size,
          isVideo,
          title: String(req.body?.title || '').trim(),
          targetAudience: String(req.body?.targetAudience || '').trim(),
          goalCta: String(req.body?.goalCta || '').trim(),
          tone: String(req.body?.tone || 'Consultivo e direto').trim(),
          desiredReels: clampedReels,
        });
        res.json({ result });
      } catch (error) {
        const mapped = mapGeminiError(error);
        res.status(mapped.status).json({ error: mapped.message });
      }
    });
  });

  app.post('/api/regenerate-caption', async (req, res) => {
    try {
      const { title, hookText, transcriptSnippet, objective, tone, goalCta } = req.body ?? {};
      if (!title && !transcriptSnippet) {
        res.status(400).json({ error: 'Informações insuficientes para reescrever a legenda.' });
        return;
      }

      const ai = createGeminiClient();
      const interaction = await ai.interactions.create({
        model: 'gemini-4-hydrogen',
        system_instruction:
          'Você é um copywriter sênior especialista em Reels de captação no Instagram em português do Brasil. Reescreva o gancho, a legenda e o CTA mantendo naturalidade, autoridade e foco em conversão sem usar emojis em excesso.',
        input: JSON.stringify({
          title: String(title || ''),
          hookText: String(hookText || ''),
          transcriptSnippet: String(transcriptSnippet || ''),
          objective: String(objective || 'captacao'),
          tone: String(tone || 'Consultivo e direto'),
          goalCta: String(goalCta || ''),
        }),
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              hookText: { type: 'string' },
              caption: { type: 'string' },
              ctaText: { type: 'string' },
              hashtags: { type: 'array', items: { type: 'string' } },
            },
            required: ['hookText', 'caption', 'ctaText', 'hashtags'],
          },
        },
      });

      const text = interaction.output_text?.trim();
      if (!text) {
        throw new Error('Sem resposta ao reescrever legenda.');
      }
      res.json({ result: JSON.parse(text) });
    } catch (error) {
      const mapped = mapGeminiError(error);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  app.post('/api/export-reel', async (req, res) => {
    const {
      sessionVideoId,
      startSec,
      endSec,
      framingMode = 'crop',
      panX = 0,
      fileName = 'reel',
    } = req.body ?? {};

    if (typeof sessionVideoId !== 'string' || !UUID_REGEX.test(sessionVideoId)) {
      res.status(400).json({ error: 'Identificador de vídeo da sessão inválido.' });
      return;
    }

    const stored = sessionMediaStore.get(sessionVideoId);
    if (!stored || !fs.existsSync(stored.filePath)) {
      res.status(404).json({
        error:
          'O vídeo original não está mais disponível no servidor. Reenvie o arquivo ou use a exportação direta no navegador.',
      });
      return;
    }

    const safeStart = Math.max(0, Number(startSec) || 0);
    const maxEnd = stored.durationSec > 0 ? stored.durationSec : safeStart + 120;
    const safeEnd = Math.min(maxEnd, Math.max(safeStart + 5, Number(endSec) || safeStart + 30));
    const clipDuration = Math.min(120, safeEnd - safeStart);
    const safePan = Math.max(-100, Math.min(100, Number(panX) || 0));
    const panRatio = ((safePan + 100) / 200).toFixed(4);

    let filterComplex = '';
    if (framingMode === 'blur') {
      filterComplex =
        '[0:v]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,boxblur=18:8[bg];' +
        '[0:v]scale=720:1280:force_original_aspect_ratio=decrease[fg];' +
        '[bg][fg]overlay=(W-w)/2:(H-h)/2,format=yuv420p[out]';
    } else if (framingMode === 'split') {
      filterComplex =
        `[0:v]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280:x='(iw-ow)*${panRatio}':y=0,boxblur=20:8,eq=brightness=-0.18[bg];` +
        `[0:v]scale=720:-2:force_original_aspect_ratio=decrease[fg];` +
        '[bg][fg]overlay=(W-w)/2:(H-h)/2-90,format=yuv420p[out]';
    } else {
      filterComplex =
        `[0:v]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280:x='(iw-ow)*${panRatio}':y='(ih-oh)/2',format=yuv420p[out]`;
    }

    const outPath = safeResolveInUploadDir(`${crypto.randomUUID()}.mp4`);
    const safeSlug = String(fileName)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'reel';

    try {
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-ss',
          String(safeStart),
          '-t',
          String(clipDuration),
          '-i',
          stored.filePath,
          '-filter_complex',
          filterComplex,
          '-map',
          '[out]',
          '-map',
          '0:a?',
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '24',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          '-movflags',
          '+faststart',
          outPath,
        ],
        { timeout: 4 * 60 * 1000 }
      );

      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Disposition', `attachment; filename="${safeSlug}-9x16.mp4"`);
      const stream = fs.createReadStream(outPath);
      stream.on('close', () => removeFileQuietly(outPath));
      stream.on('error', () => {
        removeFileQuietly(outPath);
        if (!res.headersSent) {
          res.status(500).json({ error: 'Erro ao transmitir o vídeo exportado.' });
        }
      });
      stream.pipe(res);
    } catch (error) {
      removeFileQuietly(outPath);
      res.status(500).json({
        error:
          error instanceof Error
            ? `Falha ao cortar o Reel com ffmpeg: ${error.message}`
            : 'Falha ao cortar o Reel em MP4.',
      });
    }
  });

  if (isProd) {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CorteLab server running on http://localhost:${PORT}`);
  });
}

main().catch((err) => {
  console.error('Failed to start CorteLab server:', err);
  process.exit(1);
});
