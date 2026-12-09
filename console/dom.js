export const states = { current: '有效', review: '待复核', cancelled: '已撤回', replaced: '历史版本' };

export const transferStates = { live: '有效中', recalled: '已收回', expired: '已到期' };

export function node(name, attributes = {}, children = []) {
  const element = document.createElement(name);
  for (const [key, value] of Object.entries(attributes)) {
    if (value !== undefined && value !== null) element.setAttribute(key, String(value));
  }
  for (const child of children) {
    if (child !== undefined && child !== null) element.append(child);
  }
  return element;
}

export function h2(text) {
  return node('h2', {}, [text]);
}

export function paragraph(text, attributes) {
  return node('p', attributes, [text]);
}

export function table(headers, rows, name) {
  if (!rows.length) return paragraph('暂无记录。');
  const header = node('thead', {}, [node('tr', {}, headers.map(header => node('th', { scope: 'col' }, [header])))]);
  const body = node('tbody', {}, rows.map(row => node('tr', {}, row.map(cell => node('td', {}, [cell])))));
  return node('div', { class: 'table-region', role: 'region', tabindex: '0', 'aria-label': name }, [
    node('table', {}, [header, body]),
  ]);
}

export function options(records) {
  return records.map(([value, label]) => node('option', { value }, [label]));
}

export function field(label, input, wide = false) {
  return node('label', { class: wide ? 'span-form' : null }, [label, input]);
}

export function textField(label, name, attributes = {}) {
  return field(label, node('input', { name, required: '', ...attributes }));
}

export function noteField(label, name, attributes = {}) {
  return field(label, node('textarea', { name, required: '', maxlength: 240, ...attributes }), true);
}

export function selectField(label, name, entries) {
  return field(label, node('select', { name }, options(entries)));
}

export function button(text, handler, attributes = {}) {
  const control = node('button', { type: 'button', ...attributes }, [text]);
  if (handler) control.addEventListener('click', handler);
  return control;
}

export function edit(label, fields, submit) {
  const control = button(label, null, { type: 'submit' });
  const form = node('form', { class: 'edit' }, [...fields, control]);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    control.disabled = true;
    try {
      await submit(Object.fromEntries(new FormData(form)));
    } finally {
      control.disabled = false;
    }
  });
  return form;
}

export function disclosure(label, contents) {
  return node('details', {}, [node('summary', {}, [label]), ...contents]);
}

export function hourLabel(hour) {
  return String(hour).padStart(2, '0') + ':00';
}

export function kwh(value) {
  return value.toLocaleString('zh-CN') + ' kWh';
}

export function parseHours(value) {
  const entries = value.trim().split(/[\s,，]+/u);
  if (entries.length !== 24 || entries.some(entry => !/^\d+$/.test(entry) || Number(entry) > 500000)) {
    throw new Error('请填写 24 个有效小时电量，按 00 时至 23 时顺序，用空格或逗号隔开。');
  }
  return entries.map(Number);
}
