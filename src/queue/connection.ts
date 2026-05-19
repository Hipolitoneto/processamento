import type { ConnectionOptions } from 'bullmq';
import { redisConfig } from '../config/env';

/**
 * Opções de conexão Redis reaproveitadas tanto pela `Queue` (Master)
 * quanto pelo `Worker` (Worker Nodes).
 *
 * `maxRetriesPerRequest` precisa ser `null` para o BullMQ funcionar
 * corretamente com bloqueio (blocking) de comandos nos workers.
 */
export const redisConnection: ConnectionOptions = {
  host: redisConfig.host,
  port: redisConfig.port,
  password: redisConfig.password,
  db: redisConfig.db,
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
  ...(redisConfig.tls ? { tls: {} } : {}),
};
