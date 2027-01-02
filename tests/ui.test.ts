import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, rm, unlink, utimes } from 'node:fs/promises';
import { join } from 'node:path';

import type { Side } from '../src/model';
import { type App, buildApp, createRepo, launch, type Repo, tempDir } from './ui/app';

setDefaultTimeout(30_000);

let build: string;
beforeAll(async () => {
  build = await tempDir();
  await buildApp(build);
});
afterAll(async () => {
  await rm(build, { recursive: true, force: true });
});
const start = (prepare: Parameters<typeof launch>[1]) => launch(build, prepare);

const code = (count: number) => Array.from({ length: count }, (_, i) => `const item${i} = ${i};`);
const svg = (color: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="90" height="90"><rect width="90" height="90" fill="${color}"/></svg>\n`;

const row = (app: App, path: string, side: Side = 'changes') =>
  `[data-row=${JSON.stringify(JSON.stringify([app.repo.root, side, path]))}]`;
const folder = (path: string) => `.folder-open[title="${path}"]`;
const button = (name: string) => `[aria-label="${name}"]`;
const heading = '.repo-open';
const message = '.composer textarea';
const stage = '.file-header .move';

// These run in the page.
const openFile = () =>
  Array.from(document.querySelectorAll<HTMLElement>('.file-header strong')).find(el =>
    el.checkVisibility()
  )?.title;
const openSide = () =>
  Array.from(document.querySelectorAll<HTMLElement>('.file-header .state-mark')).find(el =>
    el.checkVisibility()
  )?.textContent;
const focus = () => {
  const active = document.activeElement;
  return active?.getAttribute('title') || active?.ariaLabel;
};
const readyToStage = () =>
  document.querySelector<HTMLButtonElement>('.file-header .move')?.disabled === false;
const painted = () => {
  const image = document.querySelector<HTMLImageElement>('.image-pane img');
  const line = Array.from(document.querySelectorAll<HTMLElement>('diffs-container'))
    .find(el => el.checkVisibility())
    ?.shadowRoot?.querySelector('[data-content] [data-line]');
  return image ? image.naturalWidth > 0 : !!line?.checkVisibility();
};
const codeText = () =>
  Array.from(document.querySelectorAll<HTMLElement>('diffs-container'))
    .find(el => el.checkVisibility())
    ?.shadowRoot?.querySelector('[data-content]')
    ?.textContent?.trim();
const readingLine = () => {
  const pane = Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll')).find(el =>
    el.checkVisibility()
  )!;
  const top = pane.getBoundingClientRect().top;
  const lines =
    pane
      .querySelector('diffs-container')
      ?.shadowRoot?.querySelectorAll('[data-content] [data-line]') ?? [];
  for (const line of lines) {
    const y = line.getBoundingClientRect().top;
    if (y >= top) return { line: line.textContent?.trim(), y: Math.round(y) };
  }
};
const searchQuery = () => {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active instanceof HTMLInputElement ? active.value : undefined;
};
const repositories = () =>
  Array.from(document.querySelectorAll<HTMLElement>('.repo-open'), repo =>
    repo.title.split('/').pop()
  );
const problems = () => Array.from(document.querySelectorAll('.problem pre'), e => e.textContent);
const draft = () => {
  const field = document.querySelector<HTMLTextAreaElement>('.composer textarea')!;
  return {
    text: field.value,
    selection: [field.selectionStart, field.selectionEnd],
    focused: field === document.activeElement,
  };
};

async function open(app: App, path: string, side?: Side) {
  await app.click(`${row(app, path, side)} .file-open`);
  await app.shows(openFile, path);
  await app.shows(readyToStage, true);
  await app.shows(painted, true);
}
async function scrollCode(app: App, top: number) {
  await app.run(y => {
    document.querySelector('.diff-scroll')!.scrollTop = y;
  }, top);
  await app.settle();
  return await app.find(readingLine);
}
async function choose(app: App, command: string) {
  await app.click(button('Open command palette'));
  await app.page.type(command);
  await app.click('.commands [role=option], .commands [role=menuitem]');
}
async function chooseAction(app: App, action: string) {
  await app.click(button('More actions for Harbor'));
  await app.find(name => {
    const items = document.querySelectorAll<HTMLElement>('[role=menuitem]');
    const item = Array.from(items).find(({ textContent }) => textContent?.includes(name));
    item?.click();
    return item?.tagName;
  }, action);
}
async function writeDraft(app: App) {
  await app.click(message);
  await app.page.type('draft');
  await app.run(() => {
    document.querySelector<HTMLTextAreaElement>('.composer textarea')!.setSelectionRange(1, 3);
  });
  return { text: 'draft', selection: [1, 3], focused: true };
}

test.concurrent('The open diff stays readable but locked until the next one is ready', async () => {
  await using app = await start(async ({ write }) => {
    for (const name of ['a', 'b', 'c']) await write(name, `text ${name}\n`);
  });
  await app.click(heading);
  await open(app, 'a');
  const reply = app.hold('patch', ({ file }) => file.path === 'b');
  await app.click(`${row(app, 'b')} .file-open`);
  await reply.held;
  await app.settle();
  expect(await app.run(openFile)).toBe('a');
  expect(await app.run(codeText)).toBe('text a');
  expect(
    await app.run(() =>
      Array.from(
        document.querySelectorAll<HTMLElement>('.detail button:enabled'),
        element => element.title
      )
    )
  ).toEqual(['Close diff']);

  await app.click(`${row(app, 'c')} .file-open`);
  await app.shows(codeText, 'text c');
  reply.release();
  await app.settle();
  expect(await app.run(openFile)).toBe('c');
});

test.concurrent(
  'Switching files, staging and opening an image never paint an empty diff',
  async () => {
    const before = code(40);
    const after = before.with(3, '// first').with(25, '// second');
    await using app = await start(async ({ git, write }) => {
      for (const name of ['a.ts', 'b.ts']) await write(name, before);
      await git('add', '.');
      for (const name of ['a.ts', 'b.ts']) await write(name, after);
      await write('c.svg', svg('red'));
    });
    await app.click(heading);
    await open(app, 'a.ts');
    await app.run(() => {
      const { dataset } = document.body;
      let shown = 0;
      let blank = 0;
      function sample() {
        const image = document.querySelector<HTMLImageElement>('.image-pane img');
        const line = document
          .querySelector('diffs-container')
          ?.shadowRoot?.querySelector('[data-content] [data-line]');
        if (image ? image.naturalWidth > 0 : line?.checkVisibility()) shown++;
        else blank++;
        dataset['shown'] = String(shown);
        dataset['blank'] = String(blank);
        requestAnimationFrame(sample);
      }
      sample();
    });
    await open(app, 'b.ts');
    await app.click('button.region');
    await app.shows(() => document.querySelectorAll('button.region:enabled').length, 1);
    await app.click(stage);
    await app.shows(openFile, 'c.svg');
    await app.shows(readyToStage, true);
    expect(await app.repo.git('diff', '--name-only')).toBe('a.ts');
    expect(await app.run(() => document.body.dataset['blank'])).toBe('0');
    expect(Number(await app.run(() => document.body.dataset['shown']))).toBeGreaterThan(10);
  }
);

test.concurrent(
  'An image replaces the open diff only once decoded, and a broken SVG opens as source',
  async () => {
    await using app = await start(async ({ write }) => {
      await write('bad.svg', '<svg><g>\n');
      await write('blue.svg', svg('blue'));
      await write('red.svg', svg('red'));
      await write('text', 'text\n');
    });
    await app.click(heading);
    await open(app, 'bad.svg');
    expect(await app.run(codeText)).toBe('<svg><g>');
    expect(await app.run(() => document.querySelector('.detail .hint')?.textContent)).toBe(
      'Could not preview SVG. Showing source.'
    );
    await open(app, 'blue.svg');
    await app.run(() => {
      class SlowImage extends Image {
        override async decode() {
          if (this.src.includes('red')) {
            document.body.dataset['decoding'] = 'red';
            const { promise, resolve } = Promise.withResolvers<Event>();
            document.addEventListener('decoded', resolve, { once: true });
            await promise;
          }
          await super.decode();
        }
      }
      window.Image = SlowImage;
    });
    await app.click(`${row(app, 'red.svg')} .file-open`);
    await app.shows(() => document.body.dataset['decoding'], 'red');
    await app.settle();
    expect(await app.run(openFile)).toBe('blue.svg');
    await app.click(`${row(app, 'text')} .file-open`);
    await app.shows(codeText, 'text');
    await app.run(() => document.dispatchEvent(new Event('decoded')));
    await app.settle();
    expect(await app.run(openFile)).toBe('text');
  }
);

test.concurrent.each(['changes', 'staged'] as const)(
  'Moving a block above the viewport out of %s keeps the line being read',
  async side => {
    await using app = await start(async ({ git, write }) => {
      const before = code(350);
      await write('read.ts', before);
      await git('add', '.');
      await git('commit', '-qm', 'Add');
      await write('read.ts', before.with(97, '// last').toSpliced(20, 19));
      if (side === 'staged') await git('add', '.');
    });
    await app.click(heading);
    await open(app, 'read.ts', side);
    const before = await scrollCode(app, 1220);
    expect(before.line).toStartWith('const item');
    await app.run(() => {
      document.querySelector<HTMLElement>('button.region')!.click();
    });
    await app.shows(() => document.querySelectorAll('button.region:enabled').length, 1);
    expect(await app.run(readingLine)).toEqual(before);
    const index = await app.repo.git('show', ':read.ts');
    expect(index.includes('item25 =')).toBe(side === 'staged');
  }
);

test.concurrent('An external edit keeps the code position, the draft and its caret', async () => {
  const before = code(350).map(line => line + ' // ' + 'wide '.repeat(60));
  const edited = before.with(97, '// last');
  await using app = await start(async ({ git, write }) => {
    await write('read.ts', before);
    await git('add', '.');
    await write('read.ts', edited);
  });
  await app.click(heading);
  await open(app, 'read.ts');
  await scrollCode(app, 2600);
  const read = () =>
    document.querySelector('diffs-container')!.shadowRoot!.querySelector('[data-code]')!.scrollLeft;
  await app.run(() => {
    document
      .querySelector('diffs-container')!
      .shadowRoot!.querySelector('[data-code]')!.scrollLeft = 230;
  });
  const draftBefore = await writeDraft(app);
  const line = await app.find(readingLine);
  await app.repo.write('read.ts', edited.toSpliced(20, 0, ...code(14)));
  await app.refresh();
  await app.shows(() => document.querySelector('.stats b')?.textContent, '+15');
  expect(await app.run(readingLine)).toEqual(line);
  expect(await app.run(read)).toBe(230);
  expect(await app.run(draft)).toEqual(draftBefore);
});

test.concurrent('Find keeps its query when the open file changes', async () => {
  const before = code(120);
  await using app = await start(async ({ git, write }) => {
    await write('read.ts', before);
    await git('add', '.');
    await write('read.ts', before.with(90, '// last'));
  });
  await app.click(heading);
  await open(app, 'read.ts');
  await app.run(() => {
    document.querySelector<HTMLElement>('.diff-scroll')!.focus();
  });
  await app.page.press('f', { modifiers: ['Meta'] });
  await app.shows(searchQuery, '');
  await app.page.type('last');
  await app.repo.write('read.ts', before.with(90, '// last').with(5, '// first'));
  await app.refresh();
  await app.shows(() => document.querySelector('.stats b')?.textContent, '+2');
  expect(await app.run(searchQuery)).toBe('last');
});

test.concurrent('Layout, zoom and folding keep the line being read', async () => {
  const before = code(1200).map((line, i) => (i % 2 ? line : line + ' // ' + 'wide '.repeat(60)));
  await using app = await start(async ({ git, write }) => {
    await write('read.ts', before);
    await git('add', '.');
    await write(
      'read.ts',
      before.map((line, i) => (i % 100 === 50 ? `// edit ${i}` : line))
    );
  });
  await app.click(heading);
  await open(app, 'read.ts');
  // Folding keeps three lines around each edit.
  const line = () => {
    const pane = document.querySelector('.diff-scroll')!;
    const lines = pane
      .querySelector('diffs-container')!
      .shadowRoot!.querySelectorAll('[data-content] [data-line]');
    const item = Array.from(lines).find(({ textContent }) => textContent?.includes('item652 '));
    return item && Math.round(item.getBoundingClientRect().top - pane.getBoundingClientRect().top);
  };
  const height = () => document.querySelector('.diff-scroll')!.scrollHeight;
  await scrollCode(app, 650 * 21);
  await scrollCode(app, 650 * 21 + (await app.find(line)));
  await app.shows(line, 0);
  const shown = await app.run(height);
  for (const command of ['split_diff', 'wrap_lines', 'zoomIn'] as const) {
    app.command(command);
    await app.settle();
    await app.shows(line, 0);
  }
  const layout = () => {
    const pane = document.querySelector<HTMLElement>('.diff-scroll')!;
    const root = pane.querySelector('diffs-container')!.shadowRoot!;
    return {
      columns: root.querySelectorAll('[data-code]').length,
      overflow: root.querySelector<HTMLElement>('[data-overflow]')?.dataset['overflow'],
      font: pane.style.getPropertyValue('--diffs-font-size'),
    };
  };
  expect(await app.run(layout)).toEqual({ columns: 2, overflow: 'wrap', font: '13.5px' });
  await app.page.resize(900, 840);
  await app.settle();
  await app.shows(line, 0);
  await app.click(button('Collapse unchanged lines'));
  await app.find(() => document.querySelector('[aria-label="Expand unchanged lines"]')?.tagName);
  await app.settle();
  await app.shows(line, 0);
  expect(await app.run(height)).toBeLessThan(shown / 2);
  await app.click(button('Expand unchanged lines'));
  await app.find(() => document.querySelector('[aria-label="Collapse unchanged lines"]')?.tagName);
  await app.settle();
  await app.shows(line, 0);
});

test.concurrent('A Markdown image that loads late does not move the text', async () => {
  const icon = await Bun.file('icon.iconset/icon_512x512.png').bytes();
  const images = Promise.withResolvers<ReturnType<App['hold']>>();
  await using app = await start(async ({ hold, write }) => {
    await write('cover.png', icon);
    await write('read.md', [
      '![Cover](./cover.png)',
      ...Array.from({ length: 200 }, (_, i) => `\nRow ${i}`),
    ]);
    images.resolve(hold('markdownImages'));
  });
  await app.click(heading);
  await open(app, 'read.md');
  await choose(app, 'Preview Markdown');
  const held = await images.promise;
  await held.held;
  await app.run(() => {
    document.querySelector('.markdown')!.scrollTop = 320;
  });
  await app.settle();
  const read = () => {
    const top = document.querySelector('.markdown')!.getBoundingClientRect().top;
    const text = Array.from(document.querySelectorAll('.markdown p')).find(
      item => item.getBoundingClientRect().top >= top
    );
    return text && { text: text.textContent, y: Math.round(text.getBoundingClientRect().top) };
  };
  const before = await app.find(read);
  expect(before.text).toStartWith('Row');
  held.release();
  await app.shows(
    () => document.querySelector<HTMLImageElement>('.markdown img')?.naturalWidth,
    512
  );
  if (await app.run(() => CSS.supports('overflow-anchor', 'auto')))
    expect(await app.run(read)).toEqual(before);
});

test.concurrent('A Markdown preview takes the focus, and Find returns to the source', async () => {
  await using app = await start(async ({ write }) => {
    await write('read.md', '# Title\n');
  });
  await app.click(heading);
  await open(app, 'read.md');
  await choose(app, 'Preview Markdown');
  await app.shows(focus, 'Markdown preview');
  await app.page.press('f', { modifiers: ['Meta'] });
  await app.shows(searchQuery, '');
  await app.shows(codeText, '# Title');
});

test.concurrent(
  'A diff that cannot load shows its error instead of the previous file',
  async () => {
    await using app = await start(async ({ git, root, write }) => {
      for (const name of ['a', 'b']) await write(name, 'before\n' + name);
      await git('add', '.');
      for (const name of ['a', 'b']) await write(name, 'after\n' + name);
      const blob = await git('rev-parse', ':b');
      await unlink(join(root, '.git/objects', blob.slice(0, 2), blob.slice(2)));
    });
    await app.click(heading);
    await open(app, 'a');
    await app.click(`${row(app, 'b')} .file-open`);
    await app.shows(openFile, 'b');
    const error = () => document.querySelector('.viewer .problem pre')?.textContent ?? undefined;
    expect(await app.find(error)).toContain('unable to read');
    expect(await app.run(codeText)).toBeUndefined();
    expect(await app.run(readyToStage)).toBeFalse();
  }
);

test.concurrent('An SVG keeps the focus when its preview closes and opens again', async () => {
  await using app = await start(async ({ write }) => {
    await write('icon.svg', svg('red'));
  });
  await app.click(heading);
  await open(app, 'icon.svg');
  await choose(app, 'Show SVG source');
  await app.shows(focus, 'File diff');
  await choose(app, 'Preview SVG');
  await app.shows(() => !!document.activeElement?.closest('.image-pane'), true);
});

test.concurrent('Image zoom survives an unrelated refresh and resets with the image', async () => {
  const icon = (size: number) => Bun.file(`icon.iconset/icon_${size}x${size}.png`).bytes();
  const [large, medium, small] = await Promise.all([icon(512), icon(256), icon(128)]);
  await using app = await start(async ({ git, write }) => {
    await write('icon.png', large);
    await git('add', '.');
    await write('icon.png', medium);
  });
  await app.click(heading);
  await open(app, 'icon.png');
  const sizes = () =>
    Array.from(document.querySelectorAll<HTMLImageElement>('.image-pane img'), image => ({
      source: image.naturalWidth,
      shown: Math.round(image.getBoundingClientRect().width),
    }));
  const fit = await app.run(sizes);
  expect(fit.map(({ source }) => source)).toEqual([512, 256]);
  await app.click('.image-pane img');
  await app.settle();
  const zoomed = await app.run(sizes);
  expect(zoomed[0]!.shown).toBeGreaterThan(fit[0]!.shown);
  expect(zoomed[1]).toEqual(fit[1]);
  await app.repo.write('other', 'text');
  await app.refresh();
  await app.shows(() => document.querySelectorAll('.file-open').length, 3);
  expect(await app.run(sizes)).toEqual(zoomed);
  await app.repo.write('icon.png', small);
  await app.refresh();
  await app.shows(
    () => document.querySelectorAll<HTMLImageElement>('.image-pane img')[1]?.naturalWidth,
    128
  );
  expect((await app.run(sizes))[0]).toEqual(fit[0]);
});

test.concurrent.each([
  { hidden: 'nothing', focused: 'b/c/m' },
  { hidden: 'folders', focused: 'b' },
  { hidden: 'section', focused: undefined },
])(
  'Keyboard Stage opens the next file and focuses what shows it, hiding $hidden',
  async scenario => {
    await using app = await start(async ({ write }) => {
      for (const name of ['a/a', 'b/c/m', 'b/z', 'z']) await write(name, name + '\n');
    });
    await app.click(heading);
    await open(app, 'a/a');
    if (scenario.hidden === 'folders')
      for (const path of ['b/c', 'b']) await app.click(folder(path));
    if (scenario.hidden === 'section') await app.click('.section-heading [aria-expanded]');
    await app.activate(stage);
    await app.shows(openFile, 'b/c/m');
    await app.shows(focus, scenario.focused ?? app.repo.root);
  }
);

test.concurrent('Staging a file or folder that is not open moves only the focus', async () => {
  await using app = await start(async ({ write }) => {
    for (const name of ['a/a', 'b/m', 'b/n', 'c', 'z']) await write(name, name + '\n');
  });
  await app.click(heading);
  await open(app, 'z');
  await app.click(folder('b'));
  await app.activate(`${row(app, 'a/a')} ${button('Stage file')}`);
  await app.shows(focus, 'b');
  await app.activate(button('Stage folder b'));
  await app.shows(focus, 'c');
  expect(await app.run(openFile)).toBe('z');
  expect(await app.repo.git('diff', '--cached', '--name-only')).toBe('a/a\nb/m\nb/n');
});

test.concurrent(
  'Keyboard Stage of a block keeps focus in the code until the file is done',
  async () => {
    const before = code(50);
    await using app = await start(async ({ git, write }) => {
      await write('a', before);
      await git('add', '.');
      await write('a', before.with(2, 'one').with(42, 'two'));
      await write('b', 'text\n');
    });
    await app.click(heading);
    await open(app, 'a');
    await app.activate('button.region');
    await app.shows(() => document.querySelectorAll('button.region:enabled').length, 1);
    await app.shows(focus, 'File diff');
    expect(await app.repo.git('diff')).not.toContain('+one');
    expect(await app.repo.git('diff')).toContain('+two');
    await app.activate('button.region');
    await app.shows(openFile, 'b');
    await app.shows(focus, 'b');
  }
);

test.concurrent(
  'Rapid clicks at the same spot stage successive blocks and ignore a duplicate in flight',
  async () => {
    const before = code(80);
    const after = before.map((line, i) => (i % 15 === 10 ? `// edit ${i}` : line));
    await using app = await start(async ({ git, write }) => {
      await write('a.ts', before);
      await git('add', '.');
      await write('a.ts', after);
      return { view: { collapse_unchanged: true } };
    });
    await app.click(heading);
    await open(app, 'a.ts');
    const blocks = () => document.querySelectorAll('button.region:enabled').length;
    await app.shows(blocks, 5);
    const point = await app.run(() => {
      const { x, y, width, height } = document
        .querySelector('button.region')!
        .getBoundingClientRect();
      return { clientX: x + width / 2, clientY: y + height / 2 };
    });
    const click = (...details: number[]) =>
      app.run(
        (at, counts) => {
          const target = document
            .elementFromPoint(at.clientX, at.clientY)!
            .closest('button.region:enabled')!;
          for (const detail of counts)
            target.dispatchEvent(new MouseEvent('click', { ...at, bubbles: true, detail }));
        },
        point,
        details
      );
    for (const detail of [1, 2, 3, 4]) {
      await click(detail);
      await app.shows(blocks, 5 - detail);
    }
    await click(1, 2);
    await app.settle();
    expect(await app.repo.git('show', ':a.ts')).toBe(after.join('\n'));
    expect(await app.run(problems)).toEqual([]);
  }
);

test.concurrent(
  'Double-clicking editor header actions never triggers the diff control that replaces them',
  async () => {
    await using app = await start(async ({ git, write }) => {
      await write('a.ts', 'before\n');
      await git('add', '.');
      await git('commit', '-qm', 'Base');
      await write('a.ts', 'after\n');
    });
    const isEditing = () => !!document.querySelector('.state-mark[data-state="editing"]');
    const buttonAt = (point: { clientX: number; clientY: number }) =>
      app.run(at => {
        const el = document.elementFromPoint(at.clientX, at.clientY)?.closest('button');
        return el ? el.title || el.textContent?.trim() : null;
      }, point);
    const clickAt = (point: { clientX: number; clientY: number }, detail: number) =>
      app.run(
        (at, count) => {
          document
            .elementFromPoint(at.clientX, at.clientY)
            ?.dispatchEvent(new MouseEvent('click', { ...at, bubbles: true, detail: count }));
        },
        point,
        detail
      );
    const pointOf = (selector: string, fraction = 0.5) =>
      app.run(
        (css, ratio) => {
          const { left, top, width, height } = document.querySelector(css)!.getBoundingClientRect();
          return { clientX: left + width * ratio, clientY: top + height / 2 };
        },
        selector,
        fraction
      );

    await app.click(heading);
    await open(app, 'a.ts');

    const editPoint = await pointOf(button('Edit file'));
    await clickAt(editPoint, 1);
    await app.shows(isEditing, true);
    expect(await buttonAt(editPoint)).toBe('Cancel');
    await clickAt(editPoint, 2);
    await clickAt(editPoint, 3);
    await app.settle();
    expect(await app.run(isEditing)).toBeTrue();

    const cancelLeft = await pointOf('.file-header button.secondary', 0.15);
    await clickAt(cancelLeft, 1);
    await app.shows(isEditing, false);
    expect(await buttonAt(cancelLeft)).toBe('Discard unstaged changes');
    await clickAt(cancelLeft, 2);
    await app.settle();
    expect(app.dialogs).toEqual([]);
    expect(await app.run(isEditing)).toBeFalse();

    await app.click(button('Edit file'));
    await app.shows(isEditing, true);
    const cancelRight = await pointOf('.file-header button.secondary', 0.8);
    await clickAt(cancelRight, 1);
    await app.shows(isEditing, false);
    expect(await buttonAt(cancelRight)).toBe('Edit file');
    await clickAt(cancelRight, 2);
    await app.settle();
    expect(await app.run(isEditing)).toBeFalse();

    await app.click(button('Edit file'));
    await app.shows(editorActive, true);
    await app.page.type('X');
    await app.shows(
      () => !document.querySelector<HTMLButtonElement>('.file-header button.move')!.disabled,
      true
    );
    const savePoint = await pointOf('.file-header button.move');
    await clickAt(savePoint, 1);
    await app.shows(isEditing, false);
    await app.shows(readyToStage, true);
    expect(await buttonAt(savePoint)).toBe('Stage file');
    await clickAt(savePoint, 2);
    await app.settle();
    expect(await app.repo.git('status', '--porcelain')).toBe(' M a.ts');
    expect(await app.run(openSide)).toBe('Unstaged');
  }
);

test.concurrent(
  'Double-clicking Stage in an unscrolled sidebar never stages a file shifted under the pointer',
  async () => {
    await using app = await start(async ({ write }) => {
      for (const name of ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'])
        await write(name, `${name}\n`);
    });
    await app.click(heading);
    await open(app, 'd.ts');
    const stageRow = `${row(app, 'd.ts')} ${button('Stage file')}`;
    const point = await app.run(css => {
      const { left, top, width, height } = document.querySelector(css)!.getBoundingClientRect();
      return { clientX: left + width / 2, clientY: top + height / 2 };
    }, stageRow);
    await app.click(stageRow);
    await app.shows(openFile, 'e.ts');
    await app.shows(readyToStage, true);
    const shifted = await app.run(at => {
      const hit = document.elementFromPoint(at.clientX, at.clientY);
      const target =
        hit?.closest<HTMLButtonElement>('button') ??
        hit?.closest('.file')?.querySelector<HTMLButtonElement>('[aria-label="Stage file"]');
      target?.dispatchEvent(new MouseEvent('click', { ...at, bubbles: true, detail: 2 }));
      return {
        row: target?.closest<HTMLElement>('.file')?.dataset['row'],
        label: target?.getAttribute('aria-label'),
      };
    }, point);
    await app.settle();
    expect(shifted.row).toContain('"b.ts"');
    expect(shifted.label).toBe('Stage file');
    expect(await app.repo.git('diff', '--cached', '--name-only')).toBe('d.ts');
  }
);

test.concurrent(
  'A finished operation leaves the reader in the file and field they moved to',
  async () => {
    const before = code(50);
    await using app = await start(async ({ git, write }) => {
      await write('a', before);
      await git('add', '.');
      await write('a', before.with(2, 'one').with(42, 'two'));
      await write('b', 'text\n');
    });
    await app.click(heading);
    await open(app, 'a');
    const edit = app.hold('edit');
    await app.activate('button.region');
    await edit.held;
    await app.click(`${row(app, 'b')} .file-open`);
    await app.shows(openFile, 'b');
    const typed = await writeDraft(app);
    edit.release();
    await app.settle();
    expect(await app.repo.git('show', ':a')).toContain('one');
    expect(await app.run(openFile)).toBe('b');
    expect(await app.run(draft)).toEqual(typed);
  }
);

test.concurrent(
  'Opening another file of a folder being staged continues after the folder',
  async () => {
    await using app = await start(async ({ write }) => {
      for (const name of ['b/m', 'b/n', 'b/o', 'c']) await write(name, name + '\n');
    });
    await app.click(heading);
    await open(app, 'b/m');
    const edit = app.hold('edit');
    await app.activate(button('Stage folder b'));
    await edit.held;
    await app.click(`${row(app, 'b/n')} .file-open`);
    await app.shows(openFile, 'b/n');
    edit.release();
    await app.shows(openFile, 'c');
  }
);

test.concurrent('Discard asks first. Cancel returns to the file, confirm moves on', async () => {
  await using app = await start(async ({ git, write }) => {
    for (const name of ['a', 'b', 'c']) await write(name, 'before\n');
    await git('add', '.');
    for (const name of ['a', 'b', 'c']) await write(name, 'after\n');
  });
  await app.click(heading);
  await open(app, 'a');
  await app.activate(`${row(app, 'b')} ${button('Discard unstaged changes')}`);
  await app.shows(focus, 'b');
  expect(app.dialogs).toHaveLength(1);
  expect(await app.run(openFile)).toBe('a');
  expect(await app.repo.git('diff', '--name-only')).toBe('a\nb\nc');
  app.confirmDialogs();
  await app.activate(`.file-header ${button('Discard unstaged changes')}`);
  await app.shows(openFile, 'b');
  await app.shows(focus, 'b');
  expect(await app.repo.git('diff', '--name-only')).toBe('b\nc');
});

test.concurrent('A stale block error leaves once the whole file is staged', async () => {
  const before = code(50);
  await using app = await start(async ({ git, write }) => {
    await write('a', before);
    await git('add', '.');
    await write('a', before.with(2, 'one').with(42, 'two'));
    await write('b', 'text\n');
  });
  await app.click(heading);
  await open(app, 'a');
  const edit = app.hold('edit');
  await app.click('button.region');
  await edit.held;
  await app.repo.write('a', before.with(2, 'changed').with(42, 'two'));
  edit.release();
  await app.find(() => document.querySelector('.problem pre')?.textContent ?? undefined);
  await app.shows(readyToStage, true);
  await app.click(stage);
  await app.shows(openFile, 'b');
  await app.shows(problems, []);
});

test.concurrent(
  'A failed Stage is visible in a closed group and leaves the focus where it was',
  async () => {
    await using app = await start(async ({ write }) => {
      for (const name of ['a', 'b', 'c']) await write(name, 'text\n');
      return { view: { group_by_parent: true } };
    });
    await app.click(heading);
    await open(app, 'a');
    const lock = join(app.repo.root, '.git/index.lock');
    await Bun.write(lock, '');
    await app.activate(`${row(app, 'b')} ${button('Stage file')}`);
    await app.find(() => document.querySelector('.problem pre')?.textContent ?? undefined);
    await app.shows(focus, 'b');
    expect(await app.run(openFile)).toBe('a');

    await app.click(button('Dismiss error'));
    await app.click('.group [aria-expanded]');
    await app.shows(repositories, []);
    await app.click(stage);
    await app.shows(repositories, ['Harbor']);
    expect((await app.run(problems)).join('')).toContain('index.lock');
  }
);

test.concurrent.each(['a', 'zz/a'])(
  'The status button reveals the staged version of %s',
  async path => {
    await using app = await start(async ({ git, write }) => {
      for (let i = 0; i < 60; i++) await write(`file${i}`, 'text\n');
      await write(path, 'staged\n');
      await git('add', '.');
      await write(path, 'work\n');
    });
    await app.click(heading);
    if (path === 'zz/a') await app.click(folder('zz'));
    await app.page.scrollTo(`${row(app, path)} .file-open`);
    await open(app, path);
    await app.activate('.file-header button.state-mark');
    await app.shows(openSide, 'Staged');
    await app.shows(codeText, 'staged');
    const shown = () => {
      const tree = document.querySelector('.tree')!.getBoundingClientRect();
      const current = document.querySelector('.file-open[aria-current]')!;
      const target = current.checkVisibility()
        ? current
        : document.querySelector('.file-folder:not([data-open]) > .folder-row > .folder-open')!;
      const { top, bottom } = target.getBoundingClientRect();
      return top >= tree.top && bottom <= tree.bottom;
    };
    await app.shows(shown, true);
    await app.shows(() => document.activeElement?.classList.contains('state-mark'), true);
  }
);

test.concurrent(
  'The open diff follows an external rename and closes when the change is gone',
  async () => {
    await using app = await start(async ({ git, write }) => {
      await write('before', 'text\n');
      await git('add', '.');
      await git('commit', '-qm', 'Add');
      await write('before', 'text\nmore\n');
      await git('add', '.');
    });
    await app.click(heading);
    await open(app, 'before', 'staged');
    await app.repo.write('before', 'text\n');
    await app.repo.git('add', '.');
    await app.repo.git('mv', 'before', 'after');
    await app.refresh();
    await app.shows(openFile, 'after');
    await app.repo.git('reset', '-q', '--hard');
    await app.refresh();
    await app.shows(openFile, undefined);
  }
);

test.concurrent('A conflict blocks the commit until it is resolved outside the app', async () => {
  await using app = await start(async ({ git, write }) => {
    await write('a', 'base\n');
    await git('add', '.');
    await git('commit', '-qm', 'Base');
    await git('switch', '-qc', 'other');
    await write('a', 'theirs\n');
    await git('commit', '-qam', 'Theirs');
    await git('switch', '-q', 'main');
    await write('a', 'ours\n');
    await git('commit', '-qam', 'Ours');
    await expect(git('merge', 'other')).rejects.toThrow();
    await write('b', 'text\n');
    await git('add', 'b');
  });
  await app.click(heading);
  await app.click(`${row(app, 'a')} .file-open`);
  await app.shows(openSide, 'Conflict');
  const typed = await writeDraft(app);
  const canCommit = () =>
    !document.querySelector<HTMLButtonElement>('.commit-row .primary')!.disabled;
  expect(await app.run(canCommit)).toBeFalse();
  expect(await app.run(() => document.querySelectorAll('button.region').length)).toBe(0);
  await app.repo.write('a', 'both\n');
  await app.repo.git('add', 'a');
  await app.refresh();
  await app.shows(canCommit, true);
  expect(await app.run(openFile)).toBeUndefined();
  expect(await app.run(draft)).toEqual(typed);
});

test.concurrent('Closed folders stay closed while the tree around them changes', async () => {
  await using app = await start(async ({ write }) => {
    await write('z/sub/target', 'text\n');
    await write('z/new', 'text\n');
  });
  const folders = () =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('.folder-open'), toggle => [
      toggle.title,
      toggle.ariaExpanded === 'true',
    ]);
  const toolsShown = () =>
    document.querySelector<HTMLElement>('.folder-row .inline-tools')!.offsetWidth > 0;
  await app.click(heading);
  await app.shows(folders, [
    ['z', true],
    ['z/sub', true],
  ]);
  expect(await app.run(toolsShown)).toBeFalse();
  await app.click(folder('z/sub'));
  await app.click(folder('z'));
  const closed = [
    ['z', false],
    ['z/sub', false],
  ];
  await app.shows(folders, closed);
  await app.click(heading);
  await app.click(heading);
  app.command('group_by_parent');
  await app.find(() => document.querySelector('.group')?.textContent ?? undefined);
  await app.shows(folders, closed);
  expect(await app.run(toolsShown)).toBeFalse();

  await unlink(join(app.repo.root, 'z/new'));
  await app.refresh();
  await app.shows(() => document.querySelectorAll('.file-open').length, 1);
  expect(await app.run(folders)).toEqual(closed);
  await app.activate(folder('z'));
  await app.shows(folders, [['z/sub', false]]);
  expect(await app.run(toolsShown)).toBeTrue();
  await app.activate(folder('z/sub'));
  await app.shows(folders, [['z/sub', true]]);
  await app.repo.write('z/new', 'text\n');
  await app.refresh();
  await app.shows(folders, [
    ['z', true],
    ['z/sub', true],
  ]);
});

test.concurrent.each(['changes', 'staged'] as const)(
  'Moving files out of %s keeps the next row in place in a scrolled folder',
  async side => {
    await using app = await start(async ({ git, write }) => {
      for (let mod = 0; mod < 6; mod++)
        for (let i = 10; i < 22; i++) await write(`src/mod${mod}/f${i}.ts`, 'text\n');
      if (side === 'staged') await git('add', '.');
    });
    const path = (i: number) => `src/mod3/f${i}.ts`;
    const currentY = () =>
      document.querySelector('.file-open[aria-current]')!.getBoundingClientRect().top;
    const move = button(side === 'changes' ? 'Stage file' : 'Unstage file');
    await app.click(heading);
    await app.page.scrollTo(row(app, path(16), side));
    await open(app, path(16), side);
    await app.run(() => {
      const tree = document.querySelector('.tree')!;
      const dir = document.querySelector<HTMLElement>('.folder-open[title="src/mod3"]')!;
      tree.scrollTop += dir.getBoundingClientRect().top - tree.getBoundingClientRect().top + 120;
    });
    await app.settle();
    const y = await app.run(currentY);
    for (let index = 0; index < 4; index++) {
      const selector = index < 2 ? `${row(app, path(16 + index), side)} ${move}` : stage;
      await app.run(css => {
        document
          .querySelector(css)!
          .dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
      }, selector);
      await app.shows(openFile, path(17 + index));
      await app.shows(readyToStage, true);
      expect(await app.run(currentY)).toBe(y);
    }
    await app.run(
      css => {
        document
          .querySelector(css)!
          .dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
      },
      `${row(app, path(20), side)} ${move}`
    );
    await app.run(css => {
      document
        .querySelector(css)!
        .dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
    }, stage);
    await app.settle();
    expect(await app.run(openFile)).toBe(path(20));
    expect(await app.run(problems)).toEqual([]);
  }
);

test.concurrent(
  'The sidebar stays in place when files appear above and when the diff closes',
  async () => {
    const other = Promise.withResolvers<Repo>();
    await using app = await start(async ({ home, root }) => {
      const pier = await createRepo(join(home, 'Pier'));
      for (let i = 100; i < 200; i++) await pier.write(`item${i}`, 'text\n');
      other.resolve(pier);
      return { repos: [root, pier.root] };
    });
    const pier = await other.promise;
    const item = (name: string) => `[title="${name}"].file-open`;
    app.command('all');
    await app.click('[data-root$="Harbor"] .repo-open');
    await app.page.scrollTo(item('item150'));
    await app.click(item('item150'));
    await app.shows(openFile, 'item150');
    const y = () => document.querySelector('.file-open[aria-current]')!.getBoundingClientRect().top;
    const before = await app.run(y);
    for (let i = 0; i < 20; i++) await app.repo.write(`new${i}`, 'text\n');
    await app.refresh();
    await app.shows(() => document.querySelectorAll('.file-open').length, 120);
    if (await app.run(() => CSS.supports('overflow-anchor', 'auto')))
      expect(await app.run(y)).toBe(before);

    await app.page.scrollTo(item('item190'));
    const scrollTop = () => document.querySelector('.tree')!.scrollTop;
    const top = await app.run(scrollTop);
    await app.click(button('Close diff'));
    await app.shows(openFile, undefined);
    expect(await app.run(scrollTop)).toBe(top);
    await app.shows(focus, pier.root);
  }
);

test.concurrent('Closing the palette and dialogs returns the focus', async () => {
  await using app = await start(async ({ write }) => {
    await write('a', 'text\n');
  });
  await app.click(heading);
  await open(app, 'a');
  const typed = await writeDraft(app);
  await app.page.press('k', { modifiers: ['Meta'] });
  await app.shows(focus, 'Search commands');
  await app.page.press('Escape');
  await app.shows(draft, typed);
  await app.activate('.branch');
  await app.find(() => document.querySelector('#branch-input')?.tagName);
  await app.page.press('Escape');
  await app.shows(() => document.activeElement?.classList.contains('branch'), true);
  await chooseAction(app, 'Commit history');
  await app.find(() => document.querySelector('.history-entry')?.tagName);
  await app.page.press('Escape');
  await app.shows(focus, 'a');
});

test.concurrent(
  'History search keeps the list until results arrive and then opens them',
  async () => {
    await using app = await start(async ({ git }) => {
      for (const name of ['Red', 'Green', 'Red again'])
        await git('commit', '-q', '--allow-empty', '-m', name);
    });
    const commits = () =>
      Array.from(document.querySelectorAll('.history-title strong'), item => item.textContent);
    const all = ['Red again', 'Green', 'Red', 'Start'];
    await chooseAction(app, 'Commit history');
    await app.shows(commits, all);
    await app.shows(focus, 'Search commit messages');
    const pages = app.hold('historyPage');
    await app.page.type('red');
    await app.run(() => {
      const arrow = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true });
      document.activeElement?.dispatchEvent(arrow);
    });
    await pages.held;
    await app.settle();
    expect(await app.run(commits)).toEqual(all);
    expect(await app.run(focus)).toBe('Search commit messages');
    pages.release();
    await app.shows(commits, ['Red again', 'Red']);
    await app.shows(
      () => document.activeElement?.querySelector('strong')?.textContent,
      'Red again'
    );

    const expanded = () => document.querySelectorAll('.history-summary[aria-expanded=true]').length;
    await app.click('.history-summary');
    await app.shows(expanded, 1);
    const search = () =>
      document.querySelector<HTMLInputElement>('.history-search input')!.select();
    await app.run(search);
    await app.page.type('nothing');
    const empty = () => document.querySelector('.history-list > .dialog-status')?.textContent;
    await app.shows(empty, 'No matching commits');
    const last = app.hold('historyPage');
    await app.click(button('Clear search'));
    await last.held;
    await app.shows(() => document.querySelector('.history-list')?.textContent, 'Loading commits…');
    last.release();
    await app.shows(commits, all);
    expect(await app.run(expanded)).toBe(0);
  }
);

test.concurrent(
  'With clean repositories hidden, startup only adds what needs attention',
  async () => {
    const held = Promise.withResolvers<Record<'fast' | 'slow', ReturnType<App['hold']>>>();
    await using app = await start(async ({ home, hold, root }) => {
      const repos = [root];
      for (const name of ['Dirty', 'Late', 'Clean']) {
        const repo = await createRepo(join(home, name));
        if (name !== 'Clean') await repo.write('file', name);
        repos.push(repo.root);
      }
      held.resolve({
        slow: hold('status', repo => repo.endsWith('Late')),
        fast: hold('status'),
      });
      return { repos: [...repos, join(home, 'Missing')], view: { hide_clean_repos: true } };
    });
    const { fast, slow } = await held.promise;
    await slow.held;
    await app.settle();
    expect(await app.run(repositories)).toEqual([]);
    fast.release();
    await app.shows(repositories, ['Dirty', 'Missing']);
    await app.click('[title$="Dirty"].repo-open');
    await app.click('.file-open');
    await app.shows(openFile, 'file');
    const typed = await writeDraft(app);
    slow.release();
    await app.shows(repositories, ['Dirty', 'Late', 'Missing']);
    expect(await app.run(draft)).toEqual(typed);
    expect(await app.run(openFile)).toBe('file');
  }
);

test.concurrent('The sidebar reports no changes only after checking every repository', async () => {
  const held = Promise.withResolvers<ReturnType<App['hold']>>();
  await using app = await start(async ({ home, hold, root }) => {
    const late = await createRepo(join(home, 'Late'));
    held.resolve(hold('status', repo => repo === late.root));
    return { repos: [root, late.root], view: { hide_clean_repos: true } };
  });
  const empty = () => document.querySelector('.sidebar-empty')?.firstChild?.textContent;
  const late = await held.promise;
  await late.held;
  await app.settle();
  expect(await app.run(empty)).toBeUndefined();
  late.release();
  await app.shows(empty, 'No repositories with changes');
  await app.click('.sidebar-empty button');
  await app.shows(repositories, ['Harbor', 'Late']);
});

async function addRemote({ git: run, home }: Pick<App['repo'], 'git'> & { home: string }) {
  await run('init', '-q', '--bare', '-b', 'main', join(home, 'origin.git'));
  await run('remote', 'add', 'origin', join(home, 'origin.git'));
  await run('push', '-qu', 'origin', 'main');
}
async function script(path: string, text: string) {
  await Bun.write(path, '#!/bin/sh\n' + text + '\n');
  await chmod(path, 0o755);
}
const commitAndPush = '[title="Commit and push to origin/main"]';

test.concurrent(
  'Git hooks find tools from the shell profile, and a pushed repository leaves the list',
  async () => {
    await using app = await start(async ({ git, home, root, write }) => {
      await addRemote({ git, home });
      await script(join(home, 'my tools/harbor-lint'), 'echo passed > "$HOME/linted"');
      await Bun.write(join(home, '.zshrc'), 'echo Welcome\nexport PATH="$HOME/my tools:$PATH"\n');
      await script(join(root, '.git/hooks/pre-commit'), 'harbor-lint');
      await write('a', 'text\n');
      await git('add', '.');
      return { view: { hide_clean_repos: true } };
    });
    await app.click(heading);
    await writeDraft(app);
    await app.activate(commitAndPush);
    await app.shows(repositories, []);
    expect(await Bun.file(join(app.home, 'linted')).text()).toBe('passed\n');
    expect(await app.repo.git('log', '-1', '--format=%s', 'origin/main')).toBe('draft');
    await app.shows(focus, 'Open command palette');
  }
);

test.concurrent(
  'A failed hook keeps the message until the commit succeeds outside the app',
  async () => {
    await using app = await start(async ({ git, root, write }) => {
      await script(join(root, '.git/hooks/pre-commit'), 'echo "Lint failed" >&2; exit 1');
      await write('a', 'text\n');
      await git('add', '.');
      return { view: { hide_clean_repos: true } };
    });
    await app.click(heading);
    const typed = await writeDraft(app);
    await app.page.press('Enter', { modifiers: ['Meta'] });
    await app.find(() => document.querySelector('.problem pre')?.textContent ?? undefined);
    expect((await app.run(problems)).join('')).toContain('Lint failed');
    expect(await app.run(draft)).toEqual(typed);
    await app.repo.git('commit', '-q', '--no-verify', '-m', 'Fixed outside');
    await app.refresh();
    await app.shows(repositories, []);
    app.command('hide_clean_repos');
    await app.shows(repositories, ['Harbor']);
    expect(await app.run(problems)).toEqual([]);
    expect((await app.run(draft)).text).toBe('draft');
  }
);

test.concurrent('A rejected push stays visible until the branch is in sync', async () => {
  await using app = await start(async ({ git, home, write }) => {
    await addRemote({ git, home });
    await script(
      join(home, 'origin.git/hooks/pre-receive'),
      'while [ -d "$HOME" ] && [ ! -e "$HOME/answer" ]; do sleep 0.05; done\necho "Push refused" >&2; exit 1'
    );
    await write('a', 'text\n');
    await git('add', '.');
    return { view: { hide_clean_repos: true } };
  });
  await app.click(heading);
  await writeDraft(app);
  await app.click(commitAndPush);
  await app.shows(() => document.querySelectorAll('.file-open').length, 0);
  expect(await app.run(repositories)).toEqual(['Harbor']);
  await Bun.write(join(app.home, 'answer'), '');
  await app.find(() => document.querySelector('.problem pre')?.textContent ?? undefined);
  expect((await app.run(problems)).join('')).toContain('Push refused');

  await app.repo.git('commit', '-q', '--amend', '-m', 'Amended');
  await app.refresh();
  expect((await app.run(problems)).join('')).toContain('Push refused');
  await unlink(join(app.home, 'origin.git/hooks/pre-receive'));
  await app.repo.git('push', '-q');
  await app.refresh();
  await app.shows(repositories, []);
});

test.concurrent(
  'The first check recovers when it needs a Git filter from the shell profile',
  async () => {
    await using app = await start(async ({ git, home, write }) => {
      await script(join(home, 'my tools/harbor-clean'), 'cat');
      await Bun.write(join(home, '.zshrc'), 'sleep 1\nexport PATH="$HOME/my tools:$PATH"\n');
      await write('.gitattributes', 'a filter=harbor\n');
      await write('a', 'text\n');
      await git('add', '.');
      await git('commit', '-qm', 'Add');
      await git('config', 'filter.harbor.clean', 'harbor-clean');
      await git('config', 'filter.harbor.required', 'true');
      await write('a', 'TEXT\n');
      // Git compares the content through the filter when only the time differs.
      const edited = new Date(2020, 0, 1);
      await utimes(join(home, 'Harbor/a'), edited, edited);
    });
    const check = () => document.querySelector('.repo-title .branch, .warning')?.className;
    expect(await app.find(check)).toBe('branch');
    await app.click(heading);
    await app.shows(() => document.querySelectorAll('.file-open').length, 1);
  }
);

test.concurrent('Committing with ⌘Enter keeps the focus when the repository hides', async () => {
  await using app = await start(async ({ git, write }) => {
    await write('a', 'text\n');
    await git('add', '.');
    return { view: { hide_clean_repos: true } };
  });
  await app.click(heading);
  await writeDraft(app);
  await app.page.press('Enter', { modifiers: ['Meta'] });
  await app.shows(repositories, []);
  await app.shows(focus, 'Open command palette');
});

test.concurrent('A settings error leaves once saving works again', async () => {
  await using app = await start(async ({ write }) => {
    await write('a', 'text\n');
  });
  const settings = join(app.home, 'settings.json');
  await rm(settings);
  await Bun.write(join(settings, 'blocker'), '');
  app.command('wrap_lines');
  await app.find(() => document.querySelector('.problem pre')?.textContent ?? undefined);
  await rm(settings, { recursive: true });
  app.command('wrap_lines');
  await app.shows(problems, []);
});

test.concurrent('A message typed during a commit survives it', async () => {
  await using app = await start(async ({ git, write }) => {
    await write('a', 'text\n');
    await git('add', '.');
  });
  await app.click(heading);
  await writeDraft(app);
  const edit = app.hold('edit');
  await app.page.press('Enter', { modifiers: ['Meta'] });
  await edit.held;
  await app.page.type('NEXT');
  const typed = await app.run(draft);
  expect(typed.text).toBe('dNEXTft');
  edit.release();
  await app.shows(() => document.querySelectorAll('.file-open').length, 0);
  await app.settle();
  expect(await app.repo.git('log', '-1', '--format=%s')).toBe('draft');
  expect(await app.run(draft)).toEqual(typed);
});

const editButton = `.file-header ${button('Edit file')}`;
const saveButton = '.file-header button.primary.move';
const cancelButton = '.file-header button.secondary';
const saveDisabled = () =>
  document.querySelector<HTMLButtonElement>('.file-header button.primary.move')?.disabled;
const cancelDisabled = () =>
  document.querySelector<HTMLButtonElement>('.file-header button.secondary')?.disabled;
const closeDisabled = () =>
  Array.from(
    document.querySelectorAll<HTMLButtonElement>('.file-header [aria-label="Close diff"]')
  ).find(el => el.checkVisibility())?.disabled;
const editDisabled = () =>
  document.querySelector<HTMLButtonElement>('.file-header [aria-label="Edit file"]')?.disabled;
const editorFont = () =>
  Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll'))
    .find(el => el.checkVisibility())
    ?.style.getPropertyValue('--diffs-font-size');
const editorActive = () => {
  let node: Element | null = document.activeElement;
  while (node?.shadowRoot?.activeElement) node = node.shadowRoot.activeElement;
  return node instanceof HTMLElement && node.isContentEditable;
};
const visiblePane = () => {
  const pane = Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll')).find(el =>
    el.checkVisibility()
  )!;
  const root = pane.querySelector('diffs-container')!.shadowRoot!;
  const top = pane.getBoundingClientRect().top;
  const line = Array.from(root.querySelectorAll('[data-content] [data-line]')).find(
    el => el.getBoundingClientRect().top >= top
  )!;
  const range = document.createRange();
  range.selectNodeContents(line);
  const caret = root.querySelector('[data-caret]');
  const codeEl = root.querySelector<HTMLElement>('[data-code]');
  return {
    type: root.querySelector('[data-file]') ? 'file' : 'diff',
    line: line.textContent?.trim(),
    y: Math.round(line.getBoundingClientRect().top - top),
    x: Math.round(range.getBoundingClientRect().left * 10) / 10,
    caretX: caret ? Math.round(caret.getBoundingClientRect().left * 10) / 10 : undefined,
    bg: getComputedStyle(root.querySelector('pre')!).backgroundColor,
    font: pane.style.getPropertyValue('--diffs-font-size'),
    scroll: pane.scrollTop,
    scrollLeft: codeEl?.scrollLeft ?? 0,
  };
};
const sendMetaKey = (app: App, key: string, keyCode: string, shift = false) =>
  app.run(
    (k, c, s) => {
      let target: Element | null = document.activeElement;
      while (target?.shadowRoot?.activeElement) target = target.shadowRoot.activeElement;
      (target ?? document.body).dispatchEvent(
        new KeyboardEvent('keydown', {
          key: k,
          code: c,
          metaKey: true,
          shiftKey: s,
          bubbles: true,
          composed: true,
          cancelable: true,
        })
      );
    },
    key,
    keyCode,
    shift
  );
const headerButtons = () =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('.file-header .header-tools button'))
    .filter(el => el.checkVisibility())
    .map(el => ({
      text: el.textContent?.trim() || el.ariaLabel,
      disabled: el.disabled,
      title: el.title,
    }));
async function waitUntil(check: () => boolean) {
  const deadline = Date.now() + 8000;
  while (!check() && Date.now() < deadline) await Bun.sleep(16);
  expect(check()).toBeTrue();
}

test.concurrent(
  'Editing an unstaged file keeps scroll and diff colors, saves via ⌘S, and advances when reverted to index',
  async () => {
    const base = code(400);
    await using app = await start(async ({ git, write }) => {
      await write('a.ts', base);
      await write('b.ts', 'other\n');
      await git('add', '.');
      await git('commit', '-qm', 'base');
      await write(
        'a.ts',
        base.map((line, i) => (i > 0 && i % 40 === 5 ? `// edit ${i}` : line))
      );
      await write('b.ts', 'other changed\n');
    });
    await app.click(heading);
    await open(app, 'a.ts');
    // Collapse unchanged lines in diff view; editing must still show the whole file uncollapsed.
    await app.click(button('Collapse unchanged lines'));
    await app.find(() => document.querySelector('[aria-label="Expand unchanged lines"]')?.tagName);
    await app.settle();
    const collapsedHeight = await app.run(
      () =>
        Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll')).find(el =>
          el.checkVisibility()
        )!.scrollHeight
    );
    await scrollCode(app, 600);
    const before = await app.run(visiblePane);

    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    const during = await app.run(visiblePane);
    const editorHeight = await app.run(
      () =>
        Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll')).find(el =>
          el.checkVisibility()
        )!.scrollHeight
    );
    expect(editorHeight).toBeGreaterThan(collapsedHeight * 2);
    expect(during.type).toBe('diff');
    expect(during.line).toBe(before.line);
    expect(Math.abs(during.y - before.y)).toBeLessThanOrEqual(1);
    expect(during.x).toBe(before.x);
    expect(during.caretX).toBeDefined();
    expect(Math.abs(during.caretX! - during.x)).toBeLessThanOrEqual(2);
    expect(during.bg).toBe(before.bg);
    expect(await app.run(headerButtons)).toEqual([
      { text: 'Cancel', disabled: false, title: '' },
      { text: 'Save', disabled: true, title: 'Save file (⌘S)' },
    ]);

    // Find, Palette, Zoom and Select All work from inside the editor.
    await sendMetaKey(app, 'f', 'KeyF');
    await app.find(searchQuery);
    await app.page.press('Escape');
    await app.shows(editorActive, true);
    await sendMetaKey(app, 'k', 'KeyK');
    await app.shows(focus, 'Search commands');
    await app.page.press('Escape');
    await app.click('.viewer');
    await app.shows(editorActive, true);
    await sendMetaKey(app, '=', 'Equal');
    await app.shows(editorFont, '13.5px');
    await sendMetaKey(app, '0', 'Digit0');
    await app.shows(editorFont, '12.5px');

    // Type, undo disables Save, type again and save with ⌘S.
    await app.page.type('Z');
    await app.shows(saveDisabled, false);
    await sendMetaKey(app, 'z', 'KeyZ');
    await app.shows(saveDisabled, true);
    await app.page.type('X');
    await app.shows(saveDisabled, false);
    await sendMetaKey(app, 's', 'KeyS');
    await app.shows(openSide, 'Unstaged');
    await app.shows(openFile, 'a.ts');
    const saved = await Bun.file(join(app.repo.root, 'a.ts')).text();
    expect(saved).toContain('X');
    expect(await app.repo.git('show', ':a.ts')).not.toContain('X');

    // Reverting file content to equal the index on Save advances to b.ts like Discard.
    await app.shows(editDisabled, false);
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await sendMetaKey(app, 'a', 'KeyA');
    await app.page.press('Backspace');
    await app.run(
      text => {
        const pane = Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll')).find(el =>
          el.checkVisibility()
        )!;
        const target = pane
          .querySelector('diffs-container')!
          .shadowRoot!.querySelector<HTMLElement>('[contenteditable="true"]')!;
        target.dispatchEvent(
          new InputEvent('beforeinput', {
            inputType: 'insertText',
            data: text,
            bubbles: true,
            cancelable: true,
          })
        );
      },
      base.join('\n') + '\n'
    );
    await app.shows(saveDisabled, false);
    await app.click(saveButton);
    await app.shows(openSide, 'Unstaged');
    await app.shows(openFile, 'b.ts');
    expect(await app.repo.git('diff', '--name-only')).toBe('b.ts');
  }
);

test.concurrent(
  'Staged-only opens as seamless plain text and staged-with-unstaged edits the unstaged version',
  async () => {
    const base = code(220);
    await using app = await start(async ({ git, write }) => {
      await write('only.ts', base);
      await write('both.ts', base);
      await git('add', '.');
      await git('commit', '-qm', 'base');
      await write('only.ts', base.with(10, '// staged only').toSpliced(25, 3));
      await write('both.ts', base.with(10, '// staged part'));
      await git('add', '.');
      await write('both.ts', base.with(10, '// staged part').with(15, '// unstaged part'));
    });
    await app.click(heading);
    await open(app, 'only.ts', 'staged');
    await scrollCode(app, 2100);
    const before = await app.run(visiblePane);

    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    const during = await app.run(visiblePane);
    expect(during.type).toBe('file');
    expect(during.line).toBe(before.line);
    expect(Math.abs(during.y - before.y)).toBeLessThanOrEqual(1);
    expect(during.x).toBe(before.x);
    expect(during.caretX).toBeDefined();
    expect(Math.abs(during.caretX! - during.x)).toBeLessThanOrEqual(2);
    expect(during.bg).toBe(before.bg);

    // Clean Cancel restores exact scroll position, Staged side and diff focus without a dialog.
    await app.click(cancelButton);
    await app.shows(openSide, 'Staged');
    await app.shows(focus, 'File diff');
    expect(await app.run(visiblePane)).toEqual(before);
    expect(app.dialogs).toEqual([]);

    // Staged with unstaged changes edits the unstaged version, and Cancel returns to Staged.
    await open(app, 'both.ts', 'staged');
    await app.shows(editDisabled, false);
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    expect((await app.run(visiblePane)).type).toBe('diff');
    expect(await app.run(codeText)).toContain('// unstaged part');
    await app.click(cancelButton);
    await app.shows(openSide, 'Staged');
    await app.shows(openFile, 'both.ts');

    // Editing staged+unstaged from Staged and saving preserves the unstaged part.
    await app.shows(editDisabled, false);
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.page.type('// top note\n');
    await app.shows(saveDisabled, false);
    await app.click(saveButton);
    await app.shows(openSide, 'Unstaged');
    await app.shows(openFile, 'both.ts');
    const savedBoth = await Bun.file(join(app.repo.root, 'both.ts')).text();
    expect(savedBoth).toStartWith('// top note\n');
    expect(savedBoth).toContain('// unstaged part');

    // Editing staged-only and saving opens the new Unstaged diff.
    await open(app, 'only.ts', 'staged');
    await app.shows(editDisabled, false);
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.page.type('// disk edit\n');
    await app.shows(saveDisabled, false);
    await app.click(saveButton);
    await app.shows(openSide, 'Unstaged');
    await app.shows(openFile, 'only.ts');
    expect(await Bun.file(join(app.repo.root, 'only.ts')).text()).toStartWith('// disk edit\n');
    expect(await app.repo.git('show', ':only.ts')).not.toStartWith('// disk edit\n');
  }
);

test.concurrent(
  'Leave dialog guards Cancel, another file, other side, close, removing repo, quit and window close',
  async () => {
    await using app = await start(async ({ git, write }) => {
      await write('a.ts', 'alpha\n');
      await write('b.ts', 'beta\n');
      await git('add', 'a.ts');
      await write('a.ts', 'alpha work\n');
    });
    await app.click(heading);
    await open(app, 'a.ts');
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.page.type('EDITED ');
    await app.shows(saveDisabled, false);

    // Keep editing (answer 0) blocks Cancel, another file, other side, close, repo remove, quit, and window close.
    app.confirmDialogs(false);
    await app.click(cancelButton);
    await waitUntil(() => app.dialogs.length === 1);
    expect(await app.run(openSide)).toBe('Editing');
    expect(app.dialogButtons.at(-1)).toEqual(['Keep editing', 'Discard edits']);

    await app.click(`${row(app, 'b.ts')} .file-open`);
    await waitUntil(() => app.dialogs.length === 2);
    expect(await app.run(openSide)).toBe('Editing');
    expect(await app.run(openFile)).toBe('a.ts');

    await app.click(`${row(app, 'a.ts', 'staged')} .file-open`);
    await waitUntil(() => app.dialogs.length === 3);
    expect(await app.run(openSide)).toBe('Editing');
    expect(await app.run(openFile)).toBe('a.ts');

    await app.click(button('Close diff'));
    await waitUntil(() => app.dialogs.length === 4);
    expect(await app.run(openSide)).toBe('Editing');

    await chooseAction(app, 'Remove repository from list');
    await waitUntil(() => app.dialogs.length === 5);
    expect(await app.run(repositories)).toEqual(['Harbor']);
    expect(await app.run(openSide)).toBe('Editing');

    await app.emit('before-quit');
    await waitUntil(() => app.dialogs.length === 6);
    expect(app.hostEvents.quits).toBe(0);

    await app.emit('will-close');
    await waitUntil(() => app.dialogs.length === 7);
    expect(app.hostEvents.closed).toBe(0);
    expect(app.hostEvents.quits).toBe(0);

    // Discard edits (answer 1) lets switching files proceed, and quit/window-close prompt and quit cleanly.
    app.confirmDialogs(true);
    await app.click(`${row(app, 'b.ts')} .file-open`);
    await app.shows(openSide, 'Unstaged');
    await app.shows(openFile, 'b.ts');
    expect(app.dialogs.length).toBe(8);

    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.page.type('Y');
    await app.shows(saveDisabled, false);
    await app.emit('will-close');
    await waitUntil(() => app.hostEvents.quits === 1);
    expect(app.dialogs.length).toBe(9);

    // Further typing rearms main's unsaved marker for the before-quit prompt.
    await app.page.type('Z');
    await app.shows(saveDisabled, false);
    await app.emit('before-quit');
    await waitUntil(() => app.hostEvents.quits === 2);
    expect(app.dialogs.length).toBe(10);
  }
);

test.concurrent(
  'Disk changes refresh clean editors, prompt on dirty Save, and save failure keeps text',
  async () => {
    await using app = await start(async ({ git, write }) => {
      await write('sub/a.ts', 'one\ntwo\n');
      await git('add', '.');
      await git('commit', '-qm', 'base');
      await write('sub/a.ts', 'one\nchanged\n');
    });
    await app.click(heading);
    await open(app, 'sub/a.ts');
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);

    // Background refresh while clean shows the new version without a dialog or focus steal.
    const typed = await writeDraft(app);
    await app.repo.write('sub/a.ts', 'one\nexternal\n');
    await app.refresh();
    await app.find(() => {
      const text = Array.from(document.querySelectorAll<HTMLElement>('diffs-container'))
        .find(el => el.checkVisibility())
        ?.shadowRoot?.querySelector('[data-content]')?.textContent;
      return text?.includes('external') ? text : undefined;
    });
    expect(app.dialogs).toEqual([]);
    expect(await app.run(draft)).toEqual(typed);
    expect(await app.run(saveDisabled)).toBeTrue();

    // Dirty edit + disk change says nothing until Save, then asks with disk-changed lead.
    await app.click('.viewer');
    await app.shows(editorActive, true);
    await app.page.type('LOCAL');
    await app.shows(saveDisabled, false);
    await app.repo.write('sub/a.ts', 'one\ndisk later\n');
    await app.refresh();
    expect(app.dialogs).toEqual([]);
    expect(await app.run(codeText)).toContain('LOCAL');

    app.confirmDialogs(false);
    await app.click(saveButton);
    await waitUntil(() => app.dialogs.length === 1);
    expect(app.dialogs.at(-1)).toContain('changed on disk.');
    expect(await app.run(openSide)).toBe('Editing');
    expect(await app.run(codeText)).toContain('LOCAL');
    expect(await Bun.file(join(app.repo.root, 'sub/a.ts')).text()).toBe('one\ndisk later\n');

    app.confirmDialogs(true);
    await app.click(saveButton);
    await app.shows(openSide, 'Unstaged');
    expect(await Bun.file(join(app.repo.root, 'sub/a.ts')).text()).toBe('one\ndisk later\n');

    // Failed write shows error in sidebar and keeps text and focus in editor.
    await app.shows(editDisabled, false);
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.page.type('KEEP');
    await app.shows(saveDisabled, false);
    const subDir = join(app.repo.root, 'sub');
    await chmod(subDir, 0o555);
    try {
      await app.click(saveButton);
      await app.find(() => document.querySelector('.problem pre')?.textContent ?? undefined);
      expect(await app.run(openSide)).toBe('Editing');
      expect(await app.run(codeText)).toContain('KEEP');
      await app.shows(editorActive, true);
    } finally {
      await chmod(subDir, 0o755);
    }
    app.confirmDialogs(true);
    await app.click(cancelButton);
    await app.shows(openSide, 'Unstaged');

    // Clean editor refreshes when disk restores to index (both staged and unstaged entries gone).
    const dialogsBeforeClean = app.dialogs.length;
    await app.shows(editDisabled, false);
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.repo.git('checkout', '--', 'sub/a.ts');
    await app.refresh();
    await app.find(() => {
      const text = Array.from(document.querySelectorAll<HTMLElement>('diffs-container'))
        .find(el => el.checkVisibility())
        ?.shadowRoot?.querySelector('[data-content]')?.textContent;
      return text?.includes('two') && !text.includes('disk later') ? text : undefined;
    });
    expect(app.dialogs.length).toBe(dialogsBeforeClean);
    await app.click(cancelButton);
    await app.shows(openFile, undefined);
  }
);

test.concurrent(
  'Sidebar staging and commit lock work while editing, previews edit source, and unsupported files disable or hide Edit',
  async () => {
    await using app = await start(async ({ git, write }) => {
      await write('a.ts', 'one\n');
      await write('b.ts', 'two\n');
      await write('mixed.txt', 'a\r\nb\n');
      await write('bin.dat', new Uint8Array([0, 1, 2]));
      await write('art.svg', svg('red'));
      await write('doc.md', '# Hello\n');
      await git('add', 'a.ts', 'b.ts');
      await git('commit', '-qm', 'base');
      await write('a.ts', 'one changed\n');
      await write('b.ts', 'two changed\n');
    });
    await app.click(heading);

    // Binary hides Edit; mixed line endings disables Edit with reason in tooltip.
    await app.click(`${row(app, 'bin.dat')} .file-open`);
    await app.shows(openFile, 'bin.dat');
    await app.shows(readyToStage, true);
    expect(
      await app.run(() => document.querySelector('.file-header [aria-label="Edit file"]'))
    ).toBeNull();
    await open(app, 'mixed.txt');
    expect(
      await app.run(() => {
        const el = document.querySelector<HTMLButtonElement>(
          '.file-header [aria-label="Edit file"]'
        );
        return el && { disabled: el.disabled, title: el.title };
      })
    ).toEqual({ disabled: true, title: 'Mixed or lone CR line endings cannot be edited.' });

    // SVG and Markdown previews open source on Edit, Cancel restores visible preview.
    const visiblePreview = (selector: string) =>
      Array.from(document.querySelectorAll<HTMLElement>(selector)).some(el => el.checkVisibility());
    await open(app, 'art.svg');
    expect(await app.run(visiblePreview, '.image-pane img')).toBeTrue();
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    expect(await app.run(visiblePreview, '.image-pane img')).toBeFalse();
    expect(await app.run(codeText)).toContain('<svg');
    await app.click(cancelButton);
    await app.shows(openSide, 'Unstaged');
    expect(await app.run(visiblePreview, '.image-pane img')).toBeTrue();

    await open(app, 'doc.md');
    await choose(app, 'Preview Markdown');
    await app.shows(
      () => document.querySelector<HTMLElement>('.markdown')?.checkVisibility(),
      true
    );
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    expect(await app.run(visiblePreview, '.markdown')).toBeFalse();
    expect(await app.run(codeText)).toContain('# Hello');
    await app.click(cancelButton);
    await app.shows(openSide, 'Unstaged');
    expect(await app.run(visiblePreview, '.markdown')).toBeTrue();

    // Staging the edited file from the sidebar leaves editor open; Cancel switches to Staged.
    await open(app, 'a.ts');
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.page.type('PENDING ');
    await app.shows(saveDisabled, false);
    // While repository is busy with another operation, Save is disabled.
    const held = app.hold('edit');
    await app.click(`${row(app, 'a.ts')} ${button('Stage file')}`);
    await held.held;
    await app.shows(saveDisabled, true);
    held.release();
    await app.shows(saveDisabled, false);
    await app.find(
      sel => (document.querySelector(sel) ? true : undefined),
      row(app, 'a.ts', 'staged')
    );
    expect(await app.run(openSide)).toBe('Editing');
    expect(await app.run(openFile)).toBe('a.ts');
    app.confirmDialogs(true);
    await app.click(cancelButton);
    await app.shows(openSide, 'Staged');
    await app.shows(openFile, 'a.ts');

    // Committing outside while editing leaves editor open; Cancel closes diff when both sides gone.
    await app.shows(editDisabled, false);
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.repo.git('commit', '-qm', 'commit a');
    await app.refresh();
    expect(await app.run(openSide)).toBe('Editing');
    await app.click(cancelButton);
    await app.shows(openFile, undefined);
  }
);

test.concurrent(
  'Gutter width across digit boundaries, horizontal scroll, deleted viewport focus, and narrow Editing badge stay intact',
  async () => {
    const nine = Array.from({ length: 9 }, (_, i) => `const nine_${i + 1} = ${i + 1};`);
    const hundred = code(100);
    const wide = ['const wide = "' + 'x'.repeat(260) + '";', 'const next = 2;'];
    const splitNarrow = 'const narrow = "' + 'n'.repeat(60) + '";\n';
    const bigDelete = [...code(10), ...code(120).map(l => `// removed ${l}`), ...code(10)];
    await using app = await start(async ({ git, write }) => {
      await write('nine.ts', nine);
      await write('shrink.ts', hundred);
      await write('wide.ts', wide);
      await write('split-short.ts', 'short\n');
      await write('split-narrow.ts', splitNarrow);
      await write('deleted.ts', bigDelete);
      await git('add', '.');
      await git('commit', '-qm', 'base');
      await write('nine.ts', nine.with(4, 'const nine_5 = 50;'));
      await write('shrink.ts', hundred.slice(0, 95));
      await git('add', 'shrink.ts');
      await write('wide.ts', wide.with(0, 'const wide = "' + 'y'.repeat(260) + '";'));
      await write('split-short.ts', 'const wide = "' + 'w'.repeat(260) + '";\n');
      await write('split-narrow.ts', 'const wide = "' + 'w'.repeat(260) + '";\n');
      await write('deleted.ts', [...code(10), ...code(10)]);
    });
    await app.click(heading);

    // Horizontal scroll offset survives the VERY FIRST Edit in a fresh window AND Cancel, including unequal split columns.
    const maxScrollLeft = () => {
      const pane = Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll')).find(el =>
        el.checkVisibility()
      )!;
      const cols = pane
        .querySelector('diffs-container')!
        .shadowRoot!.querySelectorAll<HTMLElement>('[data-code]');
      return Math.max(0, ...Array.from(cols, el => el.scrollLeft));
    };
    await open(app, 'wide.ts');
    await app.run(() => {
      const pane = Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll')).find(el =>
        el.checkVisibility()
      )!;
      pane
        .querySelector('diffs-container')!
        .shadowRoot!.querySelector<HTMLElement>('[data-code]')!.scrollLeft = 360;
    });
    const wideBefore = await app.run(visiblePane);
    expect(wideBefore.scrollLeft).toBeGreaterThan(200);
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.settle();
    expect(await app.run(maxScrollLeft)).toBe(wideBefore.scrollLeft);
    await app.click(cancelButton);
    await app.shows(openSide, 'Unstaged');
    await app.shows(maxScrollLeft, wideBefore.scrollLeft);

    // Split mode with shorter or narrower old columns preserves horizontal scroll on Edit and Cancel.
    const splitScrolls = () => {
      const pane = Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll')).find(el =>
        el.checkVisibility()
      )!;
      const root = pane.querySelector('diffs-container')!.shadowRoot!;
      return [
        root.querySelector<HTMLElement>('[data-code][data-deletions]')?.scrollLeft ?? -1,
        root.querySelector<HTMLElement>('[data-code][data-additions]')?.scrollLeft ?? -1,
      ];
    };
    app.command('split_diff');
    for (const name of ['split-short.ts', 'split-narrow.ts']) {
      await open(app, name);
      await app.run(() => {
        const pane = Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll')).find(el =>
          el.checkVisibility()
        )!;
        pane
          .querySelector('diffs-container')!
          .shadowRoot!.querySelector<HTMLElement>('[data-code][data-additions]')!.scrollLeft = 360;
      });
      await app.settle();
      const before = await app.run(splitScrolls);
      expect(before[1]).toBe(360);
      if (name === 'split-short.ts') {
        expect(before[0]).toBe(0);
      } else {
        expect(before[0]).toBeGreaterThan(0);
        expect(before[0]).toBeLessThan(before[1]!);
      }
      await app.click(editButton);
      await app.shows(openSide, 'Editing');
      await app.shows(editorActive, true);
      await app.settle();
      expect(await app.run(splitScrolls)).toEqual(before);
      await app.click(cancelButton);
      await app.shows(openSide, 'Unstaged');
      await app.settle();
      expect(await app.run(splitScrolls)).toEqual(before);
    }
    app.command('split_diff');

    // 9-line LF file (1ch -> 2ch trailing row) keeps identical gutter/text X and caret alignment.
    await open(app, 'nine.ts');
    const nineBefore = await app.run(visiblePane);
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    const nineDuring = await app.run(visiblePane);
    expect(nineDuring.x).toBe(nineBefore.x);
    expect(Math.abs(nineDuring.caretX! - nineDuring.x)).toBeLessThanOrEqual(2);
    await app.click(cancelButton);
    await app.shows(openSide, 'Unstaged');

    // 100 -> 95 staged-only deletion (3ch -> 2ch) keeps identical gutter/text X and caret alignment.
    await open(app, 'shrink.ts', 'staged');
    const shrinkBefore = await app.run(visiblePane);
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    const shrinkDuring = await app.run(visiblePane);
    expect(shrinkDuring.type).toBe('file');
    expect(shrinkDuring.x).toBe(shrinkBefore.x);
    expect(Math.abs(shrinkDuring.caretX! - shrinkDuring.x)).toBeLessThanOrEqual(2);
    await app.click(cancelButton);
    await app.shows(openSide, 'Staged');

    // Collapsed diff sitting at scrollTop 0 keeps its first visible code line on Edit.
    const lateChange = code(220);
    await app.repo.write('late.ts', lateChange);
    await app.repo.git('add', 'late.ts');
    await app.repo.git('commit', '-qm', 'add late');
    await app.repo.write('late.ts', lateChange.with(110, '// change at 110'));
    await app.refresh();
    await open(app, 'late.ts');
    await app.click(button('Collapse unchanged lines'));
    await app.find(() => document.querySelector('[aria-label="Expand unchanged lines"]')?.tagName);
    await app.settle();
    const lateBefore = await app.run(visiblePane);
    expect(lateBefore.scroll).toBe(0);
    expect(lateBefore.line).not.toBe('const item0 = 0;');
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    const anchoredY = await app.run(target => {
      const pane = Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll')).find(el =>
        el.checkVisibility()
      )!;
      const line = Array.from(
        pane
          .querySelector('diffs-container')!
          .shadowRoot!.querySelectorAll('[data-content] [data-line]')
      ).find(el => el.textContent?.trim() === target);
      return line
        ? Math.round(line.getBoundingClientRect().top - pane.getBoundingClientRect().top)
        : undefined;
    }, lateBefore.line);
    expect(anchoredY).toBeDefined();
    expect(Math.abs(anchoredY! - lateBefore.y)).toBeLessThanOrEqual(2);
    await app.click(cancelButton);
    await app.shows(openSide, 'Unstaged');
    await app.click(button('Expand unchanged lines'));
    await app.find(
      () => document.querySelector('[aria-label="Collapse unchanged lines"]')?.tagName
    );

    // Viewport filled only with deleted lines focuses the editor without jumping scroll,
    // and scrolling an already-rendered editable row into view (unchanged render range) establishes the caret via onScroll.
    await open(app, 'deleted.ts');
    // Position scroll so the first editable row after the 120 deleted lines is rendered just below the viewport bottom.
    await scrollCode(app, 1900);
    const justAboveEditable = await app.run(() => {
      const pane = Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll')).find(el =>
        el.checkVisibility()
      )!;
      const firstEditable = Array.from(
        pane
          .querySelector('diffs-container')!
          .shadowRoot!.querySelectorAll<HTMLElement>('[data-content] [data-line]')
      ).find(el => el.dataset['lineType'] !== 'change-deletion' && Number(el.dataset['line']) > 10);
      if (!firstEditable) return -1;
      const paneRect = pane.getBoundingClientRect();
      const targetTop =
        pane.scrollTop + (firstEditable.getBoundingClientRect().top - paneRect.bottom) - 6;
      pane.scrollTop = Math.max(0, Math.floor(targetTop));
      return pane.scrollTop;
    });
    expect(justAboveEditable).toBeGreaterThan(1500);
    await app.settle();
    const delBefore = await app.run(visiblePane);
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    const delDuring = await app.run(visiblePane);
    expect(Math.abs(delDuring.scroll - delBefore.scroll)).toBeLessThanOrEqual(2);
    const rangeBefore = await app.run(() => {
      const pane = Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll')).find(el =>
        el.checkVisibility()
      )!;
      const root = pane.querySelector('diffs-container')!.shadowRoot!;
      const rows = Array.from(root.querySelectorAll<HTMLElement>('[data-content] [data-line]'));
      return {
        caret: !!root.querySelector('[data-caret]'),
        first: rows[0]?.dataset['line'],
        last: rows.at(-1)?.dataset['line'],
        count: rows.length,
      };
    });
    expect(rangeBefore.caret).toBeFalse();
    // Small scroll (+40px) brings that already-rendered editable row into view without changing the render range.
    await app.run(() => {
      const pane = Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll')).find(el =>
        el.checkVisibility()
      )!;
      pane.scrollTop += 40;
    });
    await app.shows(
      () =>
        !!Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll'))
          .find(el => el.checkVisibility())
          ?.querySelector('diffs-container')
          ?.shadowRoot?.querySelector('[data-caret]'),
      true
    );
    const rangeAfter = await app.run(() => {
      const pane = Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll')).find(el =>
        el.checkVisibility()
      )!;
      const rows = Array.from(
        pane
          .querySelector('diffs-container')!
          .shadowRoot!.querySelectorAll<HTMLElement>('[data-content] [data-line]')
      );
      return {
        first: rows[0]?.dataset['line'],
        last: rows.at(-1)?.dataset['line'],
        count: rows.length,
      };
    });
    expect(rangeAfter).toEqual({
      first: rangeBefore.first,
      last: rangeBefore.last,
      count: rangeBefore.count,
    });
    await app.page.type('TYPED');
    await app.shows(saveDisabled, false);
    app.confirmDialogs(true);
    await app.click(cancelButton);
    await app.shows(openSide, 'Unstaged');

    // Narrow pane (355px) keeps the red "Editing" badge label visible.
    await app.shows(editDisabled, false);
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.page.resize(700, 840);
    await app.settle();
    const narrow = await app.run(() => {
      const detail = document.querySelector<HTMLElement>('.detail')!.getBoundingClientRect();
      const header = Array.from(document.querySelectorAll<HTMLElement>('.file-header')).find(el =>
        el.checkVisibility()
      )!;
      const badge = header.querySelector<HTMLElement>('.state-mark[data-state="editing"] span')!;
      const box = badge.getBoundingClientRect();
      return {
        detailWidth: Math.round(detail.width),
        visible: badge.checkVisibility(),
        text: badge.textContent,
        width: Math.round(box.width),
        inside: box.right <= header.getBoundingClientRect().right,
      };
    });
    expect(narrow.detailWidth).toBeLessThanOrEqual(385);
    expect(narrow.visible).toBeTrue();
    expect(narrow.text).toBe('Editing');
    expect(narrow.width).toBeGreaterThan(20);
    expect(narrow.inside).toBeTrue();
  }
);

const frames = (app: App, count = 2) =>
  app.run(
    n =>
      new Promise<void>(resolve => {
        let left = n;
        const tick = () => {
          if (--left <= 0) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    count
  );

test.concurrent(
  'Async Save races, failed status refresh, stale side switch, clean-repo write error, deferred quit cancel, and real hook lock behave safely',
  async () => {
    let pier!: Repo;
    await using app = await start(async ({ git, home, root, write }) => {
      pier = await createRepo(join(home, 'Pier'));
      await write('sub/a.ts', 'harbor base\n');
      await write('b.ts', 'other\n');
      await git('add', '.');
      await git('commit', '-qm', 'base');
      await write('sub/a.ts', 'harbor edit\n');
      await write('b.ts', 'other edit\n');
      await pier.write('p.ts', 'pier base\n');
      await pier.git('add', '.');
      await pier.git('commit', '-qm', 'pier base');
      await pier.write('p.ts', 'pier edit\n');
      return { repos: [root, pier.root] };
    });

    // 1. Delayed post-Save status refresh blocks typing, Cancel, Close, and switching files until Save finishes.
    await app.click(`[title="${app.repo.root}"].repo-open`);
    await app.click(`[title="${pier.root}"].repo-open`);
    await open(app, 'sub/a.ts');
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.page.type('A1 ');
    await app.shows(saveDisabled, false);
    const heldRefresh = app.hold('status', r => r === app.repo.root);
    await app.click(saveButton);
    await heldRefresh.held;
    expect(await app.run(saveDisabled)).toBeTrue();
    expect(await app.run(cancelDisabled)).toBeTrue();
    expect(await app.run(closeDisabled)).toBeTrue();
    // Trusted keystrokes and sidebar navigation while Save / refresh is pending are blocked.
    await app.page.type('x');
    await app.click(
      `[data-row=${JSON.stringify(JSON.stringify([pier.root, 'changes', 'p.ts']))}] .file-open`
    );
    await frames(app, 2);
    expect(await app.run(openSide)).toBe('Editing');
    expect(await app.run(openFile)).toBe('sub/a.ts');
    expect(await app.run(codeText)).not.toContain('x');
    heldRefresh.release();
    await app.shows(openSide, 'Unstaged');
    const savedHarbor = await Bun.file(join(app.repo.root, 'sub/a.ts')).text();
    expect(savedHarbor).toContain('A1 ');
    expect(savedHarbor).not.toContain('x');

    // 1b. While a Save RPC is in flight, leaving is blocked and no Discard dialog is shown.
    await open(app, 'sub/a.ts');
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.page.type('INFLIGHT ');
    await app.shows(saveDisabled, false);
    const heldSave = app.hold('edit', a => a.kind === 'save');
    const dialogsBeforeSaveCancel = app.dialogs.length;
    await app.click(saveButton);
    await heldSave.held;
    await app.page.type('z');
    expect(await app.run(cancelDisabled)).toBeTrue();
    expect(await app.run(closeDisabled)).toBeTrue();
    await app.click(
      `[data-row=${JSON.stringify(JSON.stringify([pier.root, 'changes', 'p.ts']))}] .file-open`
    );
    await frames(app, 2);
    expect(app.dialogs.length).toBe(dialogsBeforeSaveCancel);
    expect(await app.run(openSide)).toBe('Editing');
    heldSave.release();
    await app.shows(openSide, 'Unstaged');
    expect(app.dialogs.length).toBe(dialogsBeforeSaveCancel);
    const savedInflight = await Bun.file(join(app.repo.root, 'sub/a.ts')).text();
    expect(savedInflight).toContain('INFLIGHT ');
    expect(savedInflight).not.toContain('z');

    // 2. Stale Save holds Cancel/Close until post-Save status refresh finishes, then prompts ONCE with "changed on disk"
    // and resolves the surviving Staged side when discarded.
    await open(app, 'b.ts');
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.page.type('LOCAL ');
    await app.shows(saveDisabled, false);
    const holdStaleKeepStatus = app.hold('status', r => r === app.repo.root);
    await app.repo.write('b.ts', 'staged on disk\n');
    await app.repo.git('add', 'b.ts');
    const dialogsBeforeStale = app.dialogs.length;
    app.confirmDialogs(false);
    await app.click(saveButton);
    await holdStaleKeepStatus.held;
    expect(await app.run(cancelDisabled)).toBeTrue();
    expect(await app.run(closeDisabled)).toBeTrue();
    expect(app.dialogs.length).toBe(dialogsBeforeStale);
    holdStaleKeepStatus.release();
    await waitUntil(() => app.dialogs.length === dialogsBeforeStale + 1);
    await app.settle();
    expect(app.dialogs.length).toBe(dialogsBeforeStale + 1);
    expect(app.dialogs.at(-1)).toContain('changed on disk');
    expect(await app.run(openSide)).toBe('Editing');
    await app.shows(editorActive, true);

    // Repeating with Discard edits resolves the refreshed surviving Staged side.
    const holdStaleDiscardStatus = app.hold('status', r => r === app.repo.root);
    app.confirmDialogs(true);
    await app.click(saveButton);
    await holdStaleDiscardStatus.held;
    expect(await app.run(cancelDisabled)).toBeTrue();
    expect(await app.run(openSide)).toBe('Editing');
    holdStaleDiscardStatus.release();
    await app.shows(openSide, 'Staged');
    await app.shows(openFile, 'b.ts');
    expect(app.dialogs.length).toBe(dialogsBeforeStale + 2);
    expect(app.dialogs.at(-1)).toContain('changed on disk');

    // 3. Real pre-commit hook rejects direct Save RPC with repo lock; post-discard edits during deferred quit rearm protection;
    // Keep editing clears closing so Save works afterward.
    const hookGate = join(app.home, 'release-hook');
    const hookStarted = join(app.home, 'hook-started');
    await script(
      join(app.repo.root, '.git/hooks/pre-commit'),
      `touch ${JSON.stringify(hookStarted)}; while [ -d "$HOME" ] && [ ! -e ${JSON.stringify(hookGate)} ]; do sleep 0.05; done`
    );
    await open(app, 'sub/a.ts');
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    const beforeHookText = await Bun.file(join(app.repo.root, 'sub/a.ts')).text();
    const typed = await writeDraft(app);
    expect(typed.text).toBe('draft');
    await app.click(`.repository[data-root="${app.repo.root}"] .composer button.primary`);
    await waitUntil(() => existsSync(hookStarted));
    await app.shows(saveDisabled, true);
    // Direct Save RPC while hook runs must be rejected by main's repo lock before quit is ever requested.
    await expect(
      app.call('edit', {
        kind: 'save',
        target: { root: app.repo.root, side: 'changes', file: { path: 'sub/a.ts', code: 'M' } },
        revision: { head: await app.repo.git('rev-parse', 'HEAD'), branch: 'main' },
        original: beforeHookText,
        text: 'BYPASS\n',
      })
    ).rejects.toThrow('Wait for the current operation to finish.');
    expect(await Bun.file(join(app.repo.root, 'sub/a.ts')).text()).toBe(beforeHookText);

    // Type draft, request quit and confirm Discard while commit runs -> further typing MUST rearm prompt!
    await app.click('.viewer');
    await app.shows(editorActive, true);
    await app.page.type('FIRST ');
    const dialogsBefore = app.dialogs.length;
    app.confirmDialogs(true);
    await app.emit('before-quit');
    await waitUntil(() => app.dialogs.length === dialogsBefore + 1);
    expect(app.hostEvents.quits).toBe(0);
    await app.page.type('MORE ');
    await app.run(() => undefined);
    app.confirmDialogs(false);
    await Bun.write(hookGate, 'go');
    await waitUntil(() => app.dialogs.length === dialogsBefore + 2);
    expect(app.hostEvents.quits).toBe(0);
    await app.shows(saveDisabled, false);
    await app.click(saveButton);
    await app.shows(openSide, 'Unstaged');
    expect(await Bun.file(join(app.repo.root, 'sub/a.ts')).text()).toContain('MORE ');
    await unlink(join(app.repo.root, '.git/hooks/pre-commit'));

    // 3b. Pending repository removal disables Edit so a new dirty editor cannot be opened and dropped.
    await app.click(
      `[data-row=${JSON.stringify(JSON.stringify([pier.root, 'changes', 'p.ts']))}] .file-open`
    );
    await app.shows(openFile, 'p.ts');
    await app.shows(editDisabled, false);
    const heldRemove = app.hold('update', u => 'remove' in u);
    await app.click(button('More actions for Pier'));
    await app.find(() => {
      const item = Array.from(document.querySelectorAll<HTMLElement>('[role=menuitem]')).find(
        ({ textContent }) => textContent?.includes('Remove repository from list')
      );
      item?.click();
      return item?.tagName;
    });
    await heldRemove.held;
    await app.shows(editDisabled, true);
    heldRemove.release();
    await app.shows(repositories, ['Harbor']);

    // 4. Failed write while repo is clean disables Cancel during Save, keeps its error visible, and unlocks Cancel afterward.
    await open(app, 'sub/a.ts');
    await app.shows(editDisabled, false);
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.repo.git('add', 'sub/a.ts');
    await app.repo.git('commit', '-qm', 'clean repo');
    await app.refresh();
    await app.page.type('FAIL ');
    await app.shows(saveDisabled, false);
    const subDir = join(app.repo.root, 'sub');
    await chmod(subDir, 0o555);
    try {
      const heldFailSave = app.hold('edit', a => a.kind === 'save');
      const dialogsBeforeFailCancel = app.dialogs.length;
      await app.click(saveButton);
      await heldFailSave.held;
      expect(await app.run(cancelDisabled)).toBeTrue();
      await frames(app, 2);
      expect(app.dialogs.length).toBe(dialogsBeforeFailCancel);
      heldFailSave.release();
      await app.find(() => document.querySelector('.problem pre')?.textContent ?? undefined);
      await app.settle();
      expect(await app.run(problems)).not.toEqual([]);
      expect(await app.run(openSide)).toBe('Editing');
      await app.shows(editorActive, true);
      expect(await app.run(cancelDisabled)).toBeFalse();
      app.confirmDialogs(false);
      await app.click(cancelButton);
      await waitUntil(() => app.dialogs.length === dialogsBeforeFailCancel + 1);
      expect(app.dialogs.at(-1)).toContain('has unsaved edits');
      expect(await app.run(openSide)).toBe('Editing');
      await app.shows(editorActive, true);
    } finally {
      await chmod(subDir, 0o755);
    }

    // 5. Successful Save followed by a failed status refresh still closes the editor cleanly.
    const heldFailStatus = app.hold('status', r => r === app.repo.root);
    await app.click(saveButton);
    await waitUntil(() => readFileSync(join(app.repo.root, 'sub/a.ts'), 'utf8').includes('FAIL '));
    await heldFailStatus.held;
    await rm(join(app.repo.root, '.git'), { recursive: true, force: true });
    heldFailStatus.release();
    await app.shows(openFile, undefined);
    await app.find(() =>
      Array.from(document.querySelectorAll('.problem pre'), el => el.textContent ?? '').find(t =>
        t.includes('No Git working tree')
      )
    );
  }
);

test.concurrent('Second quit during a transfer exits immediately after Discard edits', async () => {
  await using app = await start(async ({ git, home, write }) => {
    await addRemote({ git, home });
    await write('a.ts', 'base\n');
    await git('add', 'a.ts');
    await git('commit', '-qm', 'base');
    await write('a.ts', 'changed\n');
  });
  const fetchGate = join(app.home, 'release-fetch');
  const fetchStarted = join(app.home, 'fetch-started');
  await script(
    join(app.home, 'slow-upload-pack'),
    `touch ${JSON.stringify(fetchStarted)}; while [ -d "$HOME" ] && [ ! -e ${JSON.stringify(fetchGate)} ]; do sleep 0.05; done; exec git-upload-pack "$@"`
  );
  await app.repo.git('config', 'remote.origin.uploadpack', join(app.home, 'slow-upload-pack'));
  await app.click(heading);
  await open(app, 'a.ts');
  await app.click(editButton);
  await app.shows(openSide, 'Editing');
  await app.shows(editorActive, true);
  await chooseAction(app, 'Fetch');
  await waitUntil(() => existsSync(fetchStarted));
  // 1st quit while clean defers behind transfer (closing=true); type draft; 2nd quit + Discard exits immediately.
  await app.emit('before-quit');
  expect(app.hostEvents.quits).toBe(0);
  await app.click('.viewer');
  await app.shows(editorActive, true);
  await app.page.type('DURING FETCH ');
  const dialogsBefore = app.dialogs.length;
  app.confirmDialogs(true);
  await app.emit('before-quit');
  await waitUntil(() => app.dialogs.length === dialogsBefore + 1);
  await waitUntil(() => app.hostEvents.quits === 1);
  await Bun.write(fetchGate, 'go');
});

test.concurrent(
  'First-open staged clean refresh, diff-to-file focus handoff, and serialized leave approvals prevent data loss',
  async () => {
    let pier!: Repo;
    await using app = await start(async ({ git, home, root, write }) => {
      pier = await createRepo(join(home, 'Pier'));
      await write('first.ts', 'base\n');
      await write('unstaged.ts', 'orig\n');
      await write('composer.ts', 'corig\n');
      await git('add', '.');
      await git('commit', '-qm', 'base');
      await write('first.ts', 'staged\n');
      await git('add', 'first.ts');
      await write('unstaged.ts', 'mod\n');
      await write('composer.ts', 'cmod\n');
      await pier.write('p.ts', 'pier base\n');
      await pier.git('add', 'p.ts');
      await pier.git('commit', '-qm', 'pier base');
      await pier.write('p.ts', 'pier mod\n');
      return { repos: [root, pier.root] };
    });
    await app.click(`[title="${app.repo.root}"].repo-open`);
    await app.click(`[title="${pier.root}"].repo-open`);

    // 1. First diff opened in a fresh window is staged-only; restoring to HEAD updates rendered text AND saved bytes.
    await open(app, 'first.ts', 'staged');
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    expect(await app.run(codeText)).toContain('staged');
    await app.repo.git('checkout', 'HEAD', '--', 'first.ts');
    await app.refresh();
    await app.shows(codeText, 'base');
    await app.page.type('Z');
    await app.shows(saveDisabled, false);
    await app.click(saveButton);
    await app.shows(openSide, 'Unstaged');
    const saved = await Bun.file(join(app.repo.root, 'first.ts')).text();
    expect(saved).toBe('base\nZ');
    expect(saved).not.toContain('staged');

    // 2. Clean refresh that switches item type (diff -> file) restores focus and caret when editor owned focus.
    await open(app, 'unstaged.ts');
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.repo.git('checkout', '--', 'unstaged.ts');
    await app.refresh();
    await app.shows(codeText, 'orig');
    await app.shows(editorActive, true);
    await app.page.type('OK ');
    await app.shows(saveDisabled, false);
    app.confirmDialogs(true);
    await app.click(cancelButton);
    await app.shows(openFile, undefined);

    // 3. Same diff -> file clean refresh preserves focus in the commit composer when user moved there.
    await open(app, 'composer.ts');
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.click(`.repository[data-root="${app.repo.root}"] .composer textarea`);
    await app.shows(() => document.activeElement?.tagName, 'TEXTAREA');
    await app.repo.git('checkout', '--', 'composer.ts');
    await app.refresh();
    await app.shows(codeText, 'corig');
    expect(await app.run(() => document.activeElement?.tagName)).toBe('TEXTAREA');
    await app.click(cancelButton);
    await app.shows(openFile, undefined);

    // 4. Delayed leave approval makes editor inert, blocks concurrent leave/Save, and Keep editing preserves repo and draft.
    await app.click(
      `[data-row=${JSON.stringify(JSON.stringify([pier.root, 'changes', 'p.ts']))}] .file-open`
    );
    await app.shows(openFile, 'p.ts');
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.page.type('DIRTY ');
    await app.shows(saveDisabled, false);
    const heldDiscard = app.hold('mayDiscard');
    await app.click(button('More actions for Pier'));
    await app.find(() => {
      const item = Array.from(document.querySelectorAll<HTMLElement>('[role=menuitem]')).find(
        ({ textContent }) => textContent?.includes('Remove repository from list')
      );
      item?.click();
      return item?.tagName;
    });
    await heldDiscard.held;
    expect(
      await app.run(() => document.querySelector<HTMLElement>('.viewer')?.inert ?? false)
    ).toBeTrue();
    expect(await app.run(saveDisabled)).toBeTrue();
    expect(await app.run(cancelDisabled)).toBeTrue();
    expect(await app.run(closeDisabled)).toBeTrue();
    // Concurrent sidebar navigation while approval is in flight is ignored; wait several frames before Keep editing resolves.
    await app.click(`${row(app, 'first.ts')} .file-open`);
    expect(await app.run(openSide)).toBe('Editing');
    await frames(app, 4);
    app.confirmDialogs(false);
    heldDiscard.release();
    await app.settle();
    expect(await app.run(repositories)).toEqual(['Harbor', 'Pier']);
    expect(await app.run(openSide)).toBe('Editing');
    await app.shows(editorActive, true);
    await app.page.type('AFTER ');
    await app.shows(codeText, 'pier baseDIRTY AFTER pier mod');

    // Clean editor removal closes synchronously without waiting on mayDiscard.
    app.confirmDialogs(true);
    await app.click(cancelButton);
    await app.shows(openSide, 'Unstaged');
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    const holdCleanDiscard = app.hold('mayDiscard');
    await app.click(button('More actions for Pier'));
    await app.find(() => {
      const item = Array.from(document.querySelectorAll<HTMLElement>('[role=menuitem]')).find(
        ({ textContent }) => textContent?.includes('Remove repository from list')
      );
      item?.click();
      return item?.tagName;
    });
    await app.shows(repositories, ['Harbor']);
    expect(await app.run(openFile)).toBeUndefined();
    holdCleanDiscard.release();
  }
);

test.concurrent(
  'Native quit and window close defer approval until an in-flight Save settles in main',
  async () => {
    const realGit = Bun.which('git')!;
    let holdRoot!: string;
    let rootHeld!: string;
    await using app = await start(async ({ git, home, write }) => {
      holdRoot = join(home, 'hold-root');
      rootHeld = join(home, 'root-held');
      await script(
        join(home, 'bin/git'),
        `if [ "$1" = "rev-parse" ] && [ "$2" = "--show-toplevel" ] && [ -e ${JSON.stringify(holdRoot)} ]; then
  touch ${JSON.stringify(rootHeld)}
  while [ -d ${JSON.stringify(home)} ] && [ -e ${JSON.stringify(holdRoot)} ]; do sleep 0.02; done
fi
exec ${JSON.stringify(realGit)} "$@"`
      );
      await Bun.write(
        join(home, '.zprofile'),
        `export PATH=${JSON.stringify(join(home, 'bin'))}:"$PATH"\n`
      );
      await write('a.ts', 'base\n');
      await write('b.ts', 'base b\n');
      await git('add', '.');
      await git('commit', '-qm', 'base');
      await write('a.ts', 'mod a\n');
      await write('b.ts', 'mod b\n');
    });
    await app.click(heading);

    // 1. Stale Save paused inside main's checkRoot + will-close shows EXACTLY ONE "changed on disk" dialog; Keep editing retains focused draft.
    await open(app, 'a.ts');
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.page.type('STALE ');
    await app.shows(saveDisabled, false);
    const dialogsBefore = app.dialogs.length;
    await app.repo.write('a.ts', 'external a\n');
    await Bun.write(holdRoot, '1');
    await app.click(saveButton);
    await waitUntil(() => existsSync(rootHeld));
    expect(await app.run(cancelDisabled)).toBeTrue();
    expect(await app.run(closeDisabled)).toBeTrue();
    app.confirmDialogs(false);
    await app.emit('will-close');
    await frames(app, 2);
    expect(app.dialogs.length).toBe(dialogsBefore);
    expect(app.hostEvents.quits).toBe(0);
    await unlink(holdRoot);
    await unlink(rootHeld);
    await waitUntil(() => app.dialogs.length === dialogsBefore + 1);
    await app.settle();
    expect(app.dialogs.length).toBe(dialogsBefore + 1);
    expect(app.dialogs.at(-1)).toContain('changed on disk');
    expect(app.hostEvents.quits).toBe(0);
    expect(app.hostEvents.closed).toBe(0);
    expect(await app.run(openSide)).toBe('Editing');
    expect(await app.run(codeText)).toContain('STALE ');
    await app.shows(editorActive, true);

    // 1b. Native before-quit during post-stale-Save status refresh shows EXACTLY ONE "changed on disk" dialog,
    // and an explicit leave click after refresh finishes gets fresh "has unsaved edits" approval and navigates.
    const holdPostStaleStatus = app.hold('status', r => r === app.repo.root);
    app.confirmDialogs(false);
    await app.click(saveButton);
    await holdPostStaleStatus.held;
    await app.emit('before-quit');
    await waitUntil(() => app.dialogs.length === dialogsBefore + 2);
    holdPostStaleStatus.release();
    await app.settle();
    expect(app.dialogs.length).toBe(dialogsBefore + 2);
    expect(app.dialogs.at(-1)).toContain('changed on disk');
    expect(app.hostEvents.quits).toBe(0);
    expect(app.hostEvents.closed).toBe(0);
    expect(await app.run(openSide)).toBe('Editing');
    await app.shows(editorActive, true);

    app.confirmDialogs(true);
    await app.click(`${row(app, 'b.ts')} .file-open`);
    await waitUntil(() => app.dialogs.length === dialogsBefore + 3);
    expect(app.dialogs.at(-1)).toContain('has unsaved edits');
    await app.shows(openSide, 'Unstaged');
    await app.shows(openFile, 'b.ts');
    expect(app.dialogs.length).toBe(dialogsBefore + 3);

    // 1c. Reverting a.ts to its index via Save disables Cancel/Close during status refresh and advances to b.ts when done.
    await app.repo.write('a.ts', 'staged a\n');
    await app.repo.git('add', 'a.ts');
    await app.repo.write('a.ts', 'Xstaged a\n');
    await app.refresh();
    await open(app, 'a.ts');
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.page.press('Delete');
    await app.shows(saveDisabled, false);
    const holdRevertStatus = app.hold('status', r => r === app.repo.root);
    await app.click(saveButton);
    await holdRevertStatus.held;
    expect(await app.run(cancelDisabled)).toBeTrue();
    expect(await app.run(closeDisabled)).toBeTrue();
    holdRevertStatus.release();
    await app.shows(openFile, 'b.ts');
    await app.shows(openSide, 'Unstaged');

    // 1d. Failed Save paused in checkRoot + before-quit shows ONE prompt, and Cancel after unlock restores surviving Staged side.
    await app.repo.write('sub/f.ts', 'base f\n');
    await app.repo.git('add', 'sub/f.ts');
    await app.repo.git('commit', '-qm', 'base f');
    await app.repo.write('sub/f.ts', 'staged f\n');
    await app.repo.git('add', 'sub/f.ts');
    await app.repo.write('sub/f.ts', 'unstaged f\n');
    await app.refresh();
    await open(app, 'sub/f.ts');
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.page.type('FAIL ');
    await app.shows(saveDisabled, false);
    await app.repo.git('add', 'sub/f.ts');
    const subDir = join(app.repo.root, 'sub');
    await chmod(subDir, 0o555);
    try {
      const dialogsBeforeFailQuit = app.dialogs.length;
      await Bun.write(holdRoot, '1');
      await app.click(saveButton);
      await waitUntil(() => existsSync(rootHeld));
      expect(await app.run(cancelDisabled)).toBeTrue();
      app.confirmDialogs(false);
      await app.emit('before-quit');
      await frames(app, 2);
      expect(app.dialogs.length).toBe(dialogsBeforeFailQuit);
      await unlink(holdRoot);
      await unlink(rootHeld);
      await waitUntil(() => app.dialogs.length === dialogsBeforeFailQuit + 1);
      await app.settle();
      expect(app.dialogs.length).toBe(dialogsBeforeFailQuit + 1);
      expect(app.dialogs.at(-1)).toContain('has unsaved edits');
      expect(app.hostEvents.quits).toBe(0);
      expect(await app.run(openSide)).toBe('Editing');
      await app.shows(editorActive, true);

      const dialogsBeforeFail = app.dialogs.length;
      app.confirmDialogs(true);
      await app.click(cancelButton);
      await waitUntil(() => app.dialogs.length === dialogsBeforeFail + 1);
      expect(app.dialogs.at(-1)).toContain('has unsaved edits');
      await app.shows(openSide, 'Staged');
      await app.shows(openFile, 'sub/f.ts');
    } finally {
      await chmod(subDir, 0o755);
    }

    // 2. Successful Save paused inside main's checkRoot + before-quit waits for write, then exits cleanly with zero Discard dialog.
    await open(app, 'b.ts');
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.page.type('QUIT ');
    await app.shows(saveDisabled, false);
    const dialogsBeforeQuit = app.dialogs.length;
    await Bun.write(holdRoot, '1');
    await app.click(saveButton);
    await waitUntil(() => existsSync(rootHeld));
    await app.emit('before-quit');
    await frames(app, 2);
    expect(app.dialogs.length).toBe(dialogsBeforeQuit);
    expect(app.hostEvents.quits).toBe(0);
    await unlink(holdRoot);
    await unlink(rootHeld);
    await waitUntil(() => app.hostEvents.quits === 1);
    expect(app.dialogs.length).toBe(dialogsBeforeQuit);
    expect(await Bun.file(join(app.repo.root, 'b.ts')).text()).toContain('QUIT ');
  }
);

test.concurrent(
  'First keystroke in UTF-8 BOM files preserves leading BOM and clean editors follow stage/unstage mode changes',
  async () => {
    await using app = await start(async ({ git, write }) => {
      await write('diff.ts', 'row1\nrow2\nrow3\nrow4\nrow5\nrow6\nrow7\n');
      await git('add', 'diff.ts');
      await git('commit', '-qm', 'base');
      await write('diff.ts', 'row1\nrow2\nrow3\nrow4\nrow5\nrow6\nrow7-mod\n');
      await write('bom-new.json', '\uFEFF{"a":1}\r\n');
      await write('bom-staged.json', '\uFEFF{"b":2}\r\n');
      await git('add', 'bom-staged.json');
    });
    await app.click(heading);

    // 1. Untracked (diff mode) UTF-8 BOM JSON + CRLF file: typing at initial caret keeps BOM at byte 0.
    await open(app, 'bom-new.json');
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.page.type(' ');
    await app.shows(saveDisabled, false);
    await app.click(saveButton);
    await app.shows(openSide, 'Unstaged');
    const savedNew = await Bun.file(join(app.repo.root, 'bom-new.json')).bytes();
    expect(Array.from(savedNew.slice(0, 5))).toEqual([0xef, 0xbb, 0xbf, 0x20, 0x7b]);
    const decodedNew = new TextDecoder('utf-8').decode(savedNew);
    expect(decodedNew).toBe(' {"a":1}\r\n');
    expect(JSON.parse(decodedNew)).toEqual({ a: 1 });

    // 2. Staged-only (plain mode) UTF-8 BOM JSON + CRLF file: typing at initial caret keeps BOM at byte 0 and leaves index untouched.
    await open(app, 'bom-staged.json', 'staged');
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.page.type(' ');
    await app.shows(saveDisabled, false);
    await app.click(saveButton);
    await app.shows(openSide, 'Unstaged');
    const savedStaged = await Bun.file(join(app.repo.root, 'bom-staged.json')).bytes();
    expect(Array.from(savedStaged.slice(0, 5))).toEqual([0xef, 0xbb, 0xbf, 0x20, 0x7b]);
    const decodedStaged = new TextDecoder('utf-8').decode(savedStaged);
    expect(decodedStaged).toBe(' {"b":2}\r\n');
    expect(JSON.parse(decodedStaged)).toEqual({ b: 2 });
    expect(await app.repo.git('show', ':bom-staged.json')).toBe('\uFEFF{"b":2}');

    // 3. Clean open editor switches between colored diff and plain text on sidebar Stage and Unstage
    //    while preserving the caret position across direct, dirty->clean, sidebar, and partial-stage refreshes.
    const paneType = () => {
      const root = Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll'))
        .find(el => el.checkVisibility())
        ?.querySelector('diffs-container')?.shadowRoot;
      return root?.querySelector('[data-file]') ? 'file' : 'diff';
    };
    const clickLineText = async (needle: string) => {
      await frames(app, 2);
      const rect = await app.run(text => {
        const root = Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll'))
          .find(el => el.checkVisibility())
          ?.querySelector('diffs-container')?.shadowRoot;
        const line = Array.from(
          root?.querySelectorAll<HTMLElement>('[data-content] [data-line]') ?? []
        ).find(el => el.textContent?.includes(text));
        const range = document.createRange();
        range.selectNodeContents(line!);
        const { left, top, height } = range.getBoundingClientRect();
        return { left, top, height };
      }, needle);
      await app.page.click(rect.left + 1, rect.top + rect.height / 2);
    };
    const caretOnLine = (needle: string) => {
      const root = Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll'))
        .find(el => el.checkVisibility())
        ?.querySelector('diffs-container')?.shadowRoot;
      const caret = root?.querySelector('[data-caret]')?.getBoundingClientRect();
      const line = Array.from(
        root?.querySelectorAll<HTMLElement>('[data-content] [data-line]') ?? []
      )
        .find(el => el.textContent?.includes(needle))
        ?.getBoundingClientRect();
      return !!caret && !!line && Math.abs(caret.top - line.top) <= 2;
    };
    await open(app, 'diff.ts');
    await app.click(editButton);
    await app.shows(openSide, 'Editing');
    await app.shows(editorActive, true);
    await app.shows(paneType, 'diff');
    expect(await app.run(saveDisabled)).toBeTrue();

    // Place caret on row 7, then Stage and Unstage from the sidebar without stealing focus or moving the caret.
    await clickLineText('row7-mod');
    await app.shows(editorActive, true);
    expect(await app.run(caretOnLine, 'row7-mod')).toBeTrue();
    await app.activate(`${row(app, 'diff.ts', 'changes')} ${button('Stage file')}`);
    await app.shows(paneType, 'file');
    await app.settle();
    expect(await app.run(saveDisabled)).toBeTrue();
    expect(await app.run(editorActive)).toBeFalse();
    await app.shows(() => {
      const root = Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll'))
        .find(el => el.checkVisibility())
        ?.querySelector('diffs-container')?.shadowRoot;
      const caret = root?.querySelector('[data-caret]')?.getBoundingClientRect();
      const line = Array.from(
        root?.querySelectorAll<HTMLElement>('[data-content] [data-line]') ?? []
      )
        .find(el => el.textContent?.includes('row7-mod'))
        ?.getBoundingClientRect();
      return !!caret && !!line && Math.abs(caret.top - line.top) <= 2;
    }, true);
    await app.activate(`${row(app, 'diff.ts', 'staged')} ${button('Unstage file')}`);
    await app.shows(paneType, 'diff');
    await app.settle();
    expect(await app.run(saveDisabled)).toBeTrue();
    expect(await app.run(editorActive)).toBeFalse();

    // Refocus the editor directly (without clicking a line), then verify:
    // 4a. External git add while focused keeps caret on row 7.
    await app.run(() => {
      const root = Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll'))
        .find(el => el.checkVisibility())
        ?.querySelector('diffs-container')?.shadowRoot;
      root?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus({ preventScroll: true });
    });
    await app.shows(editorActive, true);
    await app.repo.git('add', 'diff.ts');
    await app.refresh();
    await app.shows(paneType, 'file');
    await app.shows(editorActive, true);
    // 4b. Dirty -> external git reset -> Backspace back to clean switches to diff and keeps caret on row 7.
    await app.page.type('x');
    await app.shows(saveDisabled, false);
    await app.repo.git('reset', 'HEAD', '--', 'diff.ts');
    await app.refresh();
    await app.page.press('Backspace');
    await app.shows(saveDisabled, true);
    await app.shows(paneType, 'diff');
    await app.shows(editorActive, true);
    // 4c. Partial index change (diff -> diff with same working-tree text) updates diff baseline and keeps caret on row 7.
    const partial = Bun.spawnSync(['git', 'hash-object', '-w', '--stdin'], {
      cwd: app.repo.root,
      stdin: new TextEncoder().encode('row1-idx\nrow2\nrow3\nrow4\nrow5\nrow6\nrow7\n'),
    });
    expect(partial.exitCode).toBe(0);
    await app.repo.git(
      'update-index',
      '--cacheinfo',
      `100644,${partial.stdout.toString().trim()},diff.ts`
    );
    await app.refresh();
    await app.shows(() => {
      const root = Array.from(document.querySelectorAll<HTMLElement>('.diff-scroll'))
        .find(el => el.checkVisibility())
        ?.querySelector('diffs-container')?.shadowRoot;
      return Array.from(
        root?.querySelectorAll<HTMLElement>('[data-content] [data-line]') ?? []
      ).some(el => el.dataset['lineType'] === 'change-deletion' && el.textContent === 'row1-idx');
    }, true);
    await app.shows(editorActive, true);
    await app.page.type('Y');
    await app.shows(saveDisabled, false);
    await app.click(saveButton);
    await app.shows(openSide, 'Unstaged');
    const stagedCaretText = await Bun.file(join(app.repo.root, 'diff.ts')).text();
    expect(stagedCaretText).toBe('row1\nrow2\nrow3\nrow4\nrow5\nrow6\nYrow7-mod\n');
  }
);
