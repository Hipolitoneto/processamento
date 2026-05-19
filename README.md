# Cluster Distribuído de Processamento de Excel

Cluster baseado no padrão **Publisher/Subscriber** para processar arquivos Excel pesados em paralelo, usando **Node.js + TypeScript + BullMQ + Redis**.

```
+----------------------+        +----------------+        +----------------------+
|  Master (Ubuntu)     |        |  Redis (Master)|        |  Worker (Windows)    |
|  - Lê data.xlsx      |  push  |  - Broker      |  pull  |  - Concurrency N     |
|    em STREAM         | -----> |  - BullMQ      | -----> |  - Processa lotes    |
|  - Faz batch (500)   |        |    excel-      |        |  - Retries c/ backoff|
|  - Publica jobs      |        |    processing- |        |                      |
|                      |        |    queue       |        +----------------------+
|                      |        |                |        +----------------------+
|                      |        |                |  pull  |  Worker (Windows #2) |
|                      |        |                | -----> |  - Concurrency N     |
+----------------------+        +----------------+        +----------------------+
```

---

## 1. Estrutura do Projeto

```
.
├── .env.example              # Exemplo de variáveis (copie para .env)
├── package.json
├── tsconfig.json
├── README.md
└── src/
    ├── config/
    │   └── env.ts            # Loader + validação de env vars
    ├── queue/
    │   ├── connection.ts     # Opções de conexão Redis (compartilhado)
    │   └── types.ts          # Payload/Result/Constantes do job
    ├── utils/
    │   └── logger.ts         # Logger estruturado mínimo
    ├── master/
    │   ├── excelStreamReader.ts   # Streaming do .xlsx via exceljs
    │   └── index.ts               # Publisher (Master)
    └── worker/
        ├── processor.ts      # Handler de cada job (lote de linhas)
        └── index.ts          # Subscriber (Worker)
```

---

## 2. Pré-requisitos

- **Node.js 20+** em todas as máquinas (Master e Workers).
- **Redis 6+** no Master Node (Ubuntu).
- **Rede**: Workers precisam conseguir alcançar `tcp://<IP_DO_MASTER>:6379`. Libere a porta no firewall do Ubuntu (`ufw allow 6379/tcp`) e edite `redis.conf` para:
  ```
  bind 0.0.0.0
  protected-mode no             # somente atrás de firewall confiável!
  requirepass <senha-forte>     # OBRIGATÓRIO em produção
  ```

> **Segurança**: nunca exponha o Redis sem `requirepass` em uma rede em que máquinas não confiáveis possam alcançá-lo.

---

## 3. Instalação

Em **todas** as máquinas (Master e Workers):

```bash
git clone <repo> processamento
cd processamento
npm install
npm run build
cp .env.example .env
```

Edite o `.env` conforme a função da máquina (veja seção seguinte).

---

## 4. Configuração do `.env`

### Master Node (Ubuntu)

```env
REDIS_HOST=127.0.0.1
REDIS_PORT=6379
REDIS_PASSWORD=<senha-forte>
QUEUE_NAME=excel-processing-queue
BATCH_SIZE=500
EXCEL_FILE_PATH=./data.xlsx
```

### Worker Node (Windows 1)

```env
REDIS_HOST=192.168.0.10        # IP do Master na LAN
REDIS_PORT=6379
REDIS_PASSWORD=<mesma-senha-do-master>
QUEUE_NAME=excel-processing-queue
WORKER_CONCURRENCY=8           # ajuste conforme núcleos do Ryzen
WORKER_NAME=worker-windows-01
SIMULATED_WORK_MS=150
JOB_ATTEMPTS=5
JOB_BACKOFF_MS=2000
```

### Worker Node (Windows 2)

Idem ao anterior, apenas mudando `WORKER_NAME=worker-windows-02`.

---

## 5. Como rodar

### Master (Ubuntu)

```bash
npm run start:master
# ou em dev:
npm run dev:master
```

Saída esperada:

```
[2026-05-19T12:00:00.000Z] [INFO] [master] Inicializando Master Node {...}
[2026-05-19T12:00:00.123Z] [INFO] [master] Redis conectado (PONG).
[2026-05-19T12:00:01.450Z] [INFO] [master] Lote enfileirado { batchIndex: 1, rowsInBatch: 500, ... }
[2026-05-19T12:00:02.780Z] [INFO] [master] Lote enfileirado { batchIndex: 2, rowsInBatch: 500, ... }
...
[2026-05-19T12:00:15.910Z] [INFO] [master] Despacho concluído com sucesso. { totalRows: 50000, totalBatches: 100, durationMs: 15910 }
```

O Master encerra automaticamente após despachar todos os lotes.

### Workers (Windows)

Em cada máquina Windows, abra um PowerShell e rode:

```powershell
npm run start:worker
```

> **Dica de paralelismo**: para extrair o máximo de uma Ryzen multi-core em cargas
> CPU-bound, rode **múltiplas instâncias** do Worker (uma por núcleo) usando PM2
> ou abrindo várias janelas do terminal. A `WORKER_CONCURRENCY` controla o paralelismo
> _dentro_ de um processo Node (ideal para cargas I/O-bound).

---

## 6. Pontos arquiteturais relevantes

### 6.1 Streaming do Excel (Master)
- Utilizamos `ExcelJS.stream.xlsx.WorkbookReader`, que faz parse incremental do `.xlsx`.
- Memória usada ≈ tamanho de **um único lote** (~`BATCH_SIZE` linhas em buffer).
- A primeira linha é tratada como **cabeçalho** e usada como chave dos objetos.
- Linhas totalmente vazias são descartadas automaticamente.

### 6.2 Jobs idempotentes
- Cada job recebe um `jobId` determinístico (`batch-<arquivo>-<n>`), permitindo
  que reexecuções não dupliquem trabalho — o BullMQ ignora jobs com `jobId` já existente.

### 6.3 Retries com backoff exponencial
- Configurados via `JOB_ATTEMPTS` e `JOB_BACKOFF_MS`.
- O Worker faz log diferenciando "falhou e vai retentar" de "falhou definitivamente".

### 6.4 Shutdown gracioso
- Tanto Master quanto Worker registram handlers para `SIGINT` / `SIGTERM` /
  `uncaughtException` / `unhandledRejection`, garantindo que conexões com o
  Redis fechem antes do processo morrer e que jobs em execução no Worker
  terminem antes do close.

### 6.5 Observabilidade
- Logs estruturados em JSON ajudam na ingestão por agregadores (Loki, ELK).
- Os jobs gravam progresso (`updateProgress`) que pode ser lido por dashboards
  como **bull-board** ou **Taskforce**.

---

## 7. Próximos passos sugeridos

1. **Dashboard**: integrar `@bull-board/express` para ver fila/jobs em tempo real.
2. **Persistência do resultado**: gravar `ExcelBatchJobResult` em Postgres/Mongo.
3. **Sandboxed processors**: usar o pattern `Worker(queueName, path-to-file)` do
   BullMQ para executar cada job em um child process — ganho real de núcleo em
   cargas CPU-bound puras (parsing, criptografia, compressão).
4. **Idempotência da linha**: enviar um hash da linha junto ao job para detectar
   reprocessamentos indesejados na camada de destino.
5. **Rate limit**: usar `limiter` do BullMQ para controlar throughput em integrações
   externas (APIs com cota).
