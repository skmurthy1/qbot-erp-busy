import { describe, expect, it } from 'vitest';
import { ImportRequestError, readImportBody } from '../importHttp';

// The commit route refuses to write anything unless the body carries the CA's sign-off
// (§11.3). The screen posts JSON, so the flag has to survive this reader — it once didn't,
// and every Import click answered "Preview the file first" no matter what the CA had read.
function jsonRequest(payload: unknown) {
  return new Request('http://localhost/api/import/commit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

describe('readImportBody', () => {
  it('keeps the confirm flag from a JSON body so commit can see the sign-off', async () => {
    const body = await readImportBody(jsonRequest({ content: '[COMPANY]\nX|Y', confirm: true }));
    expect(body.confirm).toBe(true);
    expect(body.content).toContain('[COMPANY]');
  });

  it('accepts confirm as the string a form would send', async () => {
    const body = await readImportBody(jsonRequest({ content: 'x', confirm: 'true' }));
    expect(body.confirm).toBe(true);
  });

  it('reports no sign-off when the caller did not send one', async () => {
    const body = await readImportBody(jsonRequest({ content: 'x' }));
    expect(body.confirm).toBe(false);
  });

  it('reads the overrides a pasted export carries', async () => {
    const body = await readImportBody(
      jsonRequest({ content: 'x', filename: 'busy.dat', firmName: ' Sharma Traders ', stateCode: '27', isUtgst: true, confirm: true }),
    );
    expect(body.filename).toBe('busy.dat');
    expect(body.firmName).toBe('Sharma Traders');
    expect(body.stateCode).toBe('27');
    expect(body.isUtgst).toBe(true);
  });

  it('keeps the confirm flag through the multipart shape too', async () => {
    const form = new FormData();
    form.append('file', new Blob(['[COMPANY]\nX|Y'], { type: 'text/plain' }), 'export.dat');
    form.append('confirm', 'true');
    const body = await readImportBody(
      new Request('http://localhost/api/import/commit', { method: 'POST', body: form }),
    );
    expect(body.filename).toBe('export.dat');
    expect(body.content).toContain('[COMPANY]');
    expect(body.confirm).toBe(true);
  });

  it('refuses an empty paste with a readable message', async () => {
    await expect(readImportBody(jsonRequest({ content: '   ' }))).rejects.toThrow(ImportRequestError);
    await expect(readImportBody(jsonRequest({ content: '   ' }))).rejects.toThrow(/Nothing to import/);
  });
});
