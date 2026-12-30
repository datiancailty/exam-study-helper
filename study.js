export const types = {
  single: '单选题', multi: '多选题', judge: '判断题', blank: '填空题', short: '简答题'
};

const judgments = [
  { label: '√', text: '正确（√）' },
  { label: '×', text: '错误（×）' }
];
const imageOptions = ['A', 'B', 'C', 'D'].map(label => ({ label, text: '' }));
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string';
const unique = values => [...new Set(values)];

export function readManifest(data) {
  const banks = data?.banks;
  if (data?.version !== 'v2' || !Array.isArray(banks) || !banks.length ||
      banks.some(b => !isText(b?.key) || !/^[a-z0-9]+$/.test(b.key) ||
        b.file !== b.key + '.json' || !isText(b.name) || !b.name.trim() ||
        !Number.isInteger(b.after?.total) || b.after.total < 1) ||
      unique(banks.map(b => b.key)).length !== banks.length ||
      banks.reduce((sum, b) => sum + b.after.total, 0) !== data.totals?.after?.total) {
    throw new Error('试卷清单的格式或题量有误');
  }
  return banks;
}

function prepareQuestion(raw, index) {
  const fail = () => { throw new Error('第 ' + (index + 1) + ' 题的数据格式有误'); };
  if (!isText(raw?.id) || !raw.id || !isText(raw.type) || !Object.hasOwn(types, raw.type) ||
      !isText(raw.section) || !isText(raw.stem) || !Array.isArray(raw.images)) fail();

  const { type, options, answer, referenceAnswer, images, imageBindings = [], tableBindings = [] } = raw;
  if (type === 'short' ? !isText(referenceAnswer) : !Array.isArray(answer) || !answer.every(isText)) fail();
  let choices = null;
  if (type === 'judge') {
    choices = judgments;
  } else if (type === 'single' || type === 'multi') {
    if (!Array.isArray(options) || options.some(o => !isText(o?.label) || !isText(o.text))) fail();
    choices = options.length ? options : imageOptions;
  }

  if (!Array.isArray(imageBindings) || images.length !== imageBindings.length ||
      !Array.isArray(tableBindings) || (tableBindings.length && type !== 'short')) fail();
  const pictures = imageBindings.map(({ role, offset }, i) => {
    if (!['stem', 'referenceAnswer', 'options'].includes(role) || raw[role] == null ||
        !Number.isInteger(offset) || offset < 0 || offset > raw[role].length - (role === 'options' ? 1 : 0) ||
        !/^images\/[a-z0-9]+\/[\w-]+\.(png|jpe?g)$/i.test(images[i])) fail();
    return { role, offset, path: images[i] };
  });
  const tables = tableBindings.map(({ offset, rows, columns, scoringColumns }) => {
    if (!Number.isInteger(offset) || offset < 0 || offset >= referenceAnswer.length ||
        !Number.isInteger(rows) || rows < 1 || !Number.isInteger(columns) || columns < 1 ||
        (scoringColumns !== undefined && (!Array.isArray(scoringColumns) ||
          scoringColumns.some(i => !Number.isInteger(i) || i < 1 || i > columns)))) fail();
    const lines = referenceAnswer.slice(offset).split('\n', rows);
    const cells = lines.map(line => line.split('\t'));
    if (lines.length !== rows || cells.some(row => row.length !== columns)) fail();
    return { offset, end: offset + lines.join('\n').length, cells, scoringColumns };
  });
  const hasAnswer = type === 'short'
    ? referenceAnswer.trim() || pictures.some(p => p.role === 'referenceAnswer')
    : answer.length;
  const mismatch = options?.length && answer.some(key => !options.some(o => o.label === key));
  const excluded = !hasAnswer ? 'missing' : mismatch ? 'anomaly' : null;
  const group = raw.section.includes(' / ') ? raw.section.split(' / ')[0] : '';
  return { ...raw, number: index + 1, group, choices, pictures, tables, excluded };
}

export function preparePaper(meta, items) {
  if (!Array.isArray(items) || items.length !== meta.after.total) {
    throw new Error('试题数量与清单不符');
  }
  const questions = items.map(prepareQuestion);
  const byId = new Map(questions.map(q => [q.id, q]));
  if (byId.size !== questions.length) throw new Error('试卷中有重复题号');
  const modules = unique(questions.map(q => q.group).filter(Boolean));
  const sections = unique(questions.map(q => q.section));
  return { meta, questions, byId, modules, sections };
}

export function matchesAnswer(q, indices) {
  if (q.type === 'judge') {
    const key = /^[Xx×]$/.test(q.answer[0]) ? '×' : q.answer[0];
    return q.choices[indices[0]].label === key;
  }
  const labels = new Set(indices.map(index => q.choices[index].label));
  return labels.size === q.answer.length && q.answer.every(label => labels.has(label));
}

export function newView() {
  return { id: null, type: '', module: '', section: '', draft: [] };
}

export function newBank() {
  return { normal: newView(), review: null, answers: {}, order: null };
}

export function visibleQuestions(paper, state, view = state.review || state.normal) {
  const questions = state.order == null ? paper.questions : state.order.map(id => paper.byId.get(id));
  return questions.filter(q =>
    (view !== state.review || state.answers[q.id]?.correct === false) &&
    (!view.type || q.type === view.type) &&
    (!view.module || q.group === view.module) &&
    (!view.section || q.section === view.section)
  );
}

export function summarize(paper, answers) {
  const counts = () => ({ total: 0, answered: 0, correct: 0 });
  const whole = counts();
  const byType = Object.fromEntries(Object.keys(types).map(type => [type, counts()]));
  const anomalies = [];
  let missing = 0;
  for (const q of paper.questions) {
    if (q.excluded === 'missing') missing++;
    else if (q.excluded === 'anomaly') anomalies.push(q);
    else {
      const record = answers[q.id];
      for (const row of [whole, byType[q.type]]) {
        row.total++;
        if (record) row.answered++;
        if (record?.correct) row.correct++;
      }
    }
  }
  return { whole, byType, missing, anomalies };
}

export function checkProgress(data, banks) {
  if (data?.version !== 2 || !['practice', 'study'].includes(data.mode) ||
      !isObject(data.banks) || !isText(data.currentBank) || !Object.hasOwn(data.banks, data.currentBank) ||
      Object.keys(data.banks).some(key => !banks.some(bank => bank.key === key))) {
    throw new Error('请选择本应用导出的 v2 进度文件，检查试卷和模式是否有效');
  }
}

function validSelection(q, indices) {
  return Array.isArray(indices) && indices.length > 0 &&
    (q.type === 'multi' || indices.length === 1) &&
    indices.every(i => Number.isInteger(i) && i >= 0 && i < q.choices.length) &&
    unique(indices).length === indices.length;
}

export function checkBank(state, paper) {
  if (!isObject(state) || !isObject(state.answers)) throw new Error('缺少试卷答题记录');
  const { order } = state;
  if (order != null) {
    const ids = Array.isArray(order) && new Set(order);
    if (!ids || order.length !== paper.questions.length || ids.size !== order.length ||
        !paper.questions.every(q => ids.has(q.id))) {
      throw new Error('乱序题号须完整且不重复，并且都属于本卷');
    }
  }
  // 先按保存时的判分校验错题范围和草稿，整卷合法后再应用新答案。
  const corrections = [];
  for (const [id, record] of Object.entries(state.answers)) {
    const q = paper.byId.get(id);
    const selected = record?.selected;
    if (!q || q.excluded || typeof record?.correct !== 'boolean' ||
        (q.choices
          ? !validSelection(q, selected)
          : !Array.isArray(selected) || selected.length !== 0)) {
      throw new Error('答题记录与试题不符');
    }
    if (q.choices) {
      const correct = matchesAnswer(q, selected);
      if (correct !== record.correct) corrections.push([record, correct]);
    }
  }
  for (const view of [state.normal, ...(state.review === null ? [] : [state.review])]) {
    if (!isObject(view) || !isText(view.type) || (view.type && !Object.hasOwn(types, view.type)) ||
        (view.module !== '' && !paper.modules.includes(view.module)) ||
        (view.section !== '' && (!paper.sections.includes(view.section) ||
          (paper.modules.length && !view.section.startsWith(view.module + ' / '))))) {
      throw new Error('试卷的题型或章节筛选无效');
    }
    const list = visibleQuestions(paper, state, view);
    if (list.length ? !list.some(q => q.id === view.id) : view.id !== null) {
      throw new Error('保存的题号与练习范围不符');
    }
    const current = paper.byId.get(view.id);
    if (!Array.isArray(view.draft) || (view.draft.length &&
        (current?.type !== 'multi' || current.excluded || !validSelection(current, view.draft) ||
         (view === state.normal && state.answers[view.id])))) {
      throw new Error('未提交的多选记录无效');
    }
  }
  for (const [record, correct] of corrections) record.correct = correct;
  if (corrections.length && state.review) {
    const list = visibleQuestions(paper, state, state.review);
    if (list.length && !list.some(q => q.id === state.review.id)) {
      state.review.id = list[0].id;
      state.review.draft = [];
    } else if (!list.length && state.review.id !== null) {
      state.review = null;
    }
  }
}
