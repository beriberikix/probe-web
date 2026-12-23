/**
 * A CMSIS flash algorithm (`.FLM`) with nothing in it but what the importer reads: an ELF with a
 * `PrgCode` section, the entry points' symbols, and a `FlashDevice` description.
 */
export function fakeFlm(flash: { start: number; size: number; code: number }): Buffer {
  const codeSize = 16;
  const code = Buffer.alloc(codeSize, flash.code);

  // FlashDevice, then its sector list: one entry and the end marker.
  const device = Buffer.alloc(160 + 16, 0xff);
  device.fill(0, 0, 160);
  device.writeUInt16LE(0x101, 0);
  device.write('Fake flash', 2);
  device.writeUInt32LE(flash.start, 132);
  device.writeUInt32LE(flash.size, 136);
  device.writeUInt32LE(0x100, 140); // page size
  device.writeUInt32LE(0xff, 148); // erased value
  device.writeUInt32LE(100, 152); // program timeout, ms
  device.writeUInt32LE(1000, 156); // erase timeout, ms
  device.writeUInt32LE(0x1000, 160); // sector size
  device.writeUInt32LE(0, 164); // from offset
  const program = Buffer.concat([code, device]);

  const strings = ['', 'PrgCode', '.symtab', '.strtab', 'Init', 'UnInit', 'EraseSector', 'ProgramPage', 'FlashDevice'];
  const strtab = Buffer.from(strings.join('\0') + '\0');
  const nameOf = (s: string) => (s ? strtab.indexOf(`\0${s}\0`) + 1 : 0);
  const words = (...values: number[]) => {
    const out = Buffer.alloc(values.length * 4);
    values.forEach((v, i) => out.writeUInt32LE(v, i * 4));
    return out;
  };
  // st_name, st_value, st_size, then info (global function), other and section 1 in one word.
  const symbol = (name: string, value: number) => words(nameOf(name), value, 0, (1 << 16) | 0x12);
  const symtab = Buffer.concat([
    words(0, 0, 0, 0),
    symbol('Init', 0),
    symbol('UnInit', 4),
    symbol('EraseSector', 8),
    symbol('ProgramPage', 12),
    symbol('FlashDevice', codeSize),
  ]);

  const programAt = 52 + 32;
  const symtabAt = programAt + program.length;
  const strtabAt = symtabAt + symtab.length;
  const sectionsAt = strtabAt + strtab.length;
  const header = Buffer.alloc(52);
  header.set([0x7f, 0x45, 0x4c, 0x46, 1, 1, 1]);
  header.writeUInt16LE(2, 16); // ET_EXEC
  header.writeUInt16LE(40, 18); // EM_ARM
  header.writeUInt32LE(1, 20);
  header.writeUInt32LE(52, 28); // program headers
  header.writeUInt32LE(sectionsAt, 32);
  [52, 32, 1, 40, 4, 3].forEach((v, i) => header.writeUInt16LE(v, 40 + i * 2));
  return Buffer.concat([
    header,
    words(1, programAt, 0, 0, program.length, program.length, 5, 4), // PT_LOAD
    program,
    symtab,
    strtab,
    words(0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
    words(nameOf('PrgCode'), 1, 6, 0, programAt, codeSize, 0, 0, 4, 0),
    words(nameOf('.symtab'), 2, 0, 0, symtabAt, symtab.length, 3, 1, 4, 16),
    words(nameOf('.strtab'), 3, 0, 0, strtabAt, strtab.length, 0, 0, 1, 0),
  ]);
}
