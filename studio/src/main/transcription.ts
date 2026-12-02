import { execFile } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
let pending = false;

export function requireTranscriber() {
  const cli = process.env.AOM_WHISPER_CLI;
  const model = process.env.AOM_WHISPER_MODEL;
  try {
    if (!cli || !model || !isAbsolute(cli) || !isAbsolute(model)) throw new Error();
    accessSync(cli, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
    accessSync(model, constants.R_OK);
    return { cli, model };
  } catch {
    throw new Error('Configure local Whisper before recording. Set AOM_WHISPER_CLI and AOM_WHISPER_MODEL, then restart AOM.');
  }
}

export async function startTranscription(wav: Uint8Array) {
  if (pending) throw new Error('A recording is already being transcribed.');
  const { cli, model } = requireTranscriber();
  const bytes = Buffer.from(wav);
  const valid = bytes.length > 44 && bytes.length <= 2_000_000 && bytes.subarray(0, 4).toString() === 'RIFF' &&
    bytes.readUInt32LE(4) === bytes.length - 8 && bytes.subarray(8, 16).toString() === 'WAVEfmt ' &&
    bytes.readUInt32LE(16) === 16 && bytes.readUInt16LE(20) === 1 && bytes.readUInt16LE(22) === 1 &&
    bytes.readUInt32LE(24) === 16000 && bytes.readUInt16LE(34) === 16 &&
    bytes.subarray(36, 40).toString() === 'data' && bytes.readUInt32LE(40) === bytes.length - 44 &&
    bytes.length % 2 === 0;
  if (!valid) throw new Error('The recording could not be read.');
  pending = true;
  let folder: string | undefined;
  try {
    folder = await mkdtemp(join(tmpdir(), 'aom-transcription-'));
    const audio = join(folder, 'recording.wav');
    const output = join(folder, 'transcript');
    await writeFile(audio, bytes, { mode: 0o600 });
    try {
      await run(cli, ['-m', model, '-f', audio, '-l', 'auto', '-t', '4', '-nt', '-np', '-otxt', '-of', output], {
        cwd: folder, timeout: 120_000, maxBuffer: 128 * 1024, windowsHide: true,
      });
    } catch {
      throw new Error('Local transcription failed. Check the Whisper executable and model.');
    }
    const text = (await readFile(output + '.txt', 'utf8')).trim();
    if (!text) throw new Error('No speech was transcribed.');
    return text.slice(0, 16_000);
  } finally {
    pending = false;
    if (folder) {
      await Promise.allSettled([unlink(join(folder, 'recording.wav')), unlink(join(folder, 'transcript.txt'))]);
      await rmdir(folder).catch(() => {});
    }
  }
}
