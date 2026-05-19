/**
 * Estrutura de uma linha do Excel após o parse.
 * O Master serializa cada linha como um objeto `coluna -> valor`, com base
 * no header (primeira linha) detectado durante o stream.
 */
export type ExcelRow = Record<string, unknown>;

/**
 * Payload enviado pelo Master para a fila do Redis.
 * Cada job representa um LOTE de linhas (batch) já parseadas.
 */
export interface ExcelBatchJobPayload {
  /** Identificador sequencial do lote (1-based). */
  batchIndex: number;
  /** Quantidade de linhas contidas no lote. */
  rowsCount: number;
  /** Faixa de linhas do arquivo original (inclusivo). */
  rowRange: { start: number; end: number };
  /** Linhas serializadas para processamento. */
  rows: ExcelRow[];
  /** Nome do arquivo de origem (apenas para rastreabilidade nas logs). */
  sourceFile: string;
}

/**
 * Resultado opcional devolvido pelo Worker para a fila (consultável via
 * eventos do BullMQ / pelo Master / por um dashboard de monitoramento).
 */
export interface ExcelBatchJobResult {
  batchIndex: number;
  rowsProcessed: number;
  processedAt: string;
  durationMs: number;
  workerName: string;
}

/** Nome canônico do job único existente nesta fila. */
export const EXCEL_BATCH_JOB_NAME = 'process-excel-batch' as const;
