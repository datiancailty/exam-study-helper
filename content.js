export function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function pictureNode(pic, caption) {
  const image = element('img');
  image.alt = caption;
  image.title = '点击放大';
  if (pic.role !== 'options') {
    image.tabIndex = 0;
    image.setAttribute('role', 'button');
    image.onload = () => {
      if (image.naturalWidth <= 200 && image.naturalHeight <= 100) image.className = 'inline-icon';
    };
  }
  image.onerror = () => { image.alt = caption + '加载失败，请重新加载页面'; };
  image.src = './assets/' + pic.path;
  return image;
}

function answerTable({ cells, scoringColumns }) {
  const region = element('div', undefined, 'table-scroll');
  region.tabIndex = 0;
  const table = element('table');
  table.setAttribute('aria-label', '参考答案表格');
  const body = element('tbody');
  for (const row of cells) {
    const tr = element('tr');
    const header = !scoringColumns && row.at(-1) === cells[0].at(-1);
    row.forEach((value, i) => {
      const cell = element(header ? 'th' : 'td', value);
      if (header) cell.scope = 'col';
      if (scoringColumns?.includes(i + 1)) cell.className = 'points';
      tr.append(cell);
    });
    body.append(tr);
  }
  table.append(body);
  region.append(table);
  return region;
}

export function renderText(target, q, field) {
  const text = q[field];
  const parts = q.pictures.filter(pic => pic.role === field);
  if (field === 'referenceAnswer') parts.push(...q.tables);
  parts.sort((a, b) => a.offset - b.offset);
  let cursor = 0;
  target.replaceChildren();
  for (const part of parts) {
    target.append(text.slice(cursor, part.offset));
    if (part.path) {
      target.append(pictureNode(part, field === 'stem' ? '题干配图' : '参考答案配图'));
      cursor = part.offset;
    } else {
      target.append(answerTable(part));
      cursor = part.end;
    }
  }
  target.append(text.slice(cursor));
}

export function renderSolution(target, q) {
  if (q.type === 'short') {
    renderText(target, q, 'referenceAnswer');
  } else {
    const list = element('ol', undefined, 'blanks');
    q.answer.forEach((answer, i) => {
      const item = element('li');
      item.append(element('span', '第 ' + (i + 1) + ' 空'), element('div', answer));
      list.append(item);
    });
    target.replaceChildren(list);
  }
}

export function renderChoices(target, q) {
  target.replaceChildren();
  target.className = q.type;
  if (!q.choices) return;
  if (q.options?.length === 0) target.classList.add('image-choices');
  q.choices.forEach(({ label, text }, index) => {
    const button = element('button', undefined, 'choice');
    button.dataset.index = index;
    if (q.type !== 'judge') button.append(element('span', label, 'letter'));
    if (text) button.append(element('span', text, 'choice-text'));
    for (const pic of q.pictures) {
      if (pic.role === 'options' && pic.offset === index) {
        button.append(pictureNode(pic, '选项 ' + label + ' 配图'));
        button.setAttribute('aria-keyshortcuts', 'Alt+Enter');
        button.title = '点击配图或按 Alt + Enter 放大';
      }
    }
    target.append(button);
  });
}
