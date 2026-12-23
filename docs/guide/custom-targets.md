# Custom targets and packs

probe-rs ships descriptions of hundreds of chip families. For a chip it does not know, or a
board with external flash, probe-web can build the description in the browser from the
files vendors publish anyway: a [CMSIS-Pack](https://open-cmsis-pack.github.io/Open-CMSIS-Pack-Spec/main/html/index.html)
(`.pack`) or a CMSIS flash algorithm (`.FLM`).

All of this lives in `@probe-web/client/targets`, which loads its own wasm module on first
use. Import it dynamically, so pages that never import a pack do not download it:

```ts
const { packToYaml } = await import('@probe-web/client/targets');
```

## From a pack

```ts
const { packToYaml } = await import('@probe-web/client/targets');

const families = await packToYaml(new Uint8Array(await packFile.arrayBuffer()));
for (const family of families) {
  console.log(family.name, family.variants);   // e.g. "MCXA153", 1
  await client.loadChipFamily(family.yaml);    // now attachable by name
}
const session = await client.attach({ probe, chip: 'MCXA153VLH' });
```

`loadChipFamily` takes probe-rs target YAML, so a hand-written or `target-gen`-generated
description works too. A loaded family lasts as long as the client. Load it again after
reconnecting.

### SVDs from a pack

Packs usually carry the chip's SVD, which the debugger's peripherals view needs:

```ts
const { packSvds } = await import('@probe-web/client/targets');
const [svd] = await packSvds(packBytes);           // { name, xml }
await dbg.loadSvd(new TextEncoder().encode(svd.xml), svd.name);
```

## Without downloading the pack

A pack can run to hundreds of megabytes, most of it examples and drivers. Arm publishes every
pack unzipped, so for one chip it is enough to fetch the `.pdsc` and that chip's flash
algorithms:

```ts
const { fetchChip, fetchChipSvds } = await import('@probe-web/client/targets');

const pack = { vendor: 'Keil', name: 'STM32F4xx_DFP', version: '3.1.1' };
const family = await fetchChip(pack, 'STM32F429ZITx');
await client.loadChipFamily(family.yaml);

const [svd] = await fetchChipSvds(pack, 'STM32F429ZITx');
```

The family holds that one chip and is named `<family> (<chip>)`. Loading a family replaces any
other with the same name, so this keeps the rest of a built-in family available.

### External flash

A chip that runs from external flash often comes with one flash algorithm per board, all marked
as the default for the same addresses. probe-rs will not guess between them, so such a family has
`choices` to settle before it is loaded:

```ts
const { chooseAlgorithms } = await import('@probe-web/client/targets');

family.choices;   // [{ start: 0x8000000, end: 0xc000000, algorithms: ['…_a_qspi', '…_frdm'] }]
await client.loadChipFamily(await chooseAlgorithms(family, ['…_frdm']));
```

Name one algorithm from each choice. The wrong one can fail to erase or program the flash, so ask
someone who knows the board. `packToYaml` returns `choices` too.

A description is not always enough. Some chips, often ones that boot from ROM into external
flash, need their own steps to keep debug access through a reset. Those are part of probe-rs, so
flashing such a chip fails with "Failed to reset, and then halt the CPU" until probe-rs knows it.
The NXP RW612 is one.

### Finding the pack

If you know the board but not the pack, Arm's board index has both:

```ts
const { fetchBoards, boardsForProbe } = await import('@probe-web/client/targets');

const boards = await fetchBoards();
const [board] = boardsForProbe(boards, probe);     // by the probe's serial number
const { name, pack } = board.devices[0];
```

`boardsForProbe` recognises boards with an on-board DAPLink probe, whose serial number starts
with a board code. It returns an empty list for other probes; search `boards` by name instead.

These functions call `solar-search.api.keil.arm.com` and `pack-content.cmsis.io`, which are run
by Arm. The board request is the same for everyone and carries no serial number; a pack request
reveals which pack and files are wanted.

## From a flash algorithm

```ts
const { flmToYaml, flmToAlgorithm } = await import('@probe-web/client/targets');

// A whole chip family with placeholder names and memory regions: a starting point for a chip
// probe-rs has never heard of. Edit the YAML, then loadChipFamily it.
const yaml = await flmToYaml(flmBytes, 'MyChip');

// Only the flash algorithm, to add to a description probe-rs already has, such as a board's
// external QSPI flash.
const algorithm = await flmToAlgorithm(flmBytes, 'board-qspi');
```

Algorithms from packs are position independent. Pass `fixedLoadAddress: true` for one that
must run at the address its linker script chose.

## Errors

Failures carry a `kind`, so a UI can tell a wrong file from an unsupported one:
`bad-archive`, `no-pdsc`, `bad-pdsc`, `bad-elf`, `no-flash-device` or `targets`.
The functions that download add `no-chip`, when the pack does not describe the chip, and `fetch`.

## In the UI

`<probe-target-picker>` searches the chips the client knows and imports target YAML,
`.pack` and `.FLM` files, loading the result into the client. It fires `family-imported`
and, for pack files, `svds-found`.

Its "find a board" button loads Arm's board index, lists the board of an attached DAPLink probe,
and lets the search box match board names. Choosing a board selects its chip, downloading the
description first if probe-rs does not already have one. Nothing is requested before the click.

Where a pack leaves the flash algorithm open, the picker asks, and suggests the one named most
like the board.
