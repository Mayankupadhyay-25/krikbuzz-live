import http from 'node:http';
import { closePool } from './config/database.js';
import { env } from './config/env.js';
import app from './app.js';
import { createCommentaryService } from './services/commentary.service.js';
import { createSimulatorScheduler } from './simulator/scheduler.js';
import { createWebSocketServer } from './websocket/wsServer.js';

const server = http.createServer(app);
const wsServer = createWebSocketServer({ httpServer: server });
const commentaryService = createCommentaryService();
const simulatorScheduler = createSimulatorScheduler({
  matchId: 'demo',
  intervalMs: env.SIMULATOR_INTERVAL_MS,
});

let isShuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  console.log(`Received ${signal}; shutting down gracefully...`);

  await simulatorScheduler.stop();
  await commentaryService.stop();
  await wsServer.close();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  await closePool().catch(() => undefined);
  process.exit(0);
}

process.once('SIGINT', () => {
  void shutdown('SIGINT');
});

process.once('SIGTERM', () => {
  void shutdown('SIGTERM');
});

server.on('error', (error: NodeJS.ErrnoException) => {
  console.error(`Failed to start server on port ${env.PORT}:`, error.message);
  void Promise.all([
    simulatorScheduler.stop(),
    commentaryService.stop(),
    wsServer.close(),
  ]).finally(() => {
    process.exit(1);
  });
});

server.listen(env.PORT, () => {
  console.log(`Krikbuzz Live backend listening at http://localhost:${env.PORT}`);
  commentaryService.start();
  simulatorScheduler.start();
});
