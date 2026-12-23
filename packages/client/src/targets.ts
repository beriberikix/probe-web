/**
 * Reading CMSIS packs and `.FLM` flash algorithms in the browser.
 *
 * This is a subpath export (`@probe-web/client/targets`) rather than part of the main
 * entry because it pulls in its own ~0.6 MB wasm — a zip reader, an ELF reader and a
 * `.pdsc` parser. The flasher never imports a pack, so nothing here should reach the page
 * most visitors open. Import it dynamically, at the point a user picks a file:
 *
 * ```ts
 * const { packToYaml } = await import('@probe-web/client/targets');
 * for (const family of await packToYaml(bytes)) await client.loadChipFamily(family.yaml);
 * ```
 *
 * Everything returns target YAML, which is exactly what `chips/load` takes, so an
 * imported chip works over either transport with no further plumbing.
 */
import init, {
  initTargets,
  packToYaml as packToYamlWasm,
  packSvds as packSvdsWasm,
  flmToYaml as flmToYamlWasm,
  flmToAlgorithm as flmToAlgorithmWasm,
  pdscChipFiles,
  pdscToYaml,
  dropDefaults,
  type ChipFamilyYaml as WasmFamily,
} from '../targets/probe_web_targets.js';
import { fetchPackFile, fetchPdsc, type PackId } from './pack-index.ts';

export { boardsForProbe, fetchBoards } from './pack-index.ts';
export type { Board, BoardDevice, PackId } from './pack-index.ts';

/**
 * Flash algorithms that a pack all marks as the default for the same flash, typically one per
 * board. probe-rs will not program that flash until one is chosen with {@link chooseAlgorithms}.
 */
export interface AlgorithmChoice {
  /** The first address of the flash they program. */
  start: number;
  /** The address after its last. */
  end: number;
  /** The algorithms' names. */
  algorithms: string[];
}

/** One chip family out of a pack. */
export interface ChipFamilyYaml {
  /** The family name, e.g. `RA6M5`. */
  name: string;
  /** How many chip variants it describes. */
  variants: number;
  /** How many flash algorithms it carries. With none, its chips can be debugged but not flashed. */
  algorithms: number;
  /** What to settle with {@link chooseAlgorithms} before flashing. Usually empty. */
  choices: AlgorithmChoice[];
  /** The family as target YAML, ready for `client.loadChipFamily`. */
  yaml: string;
}

/** An SVD carried inside a pack. */
export interface PackSvd {
  /** The file's name inside the pack, e.g. `R7FA6M5BH.svd`. */
  name: string;
  /** The SVD document. */
  xml: string;
}

/**
 * Errors carry a `kind` so callers can tell "wrong file" from "unsupported pack"
 * without reading the message:
 * `bad-archive`, `no-pdsc`, `bad-pdsc`, `bad-elf`, `no-flash-device`, or `targets`.
 * The functions that download add `no-chip` (the pack does not describe that chip) and `fetch`.
 */
export type TargetsErrorKind =
  | 'bad-archive'
  | 'no-pdsc'
  | 'bad-pdsc'
  | 'bad-elf'
  | 'no-flash-device'
  | 'no-chip'
  | 'fetch'
  | 'targets';

let ready: Promise<void> | undefined;

/** Instantiate the wasm once, however many times this module is called. */
async function ensureWasm(): Promise<void> {
  ready ??= init().then(() => initTargets());
  await ready;
}

const plain = (f: WasmFamily): ChipFamilyYaml => ({
  name: f.name,
  variants: f.variants,
  algorithms: f.algorithms,
  choices: f.choices.map((c) => ({ start: c.start, end: c.end, algorithms: c.algorithms })),
  yaml: f.yaml,
});

/**
 * Settle a family's {@link ChipFamilyYaml.choices}: name one algorithm from each. Returns the
 * YAML to load, in which the others are no longer defaults.
 */
export async function chooseAlgorithms(family: ChipFamilyYaml, chosen: string[]): Promise<string> {
  await ensureWasm();
  const rejected = family.choices
    .filter((c) => c.algorithms.some((name) => chosen.includes(name)))
    .flatMap((c) => c.algorithms.filter((name) => !chosen.includes(name)));
  return dropDefaults(family.yaml, rejected);
}

/** Every chip family described by a CMSIS `.pack`. */
export async function packToYaml(bytes: Uint8Array): Promise<ChipFamilyYaml[]> {
  await ensureWasm();
  return packToYamlWasm(bytes).map(plain);
}

/** Every SVD inside a CMSIS `.pack`, for the Peripherals view. */
export async function packSvds(bytes: Uint8Array): Promise<PackSvd[]> {
  await ensureWasm();
  return packSvdsWasm(bytes).map((s) => ({ name: s.name, xml: s.xml }));
}

/**
 * One chip from a published pack, without downloading the pack: only its `.pdsc` and that
 * chip's flash algorithms are fetched, from Arm's unzipped copy at `pack-content.cmsis.io`.
 *
 * The result is a family of one, named `<family> (<chip>)` so that loading it does not replace
 * a built-in family. Fails with kind `fetch` if any of the chip's files cannot be downloaded.
 */
export async function fetchChip(pack: PackId, chip: string): Promise<ChipFamilyYaml> {
  const [pdsc] = await Promise.all([fetchPdsc(pack), ensureWasm()]);
  const { algorithms } = pdscChipFiles(pdsc, chip);
  const contents = await Promise.all(
    algorithms.map(async (path) => new Uint8Array(await (await fetchPackFile(pack, path)).arrayBuffer())),
  );
  return plain(pdscToYaml(pdsc, chip, algorithms, contents));
}

/** The SVDs for one chip from a published pack, fetched like {@link fetchChip}. */
export async function fetchChipSvds(pack: PackId, chip: string): Promise<PackSvd[]> {
  const [pdsc] = await Promise.all([fetchPdsc(pack), ensureWasm()]);
  return Promise.all(
    pdscChipFiles(pdsc, chip).svds.map(async (path) => ({
      name: path.split('/').pop()!,
      xml: await (await fetchPackFile(pack, path)).text(),
    })),
  );
}

/**
 * A CMSIS `.FLM` as a complete, loadable chip family with placeholder names and memory
 * regions — the starting point for a chip probe-rs has never heard of.
 *
 * `fixedLoadAddress` pins the algorithm at the address its linker script chose, for
 * loaders that are not position independent. Algorithms taken from packs are position
 * independent, so this defaults to false.
 */
export async function flmToYaml(
  bytes: Uint8Array,
  name: string,
  fixedLoadAddress = false,
): Promise<string> {
  await ensureWasm();
  return flmToYamlWasm(bytes, name, fixedLoadAddress);
}

/**
 * A CMSIS `.FLM` as just the flash algorithm, to splice into a chip description that
 * already exists — the answer to "probe-rs knows my chip but not my board's external
 * flash".
 */
export async function flmToAlgorithm(
  bytes: Uint8Array,
  name: string,
  fixedLoadAddress = false,
): Promise<string> {
  await ensureWasm();
  return flmToAlgorithmWasm(bytes, name, fixedLoadAddress);
}
