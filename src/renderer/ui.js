// Small DOM helpers shared by all sections. No framework, no external code.

/** Create an element: el('button', { class: 'btn', onclick: fn }, 'Text') */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'htmlFor') node.htmlFor = value;
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  append(node, children);
  return node;
}

function append(parent, children) {
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/** Section title block used by every section. */
export function sectionHead(title, description, extra = []) {
  return el('div', { class: 'section-head' }, el('div', {}, el('h1', { text: title }), el('p', { text: description })), ...extra);
}

/** Status line. Use type: 'info' | 'ok' | 'error' | 'warn'. */
export function setStatus(node, message, type = 'info') {
  node.textContent = message || '';
  node.className = message ? `status ${type}` : 'status';
}

export function errorMessage(err) {
  return (err && err.message) || 'Something went wrong. Try again.';
}
