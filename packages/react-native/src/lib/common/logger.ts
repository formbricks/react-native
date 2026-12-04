/* eslint-disable no-console -- Required for logging */
export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVELS: readonly LogLevel[] = ["error", "warn", "info", "debug"];

interface LoggerConfig {
  logLevel?: LogLevel;
}

export class Logger {
  private static instance: Logger | undefined;
  private logLevel: LogLevel = "error";

  static getInstance(): Logger {
    Logger.instance ??= new Logger();
    return Logger.instance;
  }

  configure(config: LoggerConfig): void {
    if (config.logLevel !== undefined) {
      this.logLevel = config.logLevel;
    }
  }

  getLogLevel(): LogLevel {
    return this.logLevel;
  }

  private logger(message: string, level: LogLevel): void {
    if (LEVELS.indexOf(level) > LEVELS.indexOf(this.logLevel)) {
      return;
    }

    const timestamp = new Date().toISOString();
    const logMessage = `🧱 Formbricks - ${timestamp} [${level.toUpperCase()}] - ${message}`;
    if (level === "error") {
      console.error(logMessage);
    } else if (level === "warn") {
      console.warn(logMessage);
    } else {
      console.log(logMessage);
    }
  }

  debug(message: string): void {
    this.logger(message, "debug");
  }

  info(message: string): void {
    this.logger(message, "info");
  }

  warn(message: string): void {
    this.logger(message, "warn");
  }

  error(message: string): void {
    this.logger(message, "error");
  }

  public resetInstance(): void {
    Logger.instance = undefined;
  }
}
