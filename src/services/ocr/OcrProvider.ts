export interface ScanRawResult {
  text: string;
  lines: string[];
  confidence: number;
  durationMs: number;
  provider: string;
}

export interface OcrProvider {
  name: string;
  scan(imageData: ImageData | Blob): Promise<ScanRawResult>;
  terminate?(): Promise<void>;
}
