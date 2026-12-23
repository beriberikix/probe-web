import { afterEach, describe, expect, it, vi } from 'vitest';
import { boardsForProbe, fetchBoards, fetchPackFile, fetchPdsc, type Board } from '../src/pack-index.ts';

const pack = { vendor: 'Keil', name: 'STM32F4xx_DFP', version: '3.1.1' };
const board = (name: string, detectCode: string | null): Board => ({ id: name, name, description: '', detectCode, devices: [] });

afterEach(() => vi.unstubAllGlobals());

describe('fetchBoards', () => {
  it('maps the index, and copes with boards that have no code, chip or pack', async () => {
    const fetch = vi.fn(async (_url: string) =>
      Response.json({
        data: {
          boards: [
            { id: 'a', name: 'A', description: 'one', detect_code: '0796', devices: [{ name: 'X', source_pack_id: pack }, { name: 'Y', source_pack_id: null }] },
            { id: 'b', name: 'B', description: null, detect_code: '', devices: [] },
          ],
        },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    expect(await fetchBoards()).toEqual([
      { id: 'a', name: 'A', description: 'one', detectCode: '0796', devices: [{ name: 'X', pack }] },
      { id: 'b', name: 'B', description: '', detectCode: null, devices: [] },
    ]);
    expect(new URL(fetch.mock.calls[0]![0]).origin).toBe('https://solar-search.api.keil.arm.com');
  });

  it.each([
    ['a GraphQL error', () => Response.json({ data: null, errors: [{}] })],
    ['a page that is not JSON', () => new Response('<html>')],
    ['an HTTP error', () => new Response('', { status: 503 })],
    ['no network', () => { throw new TypeError('Failed to fetch'); }],
  ])('reports %s as kind "fetch"', async (_name, answer) => {
    vi.stubGlobal('fetch', vi.fn(async () => answer()));
    await expect(fetchBoards()).rejects.toMatchObject({ kind: 'fetch' });
  });
});

describe('boardsForProbe', () => {
  const boards = [board('nucleo', '0796'), board('twin 1', '2600'), board('twin 2', '2600'), board('none', null)];

  it('reads the board code from a DAPLink serial number', () => {
    expect(boardsForProbe(boards, { vendor_id: 0x0d28, serial_number: '0796000012345' }).map((b) => b.name)).toEqual(['nucleo']);
    expect(boardsForProbe(boards, { vendor_id: 0x0d28, serial_number: '2600ff' })).toHaveLength(2);
  });

  it('matches nothing for other probes, whose serials mean something else', () => {
    expect(boardsForProbe(boards, { vendor_id: 0x1366, serial_number: '079600001234' })).toEqual([]);
    expect(boardsForProbe(boards, { vendor_id: 0x0d28, serial_number: '' })).toEqual([]);
  });
});

it('addresses pack files under the release, escaping each path segment', async () => {
  const fetch = vi.fn(async (_url: string) => new Response('<package/>'));
  vi.stubGlobal('fetch', fetch);
  expect(await fetchPdsc(pack)).toBe('<package/>');
  await fetchPackFile(pack, 'Flash/a b#1.FLM');
  expect(fetch.mock.calls.map((c) => c[0])).toEqual([
    'https://pack-content.cmsis.io/Keil/STM32F4xx_DFP/3.1.1/Keil.STM32F4xx_DFP.pdsc',
    'https://pack-content.cmsis.io/Keil/STM32F4xx_DFP/3.1.1/Flash/a%20b%231.FLM',
  ]);
});
