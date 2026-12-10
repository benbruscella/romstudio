import { join } from 'node:path';
import { repositoryRoot } from '../../../../paths.js';
import type { StartupOptions } from '../../../../startup.js';
import { loadN64Cartridge } from '../../../../systems/n64/cartridge.js';

export async function loadDk64Cartridge(options: StartupOptions = {}) {
  const loaded = await loadN64Cartridge(
    join(repositoryRoot, 'src/games/n64/dk64/recipe.json'),
    join(repositoryRoot, 'roms/n64/dk64'),
    { ...options, diagnosticCode: 'DK64_CARTRIDGE', requireBootImem: true },
  );
  return { ...loaded, bootImem: loaded.bootImem! };
}
