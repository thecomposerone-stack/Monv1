export type LogLevel = 'INFO' | 'WARN' | 'ERROR';

export interface LogSink {
  writeLog(entry: {
    timestampUtc: number;
    level: LogLevel;
    module: string;
    message: string;
    detailsJson: string | null;
  }): void;
}

export class EngineLogger {
  private sink: LogSink | null = null;

  public attachSink(sink: LogSink): void {
    this.sink = sink;
  }

  public info(module: string, message: string, details?: Record<string, unknown>): void {
    this.log('INFO', module, message, details);
  }

  public warn(module: string, message: string, details?: Record<string, unknown>): void {
    this.log('WARN', module, message, details);
  }

  public error(module: string, message: string, details?: Record<string, unknown>): void {
    this.log('ERROR', module, message, details);
  }

  private log(
    level: LogLevel,
    module: string,
    message: string,
    details?: Record<string, unknown>
  ): void {
    const timestampUtc = Date.now();
    const detailsJson = details ? JSON.stringify(details) : null;
    const prefix = `[${new Date(timestampUtc).toISOString()}] [${level}] [${module}]`;
    if (level === 'ERROR') {
      console.error(`${prefix} ${message}`, detailsJson ?? '');
    } else if (level === 'WARN') {
      console.warn(`${prefix} ${message}`, detailsJson ?? '');
    } else {
      console.log(`${prefix} ${message}`);
    }
    if (this.sink) {
      try {
        this.sink.writeLog({
          timestampUtc,
          level,
          module,
          message,
          detailsJson,
        });
      } catch {
        // Never crash engine due to log sink failure
      }
    }
  }
}

export const logger = new EngineLogger();
