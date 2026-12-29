// App shell: builds the sidebar from the section list and shows one section at a time.
//
// TO ADD A NEW SECTION:
//   1. Create src/renderer/sections/<name>.js that exports a section object:
//        { id, title, icon, mount(root) }   (optional: unmount())
//      mount(root) fills root and can return a cleanup function.
//   2. Import it below and add it to the `sections` list.
// The sidebar shows the sections in the order of this list.

import { el, clear } from './ui.js';
import { askSection } from './sections/ask.js';
import { documentsSection } from './sections/documents.js';
import { imagesSection } from './sections/images.js';
import { guidesSection } from './sections/guides.js';
import { filesSection } from './sections/files.js';
import { officeSection } from './sections/office.js';
import { passwordsSection } from './sections/passwords.js';
import { settingsSection } from './sections/settings.js';

const sections = [askSection, documentsSection, imagesSection, guidesSection, filesSection, officeSection, passwordsSection, settingsSection];

const nav = document.getElementById('nav');
const main = document.getElementById('main');
let active = null;

function show(id) {
  const section = sections.find((item) => item.id === id) || sections[0];
  if (active && typeof active.cleanup === 'function') {
    try {
      active.cleanup();
    } catch {
      // Ignore cleanup problems.
    }
  }
  for (const button of nav.querySelectorAll('.nav-btn')) {
    button.classList.toggle('active', button.dataset.id === section.id);
    button.setAttribute('aria-current', button.dataset.id === section.id ? 'page' : 'false');
  }
  clear(main);
  const root = el('div', { class: 'section' });
  main.append(root);
  const cleanup = section.mount(root);
  active = { id: section.id, cleanup };
  root.querySelector('h1')?.focus?.();
}

function buildNav() {
  clear(nav);
  for (const section of sections) {
    nav.append(
      el(
        'button',
        {
          class: 'nav-btn',
          type: 'button',
          dataset: { id: section.id },
          onclick: () => show(section.id),
        },
        el('span', { class: 'nav-icon', text: section.icon || '•' }),
        el('span', { text: section.title })
      )
    );
  }
}

async function showDataFolder() {
  const foot = document.getElementById('sidebar-foot');
  try {
    const info = await window.desk.settings.get();
    foot.textContent = `Data folder: ${info.dirs.dataDir}`;
    foot.title = info.dirs.dataDir;
  } catch {
    foot.textContent = 'Data folder: AutomataData';
  }
}

buildNav();
show(sections[0].id);
showDataFolder();
