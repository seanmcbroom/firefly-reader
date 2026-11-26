// A long-lived child process that answers in JSON lines (one object per line on stdout): the Windows OCR worker and the
// overlay helper. A failure to start, a crash or a closed pipe is logged and ends in `onExit`, never in an uncaught error.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import readline from 'node:readline';
import { errorMessage } from '../shared/api.ts';

export interface JsonLinesProcess {
  readonly proc: ChildProcessWithoutNullStreams;
  /** Write one line to its stdin (dropped once the process is gone). */
  writeLine(line: string): void;
}

export function spawnJsonLines(
  command: string,
  args: string[],
  /** Names it in the log: "[tag] …". */
  tag: string,
  onMessage: (msg: unknown) => void,
  /** Called once when it has exited or could not start (`code` null). */
  onExit: (code: number | null) => void,
): JsonLinesProcess {
  const proc = spawn(command, args, { windowsHide: true });
  let ended = false;
  const end = (code: number | null): void => {
    if (ended) return;
    ended = true;
    onExit(code);
  };
  proc.on('error', e => {
    console.error(`[${tag}] ${errorMessage(e)}`);
    end(null);
  });
  proc.on('exit', code => end(code));
  proc.stdin.on('error', e =>
    console.error(`[${tag}] stdin: ${errorMessage(e)}`),
  );
  proc.stderr.on('data', (d: Buffer) =>
    console.error(`[${tag} stderr]`, d.toString().trim()),
  );
  readline.createInterface({ input: proc.stdout }).on('line', raw => {
    const line = raw.trim();
    if (!line) return;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      console.error(`[${tag}] bad output:`, line);
      return;
    }
    onMessage(msg);
  });
  return {
    proc,
    writeLine(line) {
      if (!ended && proc.stdin.writable) proc.stdin.write(line + '\n');
    },
  };
}
