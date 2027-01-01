import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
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
const folder = (path: string) => `summary[title="${path}"]`;
const button = (name: string) => `[aria-label="${name}"]`;
const heading = '.repo-open';
const message = '.composer textarea';
const stage = '.file-header .move';

// These run in the page.
const openFile = () => document.querySelector<HTMLElement>('.file-header strong')?.title;
const openSide = () => document.querySelector('.file-header .state-mark')?.textContent;
const focus = () => {
  const active = document.activeElement;
  return active?.getAttribute('title') || active?.ariaLabel;
};
const readyToStage = () =>
  document.querySelector<HTMLButtonElement>('.file-header .move')?.disabled === false;
const painted = () => {
  const image = document.querySelector<HTMLImageElement>('.image-pane img');
  const line = document
    .querySelector('diffs-container')
    ?.shadowRoot?.querySelector('[data-content] [data-line]');
  return image ? image.naturalWidth > 0 : !!line?.checkVisibility();
};
const codeText = () =>
  document
    .querySelector('diffs-container')
    ?.shadowRoot?.querySelector('[data-content]')
    ?.textContent?.trim();
const readingLine = () => {
  const pane = document.querySelector('.diff-scroll')!;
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
        : document.querySelector('details:not([open]) > summary')!;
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
    Array.from(document.querySelectorAll('details'), details => [
      details.querySelector('summary')!.title,
      details.open,
    ]);
  await app.click(heading);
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

  await unlink(join(app.repo.root, 'z/new'));
  await app.refresh();
  await app.shows(() => document.querySelectorAll('.file-open').length, 1);
  expect(await app.run(folders)).toEqual(closed);
  await app.activate(folder('z'));
  await app.shows(folders, [['z/sub', false]]);
  await app.activate(folder('z/sub'));
  await app.shows(folders, [['z/sub', true]]);
  await app.repo.write('z/new', 'text\n');
  await app.refresh();
  await app.shows(folders, [
    ['z', true],
    ['z/sub', true],
  ]);
});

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
