import { Worker, type Job } from 'bullmq';
import { queueConfig, redisConfig, workerConfig } from '../config/env';
import { redisConnection } from '../queue/connection';
import type { ExcelBatchJobPayload, ExcelBatchJobResult } from '../queue/types';
import { createLogger } from '../utils/logger';
import { processExcelBatch } from './processor';

const logger = createLogger(`worker:${workerConfig.name}`);

/**
 * Ponto de entrada do WORKER NODE.
 *
 * Responsabilidades:
 *  1. Conectar-se ao Redis remoto (Master Node) usando variáveis de ambiente.
 *  2. Escutar a fila `excel-processing-queue` com concorrência configurável,
 *     aproveitando múltiplos núcleos da CPU.
 *  3. Executar o handler de processamento com tratamento de erros,
 *     retries com backoff exponencial e logs estruturados.
 *  4. Encerrar graciosamente em SIGINT/SIGTERM, finalizando jobs em
 *     andamento antes de fechar.
 *
 * Observação sobre paralelismo real:
 *  - A opção `concurrency` faz múltiplos jobs serem retirados da fila
 *    simultaneamente dentro do MESMO processo Node. Como o Node é single-
 *    threaded, isso só explora múltiplos núcleos quando o trabalho é
 *    I/O-bound (DB, HTTP, FS) — o que é o caso típico de pipelines como este.
 *  - Para cargas CPU-bound puras, rode múltiplas instâncias deste Worker
 *    (uma por núcleo) — por exemplo via PM2 cluster mode — mantendo a
 *    mesma `concurrency` por instância.
 */
function bootstrap(): void {
  logger.info('Inicializando Worker Node', {
    name: workerConfig.name,
    concurrency: workerConfig.concurrency,
    redis: { host: redisConfig.host, port: redisConfig.port, db: redisConfig.db },
    queue: queueConfig.name,
    simulatedWorkMs: workerConfig.simulatedWorkMs,
  });

  const worker = new Worker<ExcelBatchJobPayload, ExcelBatchJobResult>(
    queueConfig.name,
    async (job: Job<ExcelBatchJobPayload>) => processExcelBatch(job),
    {
      connection: redisConnection,
      concurrency: workerConfig.concurrency,
      name: workerConfig.name,
      autorun: true,
      removeOnComplete: { count: queueConfig.keepCompleted },
      removeOnFail: { count: queueConfig.keepFailed },
    },
  );

  attachWorkerEvents(worker);
  registerShutdown(worker);
}

function attachWorkerEvents(worker: Worker<ExcelBatchJobPayload, ExcelBatchJobResult>): void {
  worker.on('ready', () => {
    logger.info('Worker conectado ao Redis e pronto para consumir jobs.');
  });

  worker.on('active', (job) => {
    logger.debug('Job ativo', { jobId: job.id, batchIndex: job.data.batchIndex });
  });

  worker.on('completed', (job, result) => {
    logger.info('Job finalizado', {
      jobId: job.id,
      batchIndex: job.data.batchIndex,
      rowsProcessed: result?.rowsProcessed,
      durationMs: result?.durationMs,
    });
  });

  worker.on('failed', (job, err) => {
    if (!job) {
      logger.error('Job desconhecido falhou (job ausente no evento)', err);
      return;
    }

    const remainingAttempts = (job.opts.attempts ?? 1) - job.attemptsMade;
    const level = remainingAttempts > 0 ? 'warn' : 'error';
    const meta = {
      jobId: job.id,
      batchIndex: job.data?.batchIndex,
      attemptsMade: job.attemptsMade,
      remainingAttempts,
      reason: err.message,
    };

    if (level === 'warn') {
      logger.warn('Job falhou — será re-tentado pelo BullMQ', meta);
    } else {
      logger.error('Job falhou definitivamente (atingiu o limite de tentativas)', meta);
    }
  });

  worker.on('stalled', (jobId) => {
    logger.warn('Job marcado como stalled (será reagendado)', { jobId });
  });

  worker.on('error', (err) => {
    logger.error('Erro fatal no Worker', err);
  });
}

/**
 * Garante encerramento gracioso: o `worker.close()` espera os jobs
 * em execução finalizarem antes de fechar a conexão com o Redis.
 */
function registerShutdown(worker: Worker<ExcelBatchJobPayload, ExcelBatchJobResult>): void {
  let shuttingDown = false;

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;

    logger.warn('Sinal recebido — encerrando Worker graciosamente.', { signal });
    try {
      await worker.close();
      logger.info('Worker encerrado.');
      process.exit(0);
    } catch (err) {
      logger.error('Falha ao encerrar Worker', err);
      process.exit(1);
    }
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  process.on('uncaughtException', (err) => {
    logger.error('uncaughtException', err);
    void shutdown('uncaughtException');
  });
  process.on('unhandledRejection', (reason) => {
    logger.error('unhandledRejection', reason);
    void shutdown('unhandledRejection');
  });
}

bootstrap();
