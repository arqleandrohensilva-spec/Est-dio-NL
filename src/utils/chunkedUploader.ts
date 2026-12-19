export interface UploadProgress {
  sentBytes: number;
  totalBytes: number;
  ratio: number; // 0..1
  label: string;
}

const CHUNK_SIZE_BYTES = 6 * 1024 * 1024; // 6 MB per chunk (safely below Cloud Run HTTP/1 32 MB limit)
const MAX_RETRIES_PER_CHUNK = 3;

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function uploadFileInChunks(
  file: File,
  onProgress?: (p: UploadProgress) => void
): Promise<{ uploadId: string; totalBytes: number }> {
  const initRes = await fetch('/api/upload/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      totalBytes: file.size,
    }),
  });
  const initData = await initRes.json().catch(() => ({}));
  if (!initRes.ok || !initData.uploadId) {
    throw new Error(initData.error || 'Não foi possível iniciar o envio do arquivo.');
  }

  const uploadId: string = initData.uploadId;
  const totalBytes = file.size;
  let offset = 0;

  try {
    while (offset < totalBytes) {
      const end = Math.min(totalBytes, offset + CHUNK_SIZE_BYTES);
      const chunk = file.slice(offset, end);

      let attempt = 0;
      let success = false;
      let lastError = 'Erro ao enviar parte do arquivo.';

      while (attempt < MAX_RETRIES_PER_CHUNK && !success) {
        attempt += 1;
        try {
          const chunkRes = await fetch(
            `/api/upload/chunk?uploadId=${encodeURIComponent(uploadId)}&offset=${offset}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/octet-stream' },
              body: chunk,
            }
          );
          if (!chunkRes.ok) {
            const errJson = await chunkRes.json().catch(() => ({}));
            throw new Error(errJson.error || `Falha HTTP ${chunkRes.status}`);
          }
          success = true;
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
          if (attempt < MAX_RETRIES_PER_CHUNK) {
            await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
          }
        }
      }

      if (!success) {
        throw new Error(`Falha durante o envio: ${lastError}`);
      }

      offset = end;
      const ratio = totalBytes > 0 ? offset / totalBytes : 1;
      onProgress?.({
        sentBytes: offset,
        totalBytes,
        ratio,
        label: `Enviando áudio compacto (${formatMb(offset)} / ${formatMb(totalBytes)})...`,
      });
    }

    return { uploadId, totalBytes };
  } catch (err) {
    // Best-effort cleanup of incomplete upload on server
    fetch(`/api/upload/${encodeURIComponent(uploadId)}`, { method: 'DELETE' }).catch(() => {});
    throw err;
  }
}
