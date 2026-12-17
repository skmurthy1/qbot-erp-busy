// OCR for scans and screenshots, run by the host's own Tesseract and Poppler — no
// cloud service and no metered API. If either binary is missing the intake falls
// back to attach-only, so a stripped host never breaks an upload.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const MAX_PDF_PAGES = 5;
const DPI = 300;
const MAX_OCR_CHARS = 200_000;
// The browser gives up at 120 s; leave room for storing and parsing around the OCR.
const OCR_BUDGET_MS = 90_000;
const COMMAND_TIMEOUT_MS = 45_000;

let status = null;

export async function ocrStatus() {
  status ??= Promise.resolve({
    tesseract: canRun('tesseract', ['--version']),
    pdftoppm: canRun('pdftoppm', ['-v']),
  });
  return status;
}

function canRun(command, args) {
  try {
    const result = spawnSync(command, args, { stdio: 'ignore', timeout: 5_000 });
    return !result.error && result.status === 0;
  } catch {
    return false;
  }
}

// One OCR job at a time: the host has two vCPUs and the app shares them.
let tail = Promise.resolve();
function enqueue(task) {
  const job = tail.then(task, task);
  tail = job.then(() => {}, () => {});
  return job;
}

function runCommand(command, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${command} timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(`${command} exited ${code}: ${stderr.slice(0, 200)}`));
    });
  });
}

export async function ocrImage(bytes, ext = 'png') {
  const { tesseract } = await ocrStatus();
  if (!tesseract) return '';
  return enqueue(async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cloudbills-ocr-'));
    try {
      const suffix = String(ext).replace(/[^a-z0-9]/gi, '') || 'png';
      const file = path.join(dir, `page.${suffix}`);
      await writeFile(file, bytes);
      const text = await runCommand(
        'tesseract',
        [file, 'stdout', '-l', 'eng'],
        COMMAND_TIMEOUT_MS,
      );
      return clip(text);
    } catch (error) {
      console.warn('[intake] OCR failed:', error?.message ?? error);
      return '';
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
}

export async function ocrPdf(bytes) {
  const { tesseract, pdftoppm } = await ocrStatus();
  if (!tesseract || !pdftoppm) return '';
  return enqueue(async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cloudbills-ocr-'));
    try {
      const pdf = path.join(dir, 'doc.pdf');
      await writeFile(pdf, bytes);
      await runCommand(
        'pdftoppm',
        ['-r', String(DPI), '-f', '1', '-l', String(MAX_PDF_PAGES), '-png', pdf, path.join(dir, 'page')],
        COMMAND_TIMEOUT_MS,
      );
      const pages = (await readdir(dir))
        .filter((name) => /^page-\d+\.png$/.test(name))
        .sort();
      const deadline = Date.now() + OCR_BUDGET_MS;
      let text = '';
      for (const page of pages) {
        if (text.length >= MAX_OCR_CHARS) break;
        const remaining = deadline - Date.now();
        if (remaining < 2_000) break;
        try {
          const pageText = await runCommand(
            'tesseract',
            [path.join(dir, page), 'stdout', '-l', 'eng'],
            Math.min(COMMAND_TIMEOUT_MS, remaining),
          );
          text += `${pageText}\n\n`;
        } catch (error) {
          console.warn(`[intake] OCR skipped ${page}:`, error?.message ?? error);
        }
      }
      return clip(text);
    } catch (error) {
      console.warn('[intake] PDF OCR failed:', error?.message ?? error);
      return '';
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
}

function clip(text) {
  return String(text).replace(/\u0000/g, ' ').trim().slice(0, MAX_OCR_CHARS);
}
