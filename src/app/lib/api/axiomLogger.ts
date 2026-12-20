import 'server-only';
import { Logger } from 'next-axiom';

let sharedLogger: Logger | null = null;

/** 进程内共享 Axiom Logger：复用批量上报定时器，并在事件循环清空前冲刷缓冲。 */
export function getAxiomLogger(): Logger {
  if (!sharedLogger) {
    sharedLogger = new Logger();
    if (typeof process !== 'undefined' && typeof process.once === 'function') {
      const logger = sharedLogger;
      process.once('beforeExit', () => {
        void logger.flush().catch(() => {});
      });
    }
  }
  return sharedLogger;
}
