import { read, write } from './client.js';
import { options, table, paragraph, states, kwh, node } from './dom.js';

const views = {
  preview: () => import('./preview.js'),
  meter: () => import('./meter.js'),
  purchase: () => import('./purchase.js'),
  history: () => import('./history.js'),
  trace: () => import('./trace.js'),
};

const form = document.querySelector('#scope');
const actions = document.querySelector('#actions');
const summary = document.querySelector('#summary');
const pane = document.querySelector('#panel');
const message = document.querySelector('#message');
const showReadings = document.querySelector('#readings');
const showStatus = document.querySelector('#status');

let catalog;
let selection;
let active;
let generation = 0;
let work;
let changing = false;

function report(text, error = false) {
  message.textContent = text;
  message.dataset.error = String(error);
}

function getScope() {
  const { account, day, kind } = Object.fromEntries(new FormData(form));
  return { account, day, kind, park: catalog.customers[account].park };
}

function refresh() {
  work?.abort();
  work = new AbortController();
  const stamp = ++generation;
  const { signal } = work;
  const scope = selection;
  const isCurrent = () => stamp === generation;

  const scopedRead = (path, extra = {}) => read(path, { ...scope, ...extra }, signal);
  const scopedWrite = async (path, value, success) => {
    if (!isCurrent() || changing) return;
    changing = true;
    try {
      const receipt = await write(path, { ...scope, ...value });
      if (isCurrent()) report(success(receipt.value));
      refresh();
    } catch (error) {
      if (isCurrent()) report(error.message, true);
    } finally {
      changing = false;
    }
  };

  const showError = error => {
    if (isCurrent() && error.name !== 'AbortError') report(error.message, true);
  };

  summary.setAttribute('aria-busy', 'true');
  Promise.all([
    scopedRead('readings'),
    scopedRead('certificate').catch(error => {
      if (error.status === 404) return null;
      throw error;
    }),
  ]).then(([readings, current]) => {
    if (!isCurrent()) return;
    showReadings.replaceChildren(table(['用电户', '计量版本', '用电量', '计量凭据'], readings.map(row => [
      row.title, row.revision ? '第 ' + row.revision + ' 版' : '待收录', row.total === null ? '—' : kwh(row.total),
      row.document ?? '—',
    ]), '园区用电计量'));
    if (current) {
      const hint = current.state === 'review' ? '，原凭证份额继续占用，等待经办复核。' : '。';
      showStatus.replaceChildren(
        node('span', { class: 'tag', 'data-state': current.state }, [states[current.state]]),
        paragraph('第 ' + current.packet.version + ' 版，覆盖 ' + kwh(current.packet.covered) +
          '，凭据 ' + current.packet.reading.document + hint),
      );
    } else {
      showStatus.replaceChildren(paragraph('该客户当日尚未签发。'));
    }
    summary.setAttribute('aria-busy', 'false');
  }).catch(error => {
    if (isCurrent()) summary.setAttribute('aria-busy', 'false');
    showError(error);
  });

  pane.replaceChildren();
  delete pane.dataset.ready;
  if (!active) return;
  const selectedView = active;
  pane.setAttribute('aria-busy', 'true');
  views[selectedView]().then(module => module.render({
    catalog, scope, read: scopedRead, write: scopedWrite, report: showError, signal,
  })).then(content => {
    if (!isCurrent()) return;
    pane.replaceChildren(...content);
    pane.dataset.ready = selectedView;
    pane.setAttribute('aria-busy', 'false');
    performance.mark('desk:' + selectedView + ':ready');
  }).catch(error => {
    if (!isCurrent()) return;
    pane.setAttribute('aria-busy', 'false');
    pane.replaceChildren(paragraph(error.message));
    showError(error);
  });
}

try {
  catalog = await read('catalog');
  form.elements.account.append(...options(Object.entries(catalog.customers).map(([id, row]) => [id, row.title])));
  form.elements.day.value = catalog.defaultDay;
  form.elements.kind.append(...options([['', '全部来源'], ...Object.entries(catalog.kinds)]));
  selection = getScope();

  form.addEventListener('submit', event => {
    event.preventDefault();
    selection = getScope();
    report('');
    refresh();
  });

  actions.addEventListener('click', event => {
    const view = event.target.closest('button')?.dataset.view;
    if (!view) return;
    active = view;
    report('');
    for (const button of actions.querySelectorAll('button')) {
      button.setAttribute('aria-current', String(button.dataset.view === view));
    }
    refresh();
  });
  refresh();
  performance.mark('desk:shell:bound');
} catch (error) {
  report(error.message, true);
  summary.setAttribute('aria-busy', 'false');
}
