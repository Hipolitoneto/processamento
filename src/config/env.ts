import * as path from 'path';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

/**
 * Lê uma variável de ambiente obrigatória. Lança erro caso esteja ausente
 * ou vazia, evitando que serviços subam com configuração inválida.
 */
function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') {
    throw new Error(`Variável de ambiente obrigatória ausente: ${name}`);
  }
  return value;
}

function optionalEnv(name: string, fallback: string): string {
  const value = process.env[name];
  return value === undefined || value.trim() === '' ? fallback : value;
}

function parseInteger(value: string, name: string): number {
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed)) {
    throw new Error(`Variável de ambiente "${name}" deve ser um inteiro válido. Recebido: "${value}"`);
  }
  return parsed;
}

function parseBoolean(value: string): boolean {
  return ['1', 'true', 'yes', 'y'].includes(value.toLowerCase());
}

export interface RedisConfig {
  host: string;
  port: number;
  password?: string;
  db: number;
  tls: boolean;
}

export interface QueueConfig {
  name: string;
  batchSize: number;
  attempts: number;
  backoffMs: number;
  keepCompleted: number;
  keepFailed: number;
}

export interface MasterConfig {
  excelFilePath: string;
  excelSheetName?: string;
}

export interface WorkerConfig {
  concurrency: number;
  name: string;
  simulatedWorkMs: number;
}

export const redisConfig: RedisConfig = {
  host: optionalEnv('REDIS_HOST', '127.0.0.1'),
  port: parseInteger(optionalEnv('REDIS_PORT', '6379'), 'REDIS_PORT'),
  password: process.env.REDIS_PASSWORD?.trim() ? process.env.REDIS_PASSWORD : undefined,
  db: parseInteger(optionalEnv('REDIS_DB', '0'), 'REDIS_DB'),
  tls: parseBoolean(optionalEnv('REDIS_TLS', 'false')),
};

export const queueConfig: QueueConfig = {
  name: optionalEnv('QUEUE_NAME', 'excel-processing-queue'),
  batchSize: parseInteger(optionalEnv('BATCH_SIZE', '500'), 'BATCH_SIZE'),
  attempts: parseInteger(optionalEnv('JOB_ATTEMPTS', '5'), 'JOB_ATTEMPTS'),
  backoffMs: parseInteger(optionalEnv('JOB_BACKOFF_MS', '2000'), 'JOB_BACKOFF_MS'),
  keepCompleted: parseInteger(optionalEnv('KEEP_COMPLETED', '1000'), 'KEEP_COMPLETED'),
  keepFailed: parseInteger(optionalEnv('KEEP_FAILED', '5000'), 'KEEP_FAILED'),
};

export const masterConfig: MasterConfig = {
  excelFilePath: requireEnv('EXCEL_FILE_PATH'),
  excelSheetName: process.env.EXCEL_SHEET_NAME?.trim() || undefined,
};

export const workerConfig: WorkerConfig = {
  concurrency: parseInteger(optionalEnv('WORKER_CONCURRENCY', '4'), 'WORKER_CONCURRENCY'),
  name: optionalEnv('WORKER_NAME', `worker-${process.pid}`),
  simulatedWorkMs: parseInteger(optionalEnv('SIMULATED_WORK_MS', '150'), 'SIMULATED_WORK_MS'),
};
