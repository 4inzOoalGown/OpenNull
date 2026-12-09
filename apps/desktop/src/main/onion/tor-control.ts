import { connect, type Socket } from 'node:net';

/** One reply of the Tor control protocol (control-spec.txt, section 2.3). */
export interface ControlReply {
  code: number;
  /** Text of every reply line without the status code; data blocks ("+" lines) are joined with \n. */
  lines: string[];
}

export class ControlError extends Error {
  constructor(readonly reply: ControlReply) {
    super(`Tor control: ${reply.code} ${reply.lines.join(' / ')}`);
  }
}

const MAX_BUFFER = 1024 * 1024;

/**
 * Minimal client for Tor's control port on the loopback interface. Commands are only ever built
 * from constants in this code base – nothing from web content or the UI reaches them.
 */
export class TorControl {
  private buffer = '';
  private pending: { resolve: (reply: ControlReply) => void; reject: (error: Error) => void }[] = [];
  private current: ControlReply | null = null;
  private dataLines: string[] | null = null;
  private closed = false;
  onEvent: ((reply: ControlReply) => void) | null = null;
  onClose: ((error: Error | null) => void) | null = null;

  private constructor(private readonly socket: Socket) {
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => this.receive(chunk));
    socket.on('error', (error) => this.shutdown(error));
    socket.on('close', () => this.shutdown(null));
  }

  static open(port: number, timeoutMs = 5000): Promise<TorControl> {
    return new Promise((resolve, reject) => {
      const socket = connect({ host: '127.0.0.1', port });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error('Tor control port did not answer'));
      }, timeoutMs);
      socket.once('connect', () => {
        clearTimeout(timer);
        resolve(new TorControl(socket));
      });
      socket.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  }

  get isOpen(): boolean {
    return !this.closed;
  }

  /** Sends one command; resolves with a 2xx reply, rejects with ControlError otherwise. */
  command(line: string): Promise<ControlReply> {
    if (this.closed) return Promise.reject(new Error('Tor control connection is closed'));
    if (/[\r\n]/.test(line)) return Promise.reject(new Error('invalid control command'));
    return new Promise((resolve, reject) => {
      this.pending.push({
        resolve: (reply) => (reply.code >= 200 && reply.code < 300 ? resolve(reply) : reject(new ControlError(reply))),
        reject,
      });
      this.socket.write(`${line}\r\n`);
    });
  }

  /** GETINFO for one key; returns the value (single-line or data block). */
  async getInfo(key: string): Promise<string> {
    const reply = await this.command(`GETINFO ${key}`);
    for (const line of reply.lines) {
      if (line.startsWith(`${key}=`)) return line.slice(key.length + 1);
    }
    throw new Error(`GETINFO ${key}: no value`);
  }

  close(): void {
    this.socket.destroy();
  }

  private receive(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > MAX_BUFFER) return this.shutdown(new Error('Tor control reply too large'));
    let index: number;
    while ((index = this.buffer.indexOf('\r\n')) >= 0) {
      const line = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 2);
      this.line(line);
    }
  }

  private line(line: string): void {
    if (this.dataLines) {
      if (line === '.') {
        this.current!.lines[this.current!.lines.length - 1] += `\n${this.dataLines.join('\n')}`;
        this.dataLines = null;
      } else {
        this.dataLines.push(line.startsWith('..') ? line.slice(1) : line);
      }
      return;
    }
    const match = /^(\d{3})([ +-])(.*)$/.exec(line);
    if (!match) return;
    const code = Number(match[1]);
    const separator = match[2];
    this.current ??= { code, lines: [] };
    this.current.lines.push(match[3]!);
    if (separator === '+') {
      this.dataLines = [];
      return;
    }
    if (separator === ' ') {
      const reply = this.current;
      this.current = null;
      if (reply.code >= 600 && reply.code < 700) this.onEvent?.(reply);
      else this.pending.shift()?.resolve(reply);
    }
  }

  private shutdown(error: Error | null): void {
    if (this.closed) return;
    this.closed = true;
    const reason = error ?? new Error('Tor control connection closed');
    for (const entry of this.pending.splice(0)) entry.reject(reason);
    this.socket.destroy();
    this.onClose?.(error);
  }
}

/** Parses `KEY=value KEY2="quoted value"` pairs as used in status events and GETINFO replies. */
export function parseKeyValues(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Za-z_]+)=("(?:[^"\\]|\\.)*"|\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const raw = m[2]!;
    out[m[1]!.toUpperCase()] = raw.startsWith('"') ? raw.slice(1, -1).replace(/\\(.)/g, '$1') : raw;
  }
  return out;
}
