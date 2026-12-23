import { expect, test } from '@playwright/test';
import { fakeFlm } from './flm.ts';

test('target picker searches the registry, shows chip info, imports YAML', async ({ page }) => {
  // Heavy for a UI test: it needs a connected client for the chip registry, so the page loads the
  // 10 MB fake-probe worker and runs a fake flash first. That fits comfortably on a developer
  // machine and not always on a shared CI runner, where the default budget timed out mid-test.
  test.slow();
  await page.goto('/?auto=1&transport=webusb&fake=1');
  await expect(page.locator('#log')).toContainText('AUTORUN_DONE', { timeout: 45_000 });
  const picker = page.locator('probe-target-picker');
  await expect(picker).toContainText(/\d+ families/);
  await picker.locator('input[type=text]').fill('mcxa153');
  const row = picker.locator('li', { hasText: 'MCXA153' }).first();
  await row.click();
  await expect(page.locator('#chip')).toHaveValue('MCXA153');
  await expect(picker).toContainText('PROGRAM_FLASH');
  await expect(picker).toContainText('Nvm');
  // Import a renamed copy of the MCXA family; it must show up in the registry.
  // The importer is a no-op without a client, and a file input's change event is lost if the
  // element is re-rendered under it — so check it is live, then that the handler actually ran.
  const fileInput = picker.locator('input[type=file]');
  await expect(fileInput).toBeEnabled();
  await fileInput.setInputFiles('apps/flash/public/targets/test-family.yaml');
  await expect(picker).toContainText(/reading test-family.yaml|imported test-family.yaml/);
  await expect(picker).toContainText(/imported test-family.yaml: 1 new family/);
  await picker.locator('input[type=text]').fill('MCXA153-imported');
  await expect(picker.locator('li', { hasText: 'MCXA153-imported' })).toHaveCount(1);
});

test('target picker imports a CMSIS pack and lists its families', async ({ page }) => {
  // Same reason as above: the registry needs a connected client.
  test.slow();
  await page.goto('/?auto=1&transport=webusb&fake=1');
  await expect(page.locator('#log')).toContainText('AUTORUN_DONE', { timeout: 45_000 });

  const picker = page.locator('probe-target-picker');
  const fileInput = picker.locator('input[type=file]');
  await expect(fileInput).toBeEnabled();

  // A pack is not loaded wholesale: its families are listed for the user to choose from,
  // because a real vendor DFP carries dozens.
  await fileInput.setInputFiles('apps/flash/public/targets/minimal.pack');
  await expect(picker).toContainText('1 family — choose what to load');
  const pending = picker.locator('#pending li');
  await expect(pending).toHaveCount(1);
  await expect(pending.first()).toContainText('ProbeWebTest');
  await expect(pending.first()).toContainText('1 chip');

  await pending.first().click();
  await expect(picker).toContainText(/imported ProbeWebTest \(minimal.pack\): 1 new family/);

  // And the chip is now in the registry, which is the whole point.
  await picker.locator('input[type=text]').fill('ProbeWebTestChip');
  await expect(picker.locator('li', { hasText: 'ProbeWebTestChip' })).toHaveCount(1);
});

test('target picker reports a wrong file as a readable error', async ({ page }) => {
  test.slow();
  await page.goto('/?auto=1&transport=webusb&fake=1');
  await expect(page.locator('#log')).toContainText('AUTORUN_DONE', { timeout: 45_000 });

  const picker = page.locator('probe-target-picker');
  await expect(picker.locator('input[type=file]')).toBeEnabled();
  // Picking the wrong file is the common mistake; the typed fault has to surface as a
  // sentence, not a stack trace.
  await picker.locator('input[type=file]').setInputFiles({
    name: 'not-really.pack',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from('this is not a zip'),
  });
  await expect(picker).toContainText(/import failed:.*not a readable \.pack archive/);
});

test('target picker finds a board online and imports only its chip', async ({ page }) => {
  test.slow();
  // Both services are mocked: the suite must not depend on someone else's uptime.
  const pack = { vendor: 'Test', name: 'Test_DFP', version: '1.0.0' };
  const requests: string[] = [];
  const cors = { 'access-control-allow-origin': '*' };
  await page.route('https://solar-search.api.keil.arm.com/**', (route) => {
    requests.push('boards');
    return route.fulfill({
      headers: cors,
      json: {
        data: {
          boards: [
            { id: 'new', name: 'Novel Board', description: '', detect_code: null, devices: [{ name: 'OnlineChip', source_pack_id: pack }] },
            { id: 'known', name: 'Known Board', description: '', detect_code: null, devices: [{ name: 'nRF52840_xxAA', source_pack_id: pack }] },
            { id: 'gone', name: 'Gone Board', description: '', detect_code: null, devices: [{ name: 'GoneChip', source_pack_id: { ...pack, name: 'Gone_DFP' } }] },
          ],
        },
      },
    });
  });
  await page.route('https://pack-content.cmsis.io/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    requests.push(path);
    if (path !== '/Test/Test_DFP/1.0.0/Test.Test_DFP.pdsc') return route.fulfill({ status: 404 });
    return route.fulfill({
      headers: cors,
      body: `<package schemaVersion="1.7.2"><vendor>Test</vendor><name>Test_DFP</name><description>t</description><url>https://example.com/</url>
        <releases><release version="1.0.0" date="2026-01-01">first</release></releases>
        <devices><family Dfamily="nRF52 Series" Dvendor="Test:0">
          <processor Dcore="Cortex-M4" DcoreVersion="r0p1" Dfpu="0" Dmpu="0" Dendian="Little-endian"/>
          <memory name="FLASH" access="rx" start="0x0" size="0x10000" startup="1" default="1"/>
          <memory name="SRAM" access="rwx" start="0x20000000" size="0x4000" default="1"/>
          <device Dname="OnlineChip"/><device Dname="OtherChip"/>
        </family></devices></package>`,
    });
  });

  await page.goto('/?auto=1&transport=webusb&fake=1');
  await expect(page.locator('#log')).toContainText('AUTORUN_DONE', { timeout: 45_000 });
  const picker = page.locator('probe-target-picker');
  const search = picker.locator('input[type=text]');
  const boards = picker.locator('#boards li');
  expect(requests).toEqual([]);

  await picker.getByRole('button', { name: 'find a board' }).click();
  await expect(picker).toContainText('3 boards');

  // A chip probe-rs ships is selected without a download.
  await search.fill('known board');
  await boards.click();
  await expect(page.locator('#chip')).toHaveValue('nRF52840_xxAA');
  expect(requests).toEqual(['boards']);

  await search.fill('novel');
  await boards.click();
  await expect(page.locator('#chip')).toHaveValue('OnlineChip');
  await expect(picker).toContainText('imported nRF52 Series (OnlineChip): 1 new family');
  await expect(picker).toContainText('cannot be flashed');
  await search.fill('OtherChip');
  await expect(picker).toContainText('no match');
  // The built-in family that shares the pack's family name is still there.
  await search.fill('nRF52840_xxAA');
  await expect(picker.locator('li', { hasText: 'nRF52840_xxAA' }).first()).toBeVisible();

  await search.fill('gone');
  await boards.click();
  await expect(picker).toContainText(/import failed: could not download Test\.Gone_DFP\.pdsc/);
});

test('target picker asks which flash algorithm fits a board with external flash', async ({ page }) => {
  test.slow();
  const pack = { vendor: 'Test', name: 'Ext_DFP', version: '1.0.0' };
  const cors = { 'access-control-allow-origin': '*' };
  await page.route('https://solar-search.api.keil.arm.com/**', (route) =>
    route.fulfill({
      headers: cors,
      json: { data: { boards: [{ id: 'x', name: 'FRDM-EXT1', description: '', detect_code: null, devices: [{ name: 'ExtChip', source_pack_id: pack }] }] } },
    }),
  );
  // The chip lists no flash of its own, and both algorithms claim to be the default for it.
  const flash = { start: 0x0800_0000, size: 0x40_0000 };
  const files: Record<string, string | Buffer> = {
    'Test.Ext_DFP.pdsc': `<package schemaVersion="1.7.2"><vendor>Test</vendor><name>Ext_DFP</name><description>t</description><url>https://example.com/</url>
      <releases><release version="1.0.0" date="2026-01-01">first</release></releases>
      <devices><family Dfamily="Ext Series" Dvendor="Test:0">
        <processor Dcore="Cortex-M33" DcoreVersion="r0p4" Dfpu="0" Dmpu="0" Dendian="Little-endian"/>
        <memory name="SRAM" access="rwx" start="0x20000000" size="0x10000" default="1"/>
        <algorithm name="Flash/Generic.FLM" start="0x08000000" size="0x400000" RAMstart="0x20000000" RAMsize="0x1000" default="1"/>
        <algorithm name="Flash/Ext_FRDM.FLM" start="0x08000000" size="0x400000" RAMstart="0x20000000" RAMsize="0x1000" default="1"/>
        <device Dname="ExtChip"/>
      </family></devices></package>`,
    'Flash/Generic.FLM': fakeFlm({ ...flash, code: 1 }),
    'Flash/Ext_FRDM.FLM': fakeFlm({ ...flash, code: 2 }),
  };
  await page.route('https://pack-content.cmsis.io/**', (route) => {
    const body = files[new URL(route.request().url()).pathname.replace('/Test/Ext_DFP/1.0.0/', '')];
    return body ? route.fulfill({ headers: cors, body }) : route.fulfill({ status: 404 });
  });

  await page.goto('/?auto=1&transport=webusb&fake=1');
  await expect(page.locator('#log')).toContainText('AUTORUN_DONE', { timeout: 45_000 });
  const picker = page.locator('probe-target-picker');
  await picker.getByRole('button', { name: 'find a board' }).click();
  await picker.locator('input[type=text]').fill('frdm-ext');
  await picker.locator('#boards li').click();

  // The one named like the board is suggested, and nothing is loaded until it is confirmed.
  const choice = picker.locator('#choose');
  await expect(choice).toContainText('0x8000000…0x8400000');
  await expect(choice.locator('option')).toHaveText(['generic', 'ext_frdm']);
  await expect(choice.locator('select')).toHaveValue('ext_frdm');
  await expect(page.locator('#chip')).not.toHaveValue('ExtChip');

  await choice.getByRole('button', { name: 'load with this algorithm' }).click();
  await expect(page.locator('#chip')).toHaveValue('ExtChip');
  await expect(choice).toHaveCount(0);
  await expect(picker).toContainText('imported Ext Series (ExtChip): 1 new family');
  await expect(picker).toContainText('FLASH_08000000');
});
