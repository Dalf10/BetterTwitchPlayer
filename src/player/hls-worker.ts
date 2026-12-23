declare const __BTP_HLS_WORKER__: string;

// Keep one URL per document so hls.js can share its worker across sessions.
let workerUrl: string | undefined;

export function getHlsWorkerPath(): string | undefined {
  if (typeof __BTP_HLS_WORKER__ === 'undefined' || typeof Worker === 'undefined') {
    return undefined;
  }
  return workerUrl ??= URL.createObjectURL(
    new Blob([__BTP_HLS_WORKER__], { type: 'text/javascript' })
  );
}
