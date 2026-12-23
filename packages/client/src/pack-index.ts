/**
 * Arm's public index of boards and its unzipped copy of every published CMSIS pack, both
 * readable cross-origin. Plain `fetch`, no wasm; re-exported by `@probe-web/client/targets`.
 */
import type { DebugProbeEntry } from './wire.ts';

const BOARD_API = 'https://solar-search.api.keil.arm.com/';
const PACK_CONTENT = 'https://pack-content.cmsis.io/';

/** One release of a CMSIS pack. */
export interface PackId {
  /** e.g. `Keil`. */
  vendor: string;
  /** e.g. `STM32F4xx_DFP`. */
  name: string;
  /** e.g. `3.1.1`. */
  version: string;
}

/** A chip fitted to a board, and the pack that describes it. */
export interface BoardDevice {
  /** The chip's name in the pack, e.g. `STM32F429ZITx`. */
  name: string;
  /** The pack release that describes it. */
  pack: PackId;
}

/** A development board in Arm's index. */
export interface Board {
  /** The index's identifier for the board. */
  id: string;
  /** e.g. `NUCLEO-F429ZI`. */
  name: string;
  /** One line about the board; may be empty. */
  description: string;
  /** The four characters a DAPLink probe's serial number starts with, if the board has one. */
  detectCode: string | null;
  /** The chips on the board. Empty for a board no pack describes. */
  devices: BoardDevice[];
}

/** An `Error` with the `kind` every failure in `@probe-web/client/targets` carries. */
export function fetchError(message: string): Error & { kind: 'fetch' } {
  return Object.assign(new Error(message), { kind: 'fetch' as const });
}

async function get(url: string, what: string): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch {
    // A 404 from the pack host has no CORS headers, so the browser reports a missing file and
    // a dead network identically.
    throw fetchError(`could not download ${what}: it is not published, or the network is unavailable`);
  }
  if (!response.ok) throw fetchError(`could not download ${what}: HTTP ${response.status}`);
  return response;
}

const BOARD_QUERY =
  'query { boards { id name description detect_code devices { name source_pack_id { vendor name version } } } }';

interface BoardRow {
  id: string;
  name: string;
  description: string | null;
  detect_code: string | null;
  devices: { name: string; source_pack_id: PackId | null }[] | null;
}

/**
 * Every board in Arm's index, from `solar-search.api.keil.arm.com`. The request is the same for
 * everyone: matching a probe or a search against the list happens in the page.
 */
export async function fetchBoards(): Promise<Board[]> {
  const response = await get(`${BOARD_API}?${new URLSearchParams({ query: BOARD_QUERY })}`, 'the board index');
  let rows: BoardRow[] | undefined;
  try {
    rows = ((await response.json()) as { data?: { boards?: BoardRow[] } | null }).data?.boards;
  } catch {
    // Not JSON: reported below, with the other unexpected answers.
  }
  if (!Array.isArray(rows)) throw fetchError('the board index sent an answer this version does not understand');
  return rows.map((b) => ({
    id: b.id,
    name: b.name,
    description: b.description ?? '',
    detectCode: b.detect_code || null,
    devices: (b.devices ?? []).flatMap((d) => (d.source_pack_id ? [{ name: d.name, pack: d.source_pack_id }] : [])),
  }));
}

/**
 * The boards a probe may be built into. Only DAPLink serial numbers begin with a board's detect
 * code, so any other probe matches nothing. A few codes are shared by more than one board.
 */
export function boardsForProbe(
  boards: Board[],
  probe: Pick<DebugProbeEntry, 'vendor_id' | 'serial_number'>,
): Board[] {
  if (probe.vendor_id !== 0x0d28) return [];
  const code = probe.serial_number.slice(0, 4).toLowerCase();
  return boards.filter((b) => b.detectCode?.toLowerCase() === code);
}

/** Download one file of an unzipped pack, by its path relative to the `.pdsc`. */
export function fetchPackFile(pack: PackId, path: string): Promise<Response> {
  const segments = [pack.vendor, pack.name, pack.version, ...path.split('/')];
  return get(PACK_CONTENT + segments.map(encodeURIComponent).join('/'), `${path} from ${pack.vendor}.${pack.name} ${pack.version}`);
}

/** Download a pack's `.pdsc` description. */
export async function fetchPdsc(pack: PackId): Promise<string> {
  return (await fetchPackFile(pack, `${pack.vendor}.${pack.name}.pdsc`)).text();
}
