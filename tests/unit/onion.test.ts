import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, isOnionHost, isValidOnionV3, resolveAddressInput, sanitizeSettings } from '@browser/shared';
import { shouldUpgradeToHttps } from '@browser/security-engine';
import { TorControl, parseKeyValues } from '../../apps/desktop/src/main/onion/tor-control.js';

const V3 = 'abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwx.onion';

describe('onion addresses', () => {
  it('recognise the .onion special-use domain', () => {
    for (const host of [V3, `www.${V3}`, 'x.onion', 'X.ONION', `${V3}.`]) expect(isOnionHost(host)).toBe(true);
    for (const host of ['onion.example', 'example.com', 'notonion', 'onion.com', 'myonion']) expect(isOnionHost(host)).toBe(false);
  });

  it('validate version 3 addresses', () => {
    expect(isValidOnionV3(V3)).toBe(true);
    expect(isValidOnionV3(`www.${V3}`)).toBe(true);
    expect(isValidOnionV3('abc.onion')).toBe(false);
    expect(isValidOnionV3(`${V3.slice(0, 55)}1.onion`)).toBe(false); // 1 is not base32
  });

  it('are opened over http:// from the address bar and never upgraded to HTTPS', () => {
    expect(resolveAddressInput(V3, 'https://s/?q=%s')).toEqual({ kind: 'url', url: `http://${V3}/`, schemeAdded: true });
    expect(shouldUpgradeToHttps(`http://${V3}/`, new Set())).toBeNull();
    expect(shouldUpgradeToHttps('http://example.com/', new Set())).toBe('https://example.com/');
  });
});

describe('onion settings', () => {
  it('default to scripts on, letterboxing on and strict "display only" off, and are sanitised', () => {
    expect(DEFAULT_SETTINGS.onion).toEqual({ javascript: true, letterboxing: true, strict: false });
    expect(sanitizeSettings({ onion: { javascript: 'no', letterboxing: 0, strict: 'yes' } }).onion).toEqual({ javascript: true, letterboxing: true, strict: false });
    expect(sanitizeSettings({ onion: { javascript: false } }).onion.javascript).toBe(false);
  });
});

describe('Tor control protocol', () => {
  let server: Server | null = null;
  afterEach(() => {
    server?.close();
    server = null;
  });

  /** A control port that answers each command with the given raw text (CRLF added). */
  async function fakeControl(answers: Record<string, string>, onSocket?: (socket: Socket) => void): Promise<number> {
    server = createServer((socket) => {
      onSocket?.(socket);
      let buffer = '';
      socket.on('data', (chunk) => {
        buffer += chunk.toString();
        let i: number;
        while ((i = buffer.indexOf('\r\n')) >= 0) {
          const line = buffer.slice(0, i);
          buffer = buffer.slice(i + 2);
          socket.write(`${(answers[line] ?? '510 Unrecognized command').replace(/\n/g, '\r\n')}\r\n`);
        }
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server!.address();
    return typeof address === 'object' && address ? address.port : 0;
  }

  it('parses single-line, multi-line and data replies', async () => {
    const port = await fakeControl({
      'GETINFO version': '250-version=0.4.9.11\n250 OK',
      'GETINFO circuit-status': '250+circuit-status=\n1 BUILT $A~a,$B~b PURPOSE=GENERAL\n2 EXTENDED $C~c\n.\n250 OK',
      'SIGNAL NEWNYM': '250 OK',
    });
    const control = await TorControl.open(port);
    expect(await control.getInfo('version')).toBe('0.4.9.11');
    expect((await control.getInfo('circuit-status')).split('\n')).toEqual(['', '1 BUILT $A~a,$B~b PURPOSE=GENERAL', '2 EXTENDED $C~c']);
    expect((await control.command('SIGNAL NEWNYM')).code).toBe(250);
    control.close();
  });

  it('rejects error replies and never sends a command containing a line break', async () => {
    const port = await fakeControl({ 'AUTHENTICATE 00': '515 Authentication failed' });
    const control = await TorControl.open(port);
    await expect(control.command('AUTHENTICATE 00')).rejects.toThrow(/515/);
    await expect(control.command('GETINFO version\r\nSIGNAL HALT')).rejects.toThrow(/invalid/);
    control.close();
  });

  it('delivers asynchronous events separately and fails pending commands when the connection drops', async () => {
    let socket: Socket | null = null;
    const port = await fakeControl({}, (s) => (socket = s));
    const control = await TorControl.open(port);
    const events: string[] = [];
    control.onEvent = (reply) => events.push(reply.lines.join(' '));
    let closed = false;
    control.onClose = () => (closed = true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    socket!.write('650 STATUS_CLIENT NOTICE BOOTSTRAP PROGRESS=50\r\n');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(events).toEqual(['STATUS_CLIENT NOTICE BOOTSTRAP PROGRESS=50']);
    const pending = control.command('GETINFO nothing-answers-this');
    socket!.destroy();
    await expect(pending).rejects.toThrow();
    expect(closed).toBe(true);
    expect(control.isOpen).toBe(false);
  });

  it('parses key=value pairs including quoted values', () => {
    expect(parseKeyValues('NOTICE BOOTSTRAP PROGRESS=85 TAG=ap_conn SUMMARY="Connecting to a relay \\"x\\""')).toEqual({ PROGRESS: '85', TAG: 'ap_conn', SUMMARY: 'Connecting to a relay "x"' });
  });
});
