import { describe, expect, it } from 'vitest';
import { GIS_SRC, loadGis, type GisDom, type GisScriptTag } from '@/lib/driveGis';
import type { DriveGis } from '@/lib/driveAuth';

/**
 * Loading Google's sign-in library without breaking the second time it is asked.
 *
 * Google's own note on this script is that it must not be loaded twice: a second tag replaces the first
 * and any client built from the earlier copy stops answering. The backup screens can each ask for it, and
 * a reconnect can ask again after the tab has been open for hours, so the single-flight rule is the whole
 * point of this file.
 */

interface FakeDom extends GisDom {
  setGis: (value: DriveGis) => void;
}

function dom(opts: { present?: DriveGis } = {}): { host: FakeDom; tags: GisScriptTag[] } {
  const tags: GisScriptTag[] = [];
  let gis: DriveGis | undefined = opts.present;
  const host: FakeDom = {
    createElement: () => {
      const tag: GisScriptTag = { src: '', async: false, onload: null, onerror: null };
      tags.push(tag);
      return tag;
    },
    appendChild: () => {},
    gis: () => gis,
    setGis: (value) => {
      gis = value;
    },
  };
  return { host, tags };
}

const gisStub = (): DriveGis => ({
  initTokenClient: () => ({ requestAccessToken: () => {} }),
  revoke: () => {},
});

describe('loadGis', () => {
  it('uses the library Google already put on the page instead of loading another copy', async () => {
    const { host, tags } = dom({ present: gisStub() });
    await expect(loadGis(host)).resolves.toBeTruthy();
    expect(tags).toHaveLength(0);
  });

  it('adds exactly one script tag pointed at Google, and waits for it to finish', async () => {
    const { host, tags } = dom();
    let done = false;
    const pending = loadGis(host).then((value) => {
      done = true;
      return value;
    });
    expect(tags).toHaveLength(1);
    expect(tags[0]!.src).toBe(GIS_SRC);
    expect(GIS_SRC).toBe('https://accounts.google.com/gsi/client');
    await Promise.resolve();
    expect(done).toBe(false);
    host.setGis(gisStub());
    tags[0]!.onload?.();
    await expect(pending).resolves.toMatchObject({ initTokenClient: expect.any(Function) });
  });

  it('shares one load between two screens that ask at the same time', async () => {
    const { host, tags } = dom();
    const first = loadGis(host);
    const second = loadGis(host);
    expect(tags).toHaveLength(1);
    const stub = gisStub();
    host.setGis(stub);
    tags[0]!.onload?.();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(stub);
    expect(b).toBe(stub);
  });

  it('lets a later attempt try again after Google could not be reached', async () => {
    const { host, tags } = dom();
    const failed = loadGis(host);
    tags[0]!.onerror?.();
    await expect(failed).resolves.toBeNull();
    const retry = loadGis(host);
    expect(tags).toHaveLength(2);
    host.setGis(gisStub());
    tags[1]!.onload?.();
    await expect(retry).resolves.toMatchObject({ initTokenClient: expect.any(Function) });
  });

  it('says Google could not be reached instead of hanging the screen open', async () => {
    const { host, tags } = dom();
    const pending = loadGis(host);
    tags[0]!.onerror?.();
    await expect(pending).resolves.toBeNull();
  });

  it('gives up when the script loads but Google never appears on the page', async () => {
    const { host, tags } = dom();
    const pending = loadGis(host);
    tags[0]!.onload?.();
    await expect(pending).resolves.toBeNull();
  });
});
