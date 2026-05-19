import type { Job } from 'bullmq';
import type { ExcelBatchJobPayload, ExcelBatchJobResult } from '../queue/types';
import { workerConfig } from '../config/env';
import { createLogger } from '../utils/logger';

const logger = createLogger(`worker:${workerConfig.name}`);

/**
 * Handler de cada job vindo da fila `excel-processing-queue`.
 *
 * Em produção é aqui que entraria a regra de negócio real:
 *  - persistência em banco
 *  - chamada de APIs externas
 *  - validações
 *  - geração de relatórios
 *
 * Para simular processamento pesado utilizamos:
 *  - um delay artificial (`SIMULATED_WORK_MS`)
 *  - um pequeno trabalho síncrono de soma para evitar que o V8
 *    otimize o loop a ponto de tornar o teste irrealista.
 */
export async function processExcelBatch(
  job: Job<ExcelBatchJobPayload>,
): Promise<ExcelBatchJobResult> {
  const startedAt = Date.now();
  const { batchIndex, rowsCount, rowRange, sourceFile } = job.data;

  logger.info('Iniciando processamento de lote', {
    jobId: job.id,
    attempt: job.attemptsMade + 1,
    batchIndex,
    rowsCount,
    rowRange,
    sourceFile,
  });

  await job.updateProgress(0);

  const checkpoints = Math.max(1, Math.floor(rowsCount / 10));
  let processedRows = 0;

  for (const row of job.data.rows) {
    simulateHeavyComputation(row);

    processedRows += 1;

    if (processedRows % checkpoints === 0) {
      const percentage = Math.min(100, Math.floor((processedRows / rowsCount) * 100));
      await job.updateProgress(percentage);
    }
  }

  if (workerConfig.simulatedWorkMs > 0) {
    await sleep(workerConfig.simulatedWorkMs);
  }

  await job.updateProgress(100);

  const result: ExcelBatchJobResult = {
    batchIndex,
    rowsProcessed: processedRows,
    processedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    workerName: workerConfig.name,
  };

  logger.info('Lote processado com sucesso', { jobId: job.id, ...result });

  return result;
}

/**
 * Pequena carga síncrona apenas para representar "trabalho real" durante
 * a simulação. Substitua por sua lógica de negócio quando integrar.
 */
function simulateHeavyComputation(row: unknown): void {
  let acc = 0;
  const serialized = JSON.stringify(row);
  for (let i = 0; i < serialized.length; i += 1) {
    acc += serialized.charCodeAt(i);
  }
  if (acc < 0) {
    throw new Error('unreachable');
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
