import { join } from 'node:path';
import { repositoryRoot } from '../../../../paths.js';
import type { StartupOptions } from '../../../../startup.js';
import { loadN64Cartridge } from '../../../../systems/n64/cartridge.js';

export function loadQuake64Cartridge(options: StartupOptions = {}) {
  return loadN64Cartridge(
    join(repositoryRoot, 'src/games/n64/quake64/recipe.json'),
    join(repositoryRoot, 'roms/n64/quake64'),
    { ...options, diagnosticCode: 'QUAKE64_CARTRIDGE' },
  );
}
