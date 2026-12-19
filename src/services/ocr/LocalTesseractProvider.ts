import type { Worker } from 'tesseract.js';
import { GAME_LANGUAGES, type GameLanguageCode } from '../../types/poe2';
import type { OcrProvider, ScanRawResult } from './OcrProvider';

/**
 * LocalTesseractProvider — 100% client-side WASM OCR via tesseract.js.
 *
 * Optimizations for real-time PoE 2 console TV scanning:
 * - Pre-warms the WASM worker on mount so the first scan starts immediately.
 * - Uses PSM.SINGLE_BLOCK (6) on cropped tooltip header strips (3-4x faster & much cleaner
 *   than SPARSE_TEXT on noisy TV screens).
 * - Dynamically loads only English + the user's selected console game language.
 */
export class LocalTesseractProvider implements OcrProvider {
  public readonly name = 'LocalTesseractProvider (WASM)';
  private workerPromise: Promise<Worker> | null = null;
  private activeGameLang: GameLanguageCode;
  private onProgress?: (status: string, progress: number) => void;

  constructor(
    gameLang: GameLanguageCode = 'pt-BR',
    onProgress?: (status: string, progress: number) => void
  ) {
    this.activeGameLang = gameLang;
    this.onProgress = onProgress;
  }

  public preload(): void {
    void this.getWorker().catch(() => {
      // Errors will be surfaced on actual scan attempt
    });
  }

  public async setLanguage(gameLang: GameLanguageCode): Promise<void> {
    if (this.activeGameLang === gameLang) return;
    this.activeGameLang = gameLang;
    await this.terminate();
    this.preload();
  }

  private getTesseractLang(): string {
    const found = GAME_LANGUAGES.find((l) => l.code === this.activeGameLang);
    return found?.tesseractLang ?? 'eng';
  }

  private async getWorker(): Promise<Worker> {
    if (!this.workerPromise) {
      const lang = this.getTesseractLang();
      this.workerPromise = (async () => {
        const { createWorker, PSM } = await import('tesseract.js');
        // Use Tesseract 4.0.0_fast quantized LSTM models (3-4x faster on mobile ARM WASM,
        // ~3x smaller download) + disable double-pass auto-inversion since our preprocessor
        // ALWAYS produces black ink on pure white paper!
        const worker = await createWorker(lang, 1, {
          langPath: 'https://tessdata.projectnaptha.com/4.0.0_fast',
          logger: (msg) => {
            if (this.onProgress && typeof msg.progress === 'number') {
              this.onProgress(msg.status ?? 'processing', msg.progress);
            }
          },
        });
        await worker.setParameters({
          tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
          tessedit_do_invert: '0',
        });
        return worker;
      })();
    }
    return this.workerPromise;
  }

  private async imageDataToBlob(imageData: ImageData): Promise<Blob> {
    const canvas = document.createElement('canvas');
    canvas.width = imageData.width;
    canvas.height = imageData.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D canvas context unavailable for OCR conversion.');
    }
    ctx.putImageData(imageData, 0, 0);
    return new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to encode image for local OCR.'));
      }, 'image/png');
    });
  }

  public async scan(imageData: ImageData | Blob): Promise<ScanRawResult> {
    const startedAt = performance.now();
    const worker = await this.getWorker();
    const inputBlob =
      imageData instanceof Blob ? imageData : await this.imageDataToBlob(imageData);

    const { data } = await worker.recognize(inputBlob);
    const rawText = (data.text ?? '').trim();
    const lines = rawText
      .split(/\r?\n/)
      .map((line) => line.replace(/[|[\]{}_~`•·=+<>\\]+/g, ' ').replace(/\s+/g, ' ').trim())
      .filter((line) => line.length >= 2);

    return {
      text: rawText,
      lines,
      confidence: typeof data.confidence === 'number' ? data.confidence : 0,
      durationMs: Math.round(performance.now() - startedAt),
      provider: this.name,
    };
  }

  public async terminate(): Promise<void> {
    if (!this.workerPromise) return;
    try {
      const worker = await this.workerPromise;
      await worker.terminate();
    } finally {
      this.workerPromise = null;
    }
  }
}
