import * as path from 'path';
import { Queue } from 'bullmq';
import { masterConfig, queueConfig, redisConfig } from '../config/env';
import { redisConnection } from '../queue/connection';
import {
  EXCEL_BATCH_JOB_NAME,
  type ExcelBatchJobPayload,
  type ExcelRow,
} from '../queue/types';
import { createLogger } from '../utils/logger';
import { streamExcelRows } from './excelStreamReader';

const logger = createLogger('master');

/**
 * Ponto de entrada do MASTER NODE.
 *
 * Responsabilidades:
 *  1. Conectar-se ao Redis local (broker).
 *  2. Abrir o arquivo Excel em modo stream (memória constante).
 *  3. Agrupar linhas em lotes (`BATCH_SIZE`) e despachá-las como jobs
 *     da fila `excel-processing-queue`.
 *  4. Registrar progresso e encerrar graciosamente quando finalizar.
 *
 * Observação: o Master atua estritamente como PUBLISHER no padrão
 * Publisher/Subscriber. A observação dos jobs (sucesso/falha) é
 * responsabilidade dos Worker Nodes e/ou de um dashboard externo.
 */
async function main(): Promise<void> {
  logger.info('Inicializando Master Node', {
    redis: { host: redisConfig.host, port: redisConfig.port, db: redisConfig.db },
    queue: queueConfig.name,
    batchSize: queueConfig.batchSize,
    excelFile: masterConfig.excelFilePath,
  });

  const queue = new Queue<ExcelBatchJobPayload>(queueConfig.name, {
    connection: redisConnection,
    defaultJobOptions: {
      attempts: queueConfig.attempts,
      backoff: {
        type: 'exponential',
        delay: queueConfig.backoffMs,
      },
      removeOnComplete: { count: queueConfig.keepCompleted },
      removeOnFail: { count: queueConfig.keepFailed },
    },
  });

  const shutdown = createShutdownHandler(async () => {
    logger.warn('Encerrando Master Node — fechando conexão com Redis...');
    await queue.close();
    logger.info('Recursos do Master Node liberados.');
  });

  try {
    await ensureRedisReachable(queue);

    const stats = await enqueueExcelInBatches({
      queue,
      filePath: masterConfig.excelFilePath,
      sheetName: masterConfig.excelSheetName,
      batchSize: queueConfig.batchSize,
    });

    logger.info('Despacho concluído com sucesso.', stats);
  } catch (error) {
    logger.error('Falha durante o despacho de jobs.', error);
    process.exitCode = 1;
  } finally {
    await shutdown();
  }
}

interface EnqueueArgs {
  queue: Queue<ExcelBatchJobPayload>;
  filePath: string;
  sheetName?: string;
  batchSize: number;
}

interface EnqueueStats {
  totalRows: number;
  totalBatches: number;
  durationMs: number;
}

/**
 * Lê o arquivo Excel em stream e despacha lotes na fila do BullMQ.
 *
 * O acúmulo em memória nunca ultrapassa `batchSize` linhas, o que mantém
 * o consumo de RAM previsível mesmo para arquivos gigantes.
 */
async function enqueueExcelInBatches(args: EnqueueArgs): Promise<EnqueueStats> {
  const { queue, filePath, sheetName, batchSize } = args;
  const startedAt = Date.now();
  const sourceFile = path.basename(filePath);

  let buffer: ExcelRow[] = [];
  let totalRows = 0;
  let batchIndex = 0;
  let batchStartRow = 1;

  const flush = async (): Promise<void> => {
    if (buffer.length === 0) return;

    batchIndex += 1;
    const payload: ExcelBatchJobPayload = {
      batchIndex,
      rowsCount: buffer.length,
      rowRange: { start: batchStartRow, end: batchStartRow + buffer.length - 1 },
      rows: buffer,
      sourceFile,
    };

    await queue.add(EXCEL_BATCH_JOB_NAME, payload, {
      jobId: `batch-${sourceFile}-${batchIndex}`,
    });

    logger.info('Lote enfileirado', {
      batchIndex,
      rowsInBatch: buffer.length,
      rowRange: payload.rowRange,
      totalRowsEnqueued: totalRows,
    });

    batchStartRow += buffer.length;
    buffer = [];
  };

  for await (const row of streamExcelRows({ filePath, sheetName })) {
    buffer.push(row);
    totalRows += 1;

    if (buffer.length >= batchSize) {
      await flush();
    }
  }

  await flush();

  return {
    totalRows,
    totalBatches: batchIndex,
    durationMs: Date.now() - startedAt,
  };
}

/**
 * Garante que o broker está acessível antes de iniciar a leitura do
 * arquivo. Falhar rápido evita parsear gigabytes para só então
 * descobrir que o Redis está indisponível.
 */
async function ensureRedisReachable(queue: Queue): Promise<void> {
  const client = await queue.client;
  const pong = await client.ping();
  if (pong !== 'PONG') {
    throw new Error(`Resposta inesperada do Redis ao PING: ${pong}`);
  }
  logger.info('Redis conectado (PONG).');
}

/**
 * Centraliza o tratamento de SIGINT/SIGTERM/uncaughtException para que
 * o processo nunca encerre deixando conexões pendentes com o Redis.
 */
function createShutdownHandler(handler: () => Promise<void>): () => Promise<void> {
  let executed = false;
  const run = async (): Promise<void> => {
    if (executed) return;
    executed = true;
    try {
      await handler();
    } catch (err) {
      logger.error('Erro durante shutdown', err);
    }
  };

  process.once('SIGINT', () => void run().then(() => process.exit(process.exitCode ?? 0)));
  process.once('SIGTERM', () => void run().then(() => process.exit(process.exitCode ?? 0)));
  process.once('uncaughtException', (err) => {
    logger.error('uncaughtException', err);
    void run().then(() => process.exit(1));
  });
  process.once('unhandledRejection', (reason) => {
    logger.error('unhandledRejection', reason);
    void run().then(() => process.exit(1));
  });

  return run;
}

void main();
