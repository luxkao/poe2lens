import type { Worker } from 'tesseract.js';
import { GAME_LANGUAGES, type GameLanguageCode } from '../../types/poe2';
import type { OcrProvider, ScanRawResult } from './OcrProvider';

/**
 * LocalTesseractProvider — 100% client-side WASM OCR via tesseract.js.
 *
 * Dynamically loads only English + the user's selected console game language
 * (e.g. por+eng, spa+eng, deu+eng, fra+eng, rus+eng, jpn+eng) to stay fast on mobile.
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

  public async setLanguage(gameLang: GameLanguageCode): Promise<void> {
    if (this.activeGameLang === gameLang) return;
    this.activeGameLang = gameLang;
    await this.terminate();
  }

  private getTesseractLangs(): string[] {
    const found = GAME_LANGUAGES.find((l) => l.code === this.activeGameLang);
    if (!found || found.tesseractLang === 'eng') return ['eng'];
    return [found.tesseractLang, 'eng'];
  }

  private async getWorker(): Promise<Worker> {
    if (!this.workerPromise) {
      const langs = this.getTesseractLangs();
      this.workerPromise = (async () => {
        const { createWorker, PSM } = await import('tesseract.js');
        const worker = await createWorker(langs, 1, {
          logger: (msg) => {
            if (this.onProgress && typeof msg.progress === 'number') {
              this.onProgress(msg.status ?? 'processing', msg.progress);
            }
          },
        });
        await worker.setParameters({
          tessedit_pageseg_mode: PSM.SPARSE_TEXT,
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
      .map((line) => line.replace(/[|[\]{}_~`•·]+/g, ' ').replace(/\s+/g, ' ').trim())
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
