import type { CatalogGame } from '../../build/site.js';
import type { LearningMaterial } from '../../build/learn.js';
import { codeExplorer, structuredRoutines } from './code.js';
import { historyRouter, libraryRoute } from './router.js';
import {
  identifyMedia,
  n64CanonicalBytes,
  snesCanonicalBytes,
  sha256Hex,
  type KnownMedia,
} from './identify.js';

interface System {
  id: string;
  name: string;
  description: string;
}

const items = document.querySelector<HTMLElement>('#items')!,
  heading = document.querySelector<HTMLElement>('#heading')!,
  description = document.querySelector<HTMLElement>('#description')!,
  eyebrow = document.querySelector<HTMLElement>('#eyebrow')!,
  crumbs = document.querySelector<HTMLElement>('#breadcrumbs')!,
  heroStats = document.querySelector<HTMLElement>('#hero-stats')!,
  filterBar = document.querySelector<HTMLElement>('#filter-bar')!,
  searchInput = document.querySelector<HTMLInputElement>('#search')!,
  topnav = document.querySelector<HTMLElement>('#topnav')!;

// app.js sits at the site root, so its folder is the base: "/" on a domain,
// "/romstudio/" on a GitHub project site, wherever the site is served.
const base = new URL('./', import.meta.url).pathname;
const url = (path = '') => base + path;

/** Relative links (the page's own, and Learn chapters') point at the site
 * base, not at whatever deep route the address bar shows. */
function resolveLinks(root: ParentNode): void {
  for (const anchor of Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
    const href = anchor.getAttribute('href')!;
    if (!/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(href)) {
      anchor.setAttribute('href', url(href.replace(/^\.\//, '')));
    }
  }
}
resolveLinks(document);

const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  className?: string,
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (text) {
    node.textContent = text;
  }
  if (className) {
    node.className = className;
  }
  return node;
};

const link = (text: string, path: string, className = '') => {
  const node = element('a', text, className);
  node.href = url(path);
  return node;
};

const playLabel = (game: CatalogGame): string => (game.experimental ? 'Try study' : 'Play');

const systemShort: Record<string, string> = {
  n64: 'N64',
  snes: 'SNES',
  nes: 'NES',
  c64: 'C64',
};

const systemOrder: Record<string, number> = {
  n64: 0,
  snes: 1,
  nes: 2,
  c64: 3,
};

function showCurrentChapter(): void {
  const navigation = items.querySelector<HTMLElement>('.chapters');
  const current = navigation?.querySelector<HTMLElement>('[aria-current="page"]');
  if (navigation && current && navigation.scrollWidth > navigation.clientWidth) {
    current.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

let chapterWidth = items.clientWidth;
const chapterResize = new ResizeObserver(() => {
  if (items.clientWidth !== chapterWidth) {
    chapterWidth = items.clientWidth;
    showCurrentChapter();
  }
});
chapterResize.observe(items);

let revision = 0;
let searchQuery = '';
// Play and Desk share one game frame, so switching keeps the running game.
let liveFrame: { key: string; view: HTMLElement; frame: HTMLIFrameElement } | undefined;

try {
  const redirect = new URLSearchParams(location.search).get('route');
  if (redirect) {
    const destination = new URL(redirect, location.origin);
    if (destination.origin === location.origin && libraryRoute(destination.pathname, base)) {
      history.replaceState(null, '', destination);
    }
  }
  const response = await fetch(url('catalog.json'));
  if (!response.ok) {
    throw new Error('The game catalog is unavailable.');
  }
  const catalog = (await response.json()) as { systems: System[]; games: CatalogGame[] };
  const orderedGames = [...catalog.games].sort(
    (a, b) =>
      Number(b.runnable && !b.experimental) - Number(a.runnable && !a.experimental) ||
      (systemOrder[a.system] ?? 9) - (systemOrder[b.system] ?? 9) ||
      a.name.localeCompare(b.name),
  );

  function syncTopnav(active: string): void {
    for (const anchor of Array.from(topnav.querySelectorAll<HTMLAnchorElement>('a[data-nav]'))) {
      const isCurrent = anchor.dataset.nav === active;
      anchor.classList.toggle('active', isCurrent);
      if (isCurrent) {
        anchor.setAttribute('aria-current', 'page');
      } else {
        anchor.removeAttribute('aria-current');
      }
    }
  }

  const isTouchDevice = () => window.matchMedia?.('(hover: none), (pointer: coarse)').matches;
  const previewObserver =
    typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              const card = entry.target as HTMLElement;
              const previewImg = card.querySelector<HTMLImageElement>('.card-art-preview');
              if (!previewImg) {
                continue;
              }
              if (entry.isIntersecting && entry.intersectionRatio >= 0.55) {
                if (!previewImg.src && previewImg.dataset.previewSrc) {
                  previewImg.src = previewImg.dataset.previewSrc;
                }
                card.classList.add('is-previewing');
              } else {
                card.classList.remove('is-previewing');
              }
            }
          },
          { threshold: [0.2, 0.55] },
        )
      : undefined;

  function renderGameCard(game: CatalogGame, systemMap: Map<string, System>): HTMLElement {
    const sys = systemMap.get(game.system);
    const primaryHref = game.runnable
      ? `${game.system}/${game.id}`
      : `${game.system}/${game.id}/learn`;
    const card = element('article', undefined, `card game-card sys-${game.system}`);
    if (!game.runnable) {
      card.classList.add('pending');
    }
    if (game.preview) {
      card.classList.add('has-preview');
    }

    const media = link('', primaryHref, 'card-media');
    media.setAttribute('aria-label', `${game.runnable ? 'Play' : 'Learn about'} ${game.name}`);
    if (game.image) {
      const backdrop = element('img', undefined, 'card-art-bg');
      backdrop.src = url(game.image);
      backdrop.alt = '';
      backdrop.loading = 'lazy';
      backdrop.setAttribute('aria-hidden', 'true');
      const image = element('img', undefined, 'card-art-fg');
      image.src = url(game.image);
      image.alt = `${game.name} screenshot`;
      image.loading = 'lazy';
      media.append(backdrop, image);
    } else {
      const symbol = element('span', systemShort[game.system] ?? '▦', 'symbol');
      media.append(symbol);
    }

    if (game.preview) {
      const previewImg = element('img', undefined, 'card-art-preview');
      previewImg.dataset.previewSrc = url(game.preview);
      previewImg.alt = '';
      previewImg.setAttribute('aria-hidden', 'true');
      media.append(previewImg);

      const startPreview = () => {
        if (!previewImg.src && previewImg.dataset.previewSrc) {
          previewImg.src = previewImg.dataset.previewSrc;
        }
        card.classList.add('is-previewing');
      };
      const stopPreview = () => {
        card.classList.remove('is-previewing');
      };
      card.addEventListener('pointerenter', (event) => {
        if (event.pointerType !== 'touch') {
          startPreview();
        }
      });
      card.addEventListener('pointerleave', (event) => {
        if (event.pointerType !== 'touch') {
          stopPreview();
        }
      });
      card.addEventListener('focusin', startPreview);
      card.addEventListener('focusout', (event) => {
        if (!card.contains(event.relatedTarget as Node | null)) {
          stopPreview();
        }
      });
      card.addEventListener('touchstart', startPreview, { passive: true });
      if (isTouchDevice() && previewObserver) {
        previewObserver.observe(card);
      }
    }

    const sheen = element('div', undefined, 'card-scanlines');
    sheen.setAttribute('aria-hidden', 'true');
    media.append(sheen);

    const badgeRow = element('div', undefined, 'card-badges');
    const leftBadges = element('div', undefined, 'card-badges-group');
    const sysPill = element(
      'span',
      systemShort[game.system] ?? game.system.toUpperCase(),
      `sys-pill sys-${game.system}`,
    );
    leftBadges.append(sysPill);
    if (game.system === 'n64' && game.runnable) {
      leftBadges.append(element('span', 'HD 16:9', 'feature-pill'));
    }
    const statusPill = element(
      'span',
      game.runnable && !game.experimental ? 'Playable' : game.status,
      `status-pill ${game.runnable && !game.experimental ? 'is-ready' : 'is-study'}`,
    );
    badgeRow.append(leftBadges, statusPill);
    media.append(badgeRow);

    if (game.runnable) {
      const overlay = element('div', undefined, 'play-overlay');
      if (game.preview) {
        overlay.append(element('span', 'LIVE PREVIEW', 'preview-live-pill'));
      }
      overlay.append(element('span', `▶ ${playLabel(game)}`, 'play-overlay-pill'));
      media.append(overlay);
    }

    const body = element('div', undefined, 'card-body');
    const titleEl = element('h2');
    titleEl.append(link(game.name, primaryHref, 'card-title-link'));
    const subtitle = element('p', sys?.name ?? game.system.toUpperCase(), 'card-platform');
    body.append(titleEl, subtitle);

    if (game.controls) {
      const controls = element('div', undefined, 'card-controls');
      controls.title = game.controls;
      const parts = game.controls.split(' · ').slice(0, 4);
      for (const part of parts) {
        const colon = part.indexOf(':');
        const chip = element('span', undefined, 'control-chip');
        if (colon > 0) {
          chip.append(
            element('kbd', part.slice(0, colon).trim()),
            document.createTextNode(part.slice(colon + 1).trim()),
          );
        } else {
          chip.textContent = part;
        }
        controls.append(chip);
      }
      body.append(controls);
    }

    const actions = element('div', undefined, 'card-actions');
    if (game.runnable) {
      actions.append(link(`▶ ${playLabel(game)}`, `${game.system}/${game.id}`, 'play-link'));
      actions.append(link('Desk', `${game.system}/${game.id}/desk`, 'secondary-link'));
    }
    actions.append(link('Learn', `${game.system}/${game.id}/learn`, 'secondary-link'));
    body.append(actions);

    card.append(media, body);
    return card;
  }

  function renderFilterBar(activeSystem: System | undefined, matchCount: number): void {
    filterBar.replaceChildren();
    filterBar.hidden = false;

    const pills = element('div', undefined, 'platform-pills');
    pills.setAttribute('role', 'navigation');
    pills.setAttribute('aria-label', 'Filter by platform');

    const allPill = link('', '', `filter-pill${!activeSystem ? ' active' : ''}`);
    allPill.append(
      element('span', 'All Games'),
      element('span', String(orderedGames.length), 'pill-count'),
    );
    pills.append(allPill);

    for (const sys of catalog.systems) {
      const count = orderedGames.filter((g) => g.system === sys.id).length;
      const pill = link(
        '',
        sys.id,
        `filter-pill sys-${sys.id}${activeSystem?.id === sys.id ? ' active' : ''}`,
      );
      pill.append(
        element('span', '', 'pill-dot'),
        element('span', sys.name),
        element('span', String(count), 'pill-count'),
      );
      pills.append(pill);
    }

    const summary = element(
      'span',
      searchQuery
        ? `${matchCount} match${matchCount === 1 ? '' : 'es'} for “${searchQuery}”`
        : `${matchCount} game${matchCount === 1 ? '' : 's'}`,
      'filter-summary',
    );
    filterBar.append(pills, summary);
  }

  function renderCatalogView(activeSystem: System | undefined): void {
    const systemMap = new Map(catalog.systems.map((s) => [s.id, s]));
    const q = searchQuery.trim().toLowerCase();
    const scoped = activeSystem
      ? orderedGames.filter((g) => g.system === activeSystem.id)
      : orderedGames;
    const filtered = q
      ? scoped.filter((g) => {
          const sys = systemMap.get(g.system);
          const haystack = [g.name, g.id, g.system, sys?.name ?? '', g.controls ?? '', g.status]
            .join(' ')
            .toLowerCase();
          return haystack.includes(q);
        })
      : scoped;

    renderFilterBar(activeSystem, filtered.length);

    if (filtered.length === 0) {
      const empty = element('div', undefined, 'empty-state');
      empty.append(
        element('h2', `No games matched “${searchQuery}”.`),
        element(
          'p',
          activeSystem
            ? `Try clearing the search or checking all platforms.`
            : `Try searching by title (Super Mario, Donkey Kong, Tetris, Lemmings) or platform (N64, NES, C64).`,
        ),
      );
      const actions = element('div', undefined, 'empty-actions');
      const clearBtn = element('button', 'Clear search', 'play-link');
      clearBtn.type = 'button';
      clearBtn.addEventListener('click', () => {
        searchQuery = '';
        searchInput.value = '';
        render();
      });
      actions.append(clearBtn);
      if (activeSystem) {
        actions.append(link('Browse all platforms', '', 'secondary-link'));
      }
      empty.append(actions);
      items.append(empty);
      return;
    }

    for (const game of filtered) {
      items.append(renderGameCard(game, systemMap));
    }

    // Platform directory & ROM Desk strip at the bottom of the main catalog.
    if (!activeSystem && !q) {
      const directory = element('section', undefined, 'directory-strip');
      directory.setAttribute('aria-label', 'Platforms and tools');

      const dirHead = element('div', undefined, 'section-head');
      dirHead.append(
        element('h2', 'Browse by platform'),
        element('span', `${catalog.systems.length} hardware architectures`, 'section-meta'),
      );
      directory.append(dirHead);

      const sysGrid = element('div', undefined, 'platform-grid');
      for (const sys of catalog.systems) {
        const games = orderedGames.filter((g) => g.system === sys.id);
        const ready = games.filter((g) => g.runnable && !g.experimental).length;
        const card = link('', sys.id, `platform-card sys-${sys.id}`);
        const badge = element(
          'span',
          systemShort[sys.id] ?? sys.id.toUpperCase(),
          `platform-emblem sys-${sys.id}`,
        );
        const copy = element('div', undefined, 'platform-card-copy');
        copy.append(
          element('h3', sys.name),
          element('p', sys.description),
          element(
            'span',
            `${ready} playable game${ready === 1 ? '' : 's'} →`,
            'platform-card-meta',
          ),
        );
        card.append(badge, copy);
        sysGrid.append(card);
      }
      directory.append(sysGrid);

      const deskBanner = link('', 'desk', 'desk-banner');
      const deskCopy = element('div', undefined, 'desk-banner-copy');
      deskCopy.append(
        element('span', 'ROM DESK', 'eyebrow'),
        element('h3', 'Have the original cartridge or disk?'),
        element(
          'p',
          'Hash local ROM files client-side with SHA-256 — never uploaded — and jump straight into ROM Desk.',
        ),
      );
      deskBanner.append(deskCopy, element('span', 'Identify media →', 'desk-banner-cta'));
      directory.append(deskBanner);

      items.append(directory);
    }
  }

  async function learn(
    game: CatalogGame,
    chapter: string | undefined,
    version: number,
  ): Promise<void> {
    const response = await fetch(url(game.learning));
    if (!response.ok) {
      throw new Error('Learning material is unavailable.');
    }
    const material = (await response.json()) as LearningMaterial;
    if (version !== revision) {
      return;
    }
    const view = element('div', undefined, 'learn-view');
    const navigation = element('nav', undefined, 'chapters');
    navigation.setAttribute('aria-label', 'Game chapters');
    const current =
      material.chapters.find((item) => item.slug === chapter) ?? material.chapters[0]!;
    const sources = game.codeDirectory
      ? [
          {
            id: 'cpu',
            label: game.codeSources?.length ? 'CPU assembly → TypeScript' : 'Assembly → TypeScript',
            directory: game.codeDirectory,
            chapter: 'code',
          },
          ...(game.codeSources ?? []).map((source) => ({
            ...source,
            chapter: 'code-' + source.id,
          })),
        ]
      : [];
    const selectedSource = sources.find((source) => source.chapter === chapter);
    const routinesSelected = chapter === 'routines' && Boolean(game.structuredRoutines);
    for (const item of material.chapters) {
      const anchor = link(item.title, `${game.system}/${game.id}/learn/${item.slug}`);
      if (item === current && !selectedSource && !routinesSelected) {
        anchor.setAttribute('aria-current', 'page');
      }
      navigation.append(anchor);
    }
    for (const source of sources) {
      const explorerLink = link(source.label, `${game.system}/${game.id}/learn/${source.chapter}`);
      if (source === selectedSource) {
        explorerLink.setAttribute('aria-current', 'page');
      }
      navigation.append(explorerLink);
    }
    if (game.structuredRoutines) {
      const routinesLink = link('Structured routines', `${game.system}/${game.id}/learn/routines`);
      if (routinesSelected) {
        routinesLink.setAttribute('aria-current', 'page');
      }
      navigation.append(routinesLink);
    }
    if (routinesSelected) {
      const routinesView = await structuredRoutines(url(game.structuredRoutines));
      if (version !== revision) {
        return;
      }
      view.append(navigation, routinesView);
      items.append(view);
      requestAnimationFrame(showCurrentChapter);
      return;
    }
    if (selectedSource) {
      const explorer = await codeExplorer(url(selectedSource.directory));
      if (version !== revision) {
        return;
      }
      view.append(navigation, explorer);
      items.append(view);
      requestAnimationFrame(showCurrentChapter);
      return;
    }
    const article = element('article', undefined, 'prose');
    article.innerHTML = current.html;
    resolveLinks(article);
    if (material.code.length) {
      article.append(element('h2', 'Read the source'));
      for (const source of material.code) {
        const detail = element('details'),
          summary = element('summary', source.name),
          pre = element('pre'),
          code = element('code', source.text);
        pre.append(code);
        detail.append(summary, element('p', source.purpose), pre);
        article.append(detail);
      }
    }
    if (game.codeDirectory) {
      article.append(
        link(
          'Read the generated original-instruction TypeScript ↗',
          game.codeDirectory + 'program.ts',
        ),
      );
    }
    view.append(navigation, article);
    items.append(view);
    requestAnimationFrame(showCurrentChapter);
  }

  function identifyPage(): void {
    syncTopnav('desk');
    filterBar.hidden = true;
    heroStats.replaceChildren();
    heading.textContent = 'Identify original media';
    eyebrow.textContent = 'ROM DESK';
    description.textContent =
      'Choose original files. They are hashed with SHA-256 in this browser and never uploaded. An exact match opens that game in ROM Desk; other files are never run.';
    document.title = 'Identify ROM · ROM Studio';
    crumbs.append(link('← All Games', ''));
    const known: KnownMedia[] = catalog.games.flatMap((game) =>
      (game.identities ?? []).map((identity) => ({
        game: game.id,
        system: game.system,
        name: identity.name,
        title: game.name,
        sha256: identity.sha256,
        ...(identity.canonicalSha256 ? { canonicalSha256: identity.canonicalSha256 } : {}),
      })),
    );
    const panel = element('section', undefined, 'identify');
    const dropzone = element('label', undefined, 'identify-dropzone');
    dropzone.append(
      element('span', 'Select ROM or disk images', 'dropzone-title'),
      element(
        'span',
        'Supports .z64, .v64, .n64, .sfc, .smc, .nes, .d64, or raw ROM chips · Max 64 MiB',
        'dropzone-sub',
      ),
    );
    const input = element('input');
    input.type = 'file';
    input.multiple = true;
    dropzone.append(input);
    const results = element('ul', undefined, 'identify-results');
    results.setAttribute('aria-live', 'polite');
    input.addEventListener('change', async () => {
      results.replaceChildren();
      for (const file of Array.from(input.files ?? [])) {
        const item = element('li');
        results.append(item);
        if (file.size > 67108864) {
          item.textContent = `${file.name}: larger than any supported medium; not read.`;
          continue;
        }
        item.textContent = `${file.name}: hashing…`;
        const bytes = new Uint8Array(await file.arrayBuffer());
        const canonical = n64CanonicalBytes(bytes) ?? snesCanonicalBytes(bytes);
        const result = identifyMedia(
          file.name,
          bytes,
          await sha256Hex(bytes),
          known,
          canonical ? await sha256Hex(canonical) : undefined,
        );
        item.replaceChildren();
        item.append(
          element('strong', file.name),
          ` · ${result.format} · SHA-256 ${result.sha256.slice(0, 16)}… `,
        );
        if (result.kind === 'exact') {
          const game = catalog.games.find(
            (entry) => entry.id === result.match!.game && entry.system === result.match!.system,
          )!;
          item.append(`Matches ${game.name} (${result.match!.name}). `);
          item.append(
            game.runnable
              ? link('Open in ROM Desk', `${game.system}/${game.id}/desk`, 'play-link inline-cta')
              : link('Learn', `${game.system}/${game.id}/learn`, 'secondary-link inline-cta'),
          );
        } else if (result.kind === 'other-release') {
          const supported = known
            .filter((entry) => entry.game === result.game!.id)
            .map((entry) => entry.name);
          item.append(
            `This looks like ${result.game!.title}${result.hint ? ` (“${result.hint}”)` : ''}, but it is not the supported release. Supported: ${supported.join(', ')}. It will not be run.`,
          );
        } else {
          item.append(
            'Not a supported game. Unknown binaries are never run: each game needs a checked study.',
          );
        }
      }
    });
    const supported = element('details', undefined, 'identify-supported');
    supported.append(element('summary', `Supported media (${known.length} pinned files)`));
    const list = element('ul');
    for (const entry of known) {
      list.append(element('li', `${entry.title}: ${entry.name} · ${entry.sha256}`));
    }
    supported.append(list);
    panel.append(dropzone, results, supported);
    items.append(panel);
  }

  function render(): void {
    const version = ++revision,
      route = libraryRoute(location.pathname, base);
    const system = catalog.systems.find((item) => item.id === route?.system);
    const game = catalog.games.find(
      (item) => item.system === system?.id && item.id === route?.game,
    );
    const playing = !!game && (route?.view === 'play' || route?.view === 'desk') && game.runnable;
    const desk = playing && route?.view === 'desk';
    const key = game ? `${game.system}/${game.id}` : '';
    document.body.classList.toggle('playing', playing);
    document.body.classList.toggle('desk', desk);
    document.body.classList.toggle('learning', !!game && !playing);
    document.body.classList.toggle('catalog', !game && route?.view !== 'identify');

    if (playing && liveFrame?.key === key) {
      // Keep the frame attached: moving or re-adding an iframe reloads it.
      for (const child of Array.from(items.children)) {
        if (child !== liveFrame.view) {
          child.remove();
        }
      }
    } else {
      items.replaceChildren();
      liveFrame = undefined;
    }
    crumbs.replaceChildren();
    heroStats.replaceChildren();

    if (route?.view === 'identify') {
      identifyPage();
      return;
    }
    if (!route || (route.system && !system) || (route.game && !game)) {
      syncTopnav('');
      filterBar.hidden = true;
      heading.textContent = 'Page not found.';
      eyebrow.textContent = 'ROM STUDIO';
      description.textContent = 'Return to the game catalog to browse playable titles.';
      const back = element('div', undefined, 'empty-state');
      back.append(link('← Back to All Games', '', 'play-link'));
      items.append(back);
      return;
    }

    syncTopnav(system ? system.id : 'all');

    if (system) {
      crumbs.append(link('← All Games', ''));
      if (game) {
        crumbs.append(
          link(systemShort[system.id] ?? system.name, system.id, `sys-pill sys-${system.id}`),
        );
      }
    }
    if (game) {
      const tabs = element('span', undefined, 'view-tabs');
      if (game.runnable) {
        tabs.append(
          link(
            `▶ ${playLabel(game)}`,
            `${system!.id}/${game.id}`,
            playing && !desk ? 'active' : '',
          ),
        );
        tabs.append(link('ROM Desk', `${system!.id}/${game.id}/desk`, desk ? 'active' : ''));
      }
      tabs.append(link('Learn', `${system!.id}/${game.id}/learn`, playing ? '' : 'active'));
      crumbs.append(element('span', game.name, 'crumb-title'), tabs);
      if (game.experimental) {
        const badge = element('span', 'Experimental study', 'study-label');
        badge.title = 'Only documented routes are verified. This is not a release-ready game.';
        crumbs.insertBefore(badge, tabs);
      }
    }

    if (game) {
      filterBar.hidden = true;
      heading.textContent = game.name;
      eyebrow.textContent = desk ? 'ROM DESK' : 'LEARN THE GAME';
      description.textContent =
        'Original instructions, recovered explanations, and the evidence connecting them.';
      document.title = `${game.name} · ROM Studio`;
      if (!playing) {
        void learn(game, route.chapter, version).catch((error) => {
          if (version === revision) {
            description.textContent = String(error);
          }
        });
        return;
      }
      if (liveFrame?.key === key) {
        liveFrame.frame.contentWindow?.postMessage(
          { type: 'rom-studio-view', view: desk ? 'desk' : 'play' },
          location.origin,
        );
        return;
      }
      const view = element('div', undefined, 'game-view');
      const frame = element('iframe');
      liveFrame = { key, view, frame };
      frame.addEventListener('load', () => {
        const doc = frame.contentDocument;
        if (!doc?.body) {
          return;
        }
        doc.body.classList.add('embedded');
        const status = doc.querySelector('#status'),
          aside = doc.querySelector('aside');
        if (status && aside) {
          aside.prepend(status);
        }
        const css = doc.createElement('link');
        css.rel = 'stylesheet';
        css.href = new URL(url('player-embed.css'), location.origin).href;
        doc.head.append(css);
      });
      frame.src = url(game.entry!) + (desk ? '?embed=1&desk=1' : '?embed=1');
      frame.title = game.name;
      frame.allow = 'autoplay; fullscreen; gamepad';
      frame.allowFullscreen = true;
      view.append(frame);
      items.append(view);
      return;
    }

    // Catalog view: homepage (all games) or platform view (/n64, /nes, /c64).
    const readyCount = orderedGames.filter((g) => g.runnable && !g.experimental).length;
    if (system) {
      const sysCount = orderedGames.filter((g) => g.system === system.id && g.runnable).length;
      eyebrow.textContent = `${systemShort[system.id] ?? system.id.toUpperCase()} PLATFORM`;
      heading.textContent = system.name;
      description.textContent = system.description;
      document.title = `${system.name} · ROM Studio`;
      heroStats.append(
        element('span', `${sysCount} playable`, `stat-pill sys-${system.id}`),
        element('span', 'Verified static code', 'stat-pill'),
      );
    } else {
      eyebrow.textContent = 'BROWSER-NATIVE RETRO PORTS';
      heading.textContent = 'Play classic ROMs right in your browser.';
      description.textContent =
        'Original cartridge and disk instructions translated to TypeScript, verified against hardware models, and playable with zero installs.';
      document.title = 'ROM Studio · Play Classic Games in Your Browser';
      heroStats.append(
        element('span', `${readyCount} playable games`, 'stat-pill is-accent'),
        element('span', `${catalog.systems.length} platforms`, 'stat-pill'),
        element('span', 'No Emscripten', 'stat-pill'),
      );
    }
    renderCatalogView(system);
  }

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    const route = libraryRoute(location.pathname, base);
    if (route?.game || route?.view === 'identify') {
      history.pushState(null, '', url(''));
    }
    render();
  });

  document.addEventListener('keydown', (event) => {
    if (document.body.classList.contains('playing')) {
      return;
    }
    if (
      event.key === '/' &&
      !(event.target instanceof Element && event.target.closest('input,textarea,select'))
    ) {
      event.preventDefault();
      searchInput.focus();
      searchInput.select();
    } else if (event.key === 'Escape' && document.activeElement === searchInput) {
      if (searchQuery) {
        searchQuery = '';
        searchInput.value = '';
        render();
      }
      searchInput.blur();
    }
  });

  // The game page's own Desk button asks the library to change the route.
  window.addEventListener('message', (event) => {
    const data = event.data as { type?: string; view?: string };
    if (
      event.origin !== location.origin ||
      !liveFrame ||
      event.source !== liveFrame.frame.contentWindow ||
      data?.type !== 'rom-studio-navigate' ||
      (data.view !== 'desk' && data.view !== 'play')
    ) {
      return;
    }
    history.pushState(null, '', url(liveFrame.key + (data.view === 'desk' ? '/desk' : '')));
    render();
  });
  historyRouter(base, render);
} catch (error) {
  heading.textContent = 'The library could not load.';
  description.textContent = error instanceof Error ? error.message : String(error);
}

// Keyboard events do not bubble out of an iframe. Forward keys that arrive at
// the library body so clicking navigation or the surrounding frame cannot
// silently strand game input in the parent document.
const fallbackGameKeys = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Enter',
  'KeyZ',
  'KeyX',
  'KeyA',
  'KeyS',
  'KeyQ',
  'KeyW',
  'ShiftLeft',
  'ShiftRight',
  'Tab',
  'KeyI',
  'KeyJ',
  'KeyK',
  'KeyL',
  'Digit8',
  'Numpad8',
  'Delete',
  'Backspace',
]);
function frameAcceptedKeys(frame: HTMLIFrameElement | null): Set<string> {
  const keys = new Set(fallbackGameKeys);
  const doc = frame?.contentDocument;
  const declared = doc?.body?.dataset.gameKeys;
  if (declared) {
    for (const code of declared.split(',')) {
      if (code) {
        keys.add(code);
      }
    }
  }
  for (const button of Array.from(doc?.querySelectorAll<HTMLElement>('[data-keycode]') ?? [])) {
    if (button.dataset.keycode) {
      keys.add(button.dataset.keycode);
    }
  }
  return keys;
}
function normalizedParentCode(event: KeyboardEvent): string {
  if (event.code === 'Backspace' || event.key === 'Backspace') {
    return 'Delete';
  }
  if (/^Numpad[0-9]$/.test(event.code)) {
    return 'Digit' + event.code.slice(6);
  }
  if (event.code === 'NumpadEnter') {
    return 'Enter';
  }
  return event.code;
}
for (const type of ['keydown', 'keyup'] as const) {
  document.addEventListener(type, (event) => {
    if (!document.body.classList.contains('playing') || document.body.classList.contains('desk')) {
      return;
    }
    if (type === 'keydown' && (event.metaKey || event.ctrlKey || event.altKey)) {
      return;
    }
    const frame = document.querySelector('iframe');
    const accepted = frameAcceptedKeys(frame);
    if (!accepted.has(event.code) && !accepted.has(normalizedParentCode(event))) {
      return;
    }
    if (event.target instanceof Element && event.target.closest('a,button,input,textarea,select')) {
      return;
    }
    if (!frame?.contentWindow) {
      return;
    }
    event.preventDefault();
    frame.contentWindow.postMessage(
      {
        type: 'rom-studio-key',
        code: event.code,
        key: event.key,
        down: type === 'keydown',
        repeat: event.repeat,
      },
      location.origin,
    );
  });
}

window.addEventListener('blur', () => {
  const frame = document.querySelector('iframe');
  for (const code of frameAcceptedKeys(frame)) {
    frame?.contentWindow?.postMessage(
      { type: 'rom-studio-key', code, key: code, down: false },
      location.origin,
    );
  }
});
