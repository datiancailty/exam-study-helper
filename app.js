import {
  types, readManifest, preparePaper, matchesAnswer, newView, newBank,
  visibleQuestions, summarize, checkProgress, checkBank
} from './study.js';
import { element, renderText, renderSolution, renderChoices } from './content.js';

const $ = id => document.getElementById(id);
const storageKey = 'exam-study-helper:v2';
const pageSize = 30;
const cache = new Map();
const pendingPapers = new Map();
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 });

let banks, progress, paper, state, view, list, index, question;
let selected, result, revealed, timer;
let requestId = 0;

function notice(text, error = false) {
  $('notice').textContent = text;
  $('notice').className = error ? 'warning' : 'success';
  $('notice').hidden = !text;
}

function save() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(progress));
    if (!$('notice').hidden) notice('');
  } catch {
    notice('无法在此浏览器保存进度。请导出进度以免丢失。', true);
  }
}

function stopAdvance() {
  clearTimeout(timer);
}

// 弹窗打开时同步收尾，异步 close 到达时可能已经开始了下一次作答。
function pauseReview() {
  stopAdvance();
  if (state.review && result === true) renderView();
}

function disableTransfer(disabled) {
  $('searchToggle').disabled = $('import').disabled = $('export').disabled = disabled;
}

function setLoading(message, retry = false) {
  $('workspace').hidden = true;
  $('loading').hidden = false;
  $('loadText').textContent = message;
  $('retry').hidden = !retry;
  disableTransfer(true);
}

async function readData(file) {
  const response = await fetch('./data/' + file);
  if (!response.ok) throw new Error('读取 ' + file + ' 失败（HTTP ' + response.status + '）');
  try {
    return await response.json();
  } catch {
    throw new Error(file + ' 不是有效的 JSON 文件');
  }
}

function loadPaper(key) {
  if (cache.has(key)) return Promise.resolve(cache.get(key));
  if (!pendingPapers.has(key)) {
    const meta = banks.find(b => b.key === key);
    const request = readData(meta.file).then(items => {
      const data = preparePaper(meta, items);
      cache.set(key, data);
      return data;
    }).finally(() => pendingPapers.delete(key));
    pendingPapers.set(key, request);
  }
  return pendingPapers.get(key);
}

function setChoices(select, entries, value) {
  select.replaceChildren(...entries.map(([id, label]) => new Option(label, id)));
  select.value = value;
}

async function start() {
  setLoading('正在读取试卷清单');
  try {
    banks = readManifest(await readData('manifest.json'));
  } catch (error) {
    setLoading('试卷清单加载失败。' + error.message + '。请通过 HTTP 服务打开并重试。', true);
    return;
  }
  progress = { version: 2, mode: 'practice', currentBank: banks[0].key, banks: {} };
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved) {
      const data = JSON.parse(saved);
      checkProgress(data, banks);
      progress = data;
    }
  } catch {
    notice('无法读取本机进度，已打开初始试卷。可从已导出的文件恢复进度。', true);
  }
  setChoices($('bank'), banks.map(b => [b.key, b.name + '（' + b.after.total + ' 题）']), progress.currentBank);
  $('bank').disabled = false;
  await switchBank(progress.currentBank, false);
}

async function switchBank(key, persist = true, targetId) {
  stopAdvance();
  const request = ++requestId;
  setLoading('正在加载试卷');
  let data;
  try {
    data = await loadPaper(key);
  } catch (error) {
    if (request === requestId) setLoading('试卷加载失败。' + error.message + '。请重试或切换试卷。', true);
    return;
  }
  if (request !== requestId) return;
  const saved = progress.banks[key];
  if (Object.hasOwn(progress.banks, key)) {
    try {
      checkBank(saved, data);
    } catch (error) {
      notice('无法恢复本卷进度。' + error.message + '。本卷已从头打开。', true);
      delete progress.banks[key];
      persist = false;
    }
  }
  activate(data, targetId);
  if (persist) save();
}

function activate(data, targetId) {
  paper = data;
  const key = paper.meta.key;
  progress.currentBank = $('bank').value = key;
  state = progress.banks[key] ??= newBank();
  $('loading').hidden = true;
  $('workspace').hidden = false;
  disableTransfer(false);
  $('sheetToggle').setAttribute('aria-expanded', 'false');
  const target = paper.byId.get(targetId);
  if (target) locateSearchResult(state, target);
  renderView();
  if (target) {
    $('card').focus({ preventScroll: true });
    $('card').scrollIntoView({ block: 'start' });
  }
}

function renderFilters() {
  const nested = paper.modules.length > 0;
  $('moduleField').hidden = !nested;
  $('type').value = view.type;
  setChoices($('module'), [['', '全部模块'], ...paper.modules.map(m => [m, m])], view.module);
  const prefix = view.module && view.module + ' / ';
  const sections = paper.sections.filter(s => s.startsWith(prefix));
  const label = nested ? '子节' : '章节';
  $('section').setAttribute('aria-label', label);
  setChoices($('section'), [['', '全部' + label], ...sections.map(s => [s, s.slice(prefix.length)])], view.section);
  $('review').setAttribute('aria-pressed', Boolean(state.review));
  $('reviewText').textContent = state.review ? '返回整卷' : '错题本';
  $('wrongCount').hidden = Boolean(state.review);
  $('shuffle').setAttribute('aria-pressed', state.order != null);
  $('reshuffle').hidden = state.order == null;
  for (const mode of ['practice', 'study']) $(mode).setAttribute('aria-pressed', mode === progress.mode);
}

function chapterLabel({ section, type }) {
  const name = section.trim().replace(/^[一二三四五六七八九十\d]+、\s*/, '')
    .replace(/[：:]$/, '').replace(/题$/, '').replace(/^([单多])项选择$/, '$1选');
  return name + '题' === types[type] ? '' : section;
}

function renderView(orderChanged = false) {
  stopAdvance();
  view = state.review || state.normal;
  list = visibleQuestions(paper, state);
  index = Math.max(0, list.findIndex(q => q.id === view.id));
  const keepAttempt = orderChanged && question === list[index] && (revealed || result !== null);
  question = list[index];
  view.id = question?.id ?? null;
  renderFilters();
  renderOverview();
  renderSheet();
  $('empty').hidden = Boolean(question);
  $('question').hidden = $('navigation').hidden = !question;
  if (!question) {
    result = null;
    delete $('card').dataset.questionId;
    $('answerContent').replaceChildren();
    const filtered = view.type || view.module || view.section;
    const cleared = state.review && !Object.values(state.answers).some(a => !a.correct);
    $('emptyTitle').textContent = cleared ? '本卷暂无错题' : '当前筛选没有题目';
    $('emptyText').textContent = cleared ? '返回整卷，可以从上次的位置继续。' : '请更换题型或章节。';
    $('resetFilters').hidden = !filtered || cleared;
    $('resetFilters').textContent = '清除筛选';
    return;
  }
  $('position').replaceChildren(element('strong', index + 1), ' / ' + list.length);
  $('position').title = '原卷第 ' + question.number + ' 题 · ' + question.id;
  $('prev').disabled = index === 0;
  if (keepAttempt) return;
  const saved = !state.review && question.choices && progress.mode === 'practice' && state.answers[question.id];
  selected = saved ? [...saved.selected] : progress.mode === 'practice' ? view.draft : [];
  result = saved ? saved.correct : null;
  revealed = false;
  $('card').dataset.questionId = question.id;
  $('typeTag').textContent = types[question.type];
  $('chapter').textContent = chapterLabel(question);
  renderText($('stem'), question, 'stem');
  renderChoices($('options'), question);
  $('answerContent').replaceChildren();
  let note = '';
  if (question.options?.length === 0) note = '选项见上图';
  else if (question.options && !question.excluded) {
    const labels = question.options.map(o => o.label);
    if (new Set(labels).size !== labels.length) {
      note = progress.mode === 'study'
        ? '原标答 ' + question.answer.join('、') + '，标号重复，无法确定具体选项。'
        : '原卷选项标号重复，按原标号判分。';
    } else if (progress.mode === 'study' && question.type === 'multi') {
      note = orderedAnswerNote(question);
    }
  }
  $('choiceNote').hidden = !note;
  $('choiceNote').textContent = note;
  renderAttempt();
}

function orderedAnswerNote({ id, answer }) {
  if (id === '2017-B265' || id === 'atg-B1525') return '按空位顺序：' + answer.join(' → ');
  if (id === 'atg-B2029') return 'FC：' + answer.slice(0, 5).join('、') + '　FO：' + answer.slice(5).join('、');
  if (id === 'mechanical-B1008') return '原标答 ' + answer.join('、') + '，未注明两空如何分组。';
  return '';
}

function isAnswerChoice(q, index) {
  if (q.type === 'judge') return matchesAnswer(q, [index]);
  const label = q.choices[index].label;
  return q.answer.includes(label) && q.choices.filter(option => option.label === label).length === 1;
}

function renderAttempt() {
  const q = question;
  const studying = progress.mode === 'study';
  const locked = studying || Boolean(q.excluded) || result !== null;
  const selfCheck = !q.choices && !locked;
  const multiple = q.type === 'multi';
  const showAnswer = !q.excluded && (studying || result === false);
  for (const button of $('options').children) {
    const index = Number(button.dataset.index);
    const chosen = selected.includes(index);
    const right = showAnswer ? isAnswerChoice(q, index) : chosen && result === true;
    button.setAttribute('aria-disabled', locked);
    button.setAttribute('aria-pressed', chosen);
    button.classList.toggle('right', right);
    button.classList.toggle('wrong', chosen && result === false && !right);
  }
  $('confirm').hidden = !multiple || locked;
  $('confirm').disabled = !selected.length;
  $('reveal').hidden = !selfCheck || revealed;
  $('remembered').hidden = $('forgot').hidden = !selfCheck || !revealed;
  $('solution').hidden = Boolean(q.choices || q.excluded) || !(studying || revealed);
  if (!$('solution').hidden && !$('answerContent').hasChildNodes()) renderSolution($('answerContent'), q);

  const feedback = $('feedback');
  feedback.replaceChildren();
  feedback.className = '';
  if (q.excluded) {
    feedback.className = 'warning';
    if (q.excluded === 'missing') feedback.append(element('strong', '原卷无答案'));
    else {
      const labels = q.options.map(o => o.label).join(' / ');
      feedback.append(element('strong', '原卷标答异常'), '原标答 ' + q.answer.join('、') + ' 不在选项 ' + labels + ' 中。');
    }
    feedback.append('本题不计分，可跳过。');
  } else {
    if (result !== null) {
      feedback.className = result ? 'success' : 'failure';
      feedback.append(element('strong', result ? '回答正确' : '回答错误'));
    }
    if (q.choices && result !== null) {
      feedback.append(element('span', '标准答案　' + q.answer.join('、')));
    }
  }
  feedback.hidden = !feedback.hasChildNodes();
  let tip = '';
  if (studying) tip = '背题模式不计分';
  else if (!locked) tip = multiple ? '可选一项或多项' : '答对后自动进入下一题';
  else if (result === false) tip = '已加入本卷错题本';
  $('tip').textContent = tip;
}

function renderOverview() {
  const { whole } = summarize(paper, state.answers);
  $('gradable').textContent = $('progress').max = whole.total;
  $('answered').textContent = $('progress').value = whole.answered;
  $('correctCount').textContent = whole.correct;
  $('wrongCount').textContent = $('incorrectCount').textContent = whole.answered - whole.correct;
  $('remaining').textContent = whole.total - whole.answered;
}

function renderSheet(page = Math.floor(index / pageSize)) {
  const count = Math.ceil(list.length / pageSize);
  const pages = Array.from({ length: count }, (_, n) =>
    [n, (n * pageSize + 1) + ' – ' + Math.min((n + 1) * pageSize, list.length)]);
  $('pageField').hidden = count <= 1;
  setChoices($('sheetPage'), pages, page);
  const start = page * pageSize;
  const buttons = list.slice(start, start + pageSize).map((q, i) => {
    const record = state.answers[q.id];
    const status = q.excluded ? 'excluded' : !record ? '' : record.correct ? 'good' : 'bad';
    const button = element('button', start + i + 1, status);
    button.dataset.index = start + i;
    button.title = '原卷第 ' + q.number + ' 题 · ' + q.id;
    if (q === question) button.setAttribute('aria-current', 'true');
    const label = q.excluded ? '不计分' : !record ? '未答' : record.correct ? '答对' : '答错';
    button.setAttribute('aria-label', '第 ' + (start + i + 1) + ' 题，' + label);
    return button;
  });
  $('numbers').replaceChildren(...buttons);
  $('excludedKey').hidden = !list.some(q => q.excluded);
  $('rangeCount').textContent = (state.review ? '错题 ' : '共 ') + list.length + ' 题';
}

function navigate(orderChanged = false) {
  $('sheetToggle').setAttribute('aria-expanded', 'false');
  renderView(orderChanged);
  save();
  if ($('card').getBoundingClientRect().top < 0) $('card').scrollIntoView({ block: 'start' });
}

function reshuffle() {
  const previous = state.order ?? paper.questions.map(q => q.id);
  const order = previous.slice();
  do {
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
  } while (order.length > 1 && order.every((id, i) => id === previous[i]));
  state.order = order;
  state.normal.draft = [];
  view.draft = [];
  view.id = null;
  navigate(true);
}

function setViewQuestion(target, id) {
  if (id !== target.id) target.draft = [];
  target.id = id;
}

function locateSearchResult(bank, q) {
  if (bank.review && bank.answers[q.id]?.correct !== false) bank.review = null;
  const target = bank.review || bank.normal;
  if (target.type && target.type !== q.type) target.type = '';
  if (target.module && target.module !== q.group) {
    target.module = target.section = '';
  } else if (target.section && target.section !== q.section) {
    target.section = '';
  }
  setViewQuestion(target, q.id);
}

function goTo(id) {
  setViewQuestion(view, id);
  navigate();
}

function move(step) {
  stopAdvance();
  if (step > 0 && state.review && result === true) {
    navigate();
  } else if (list[index + step]) {
    goTo(list[index + step].id);
  } else if (step > 0) {
    $('question').hidden = $('navigation').hidden = true;
    $('empty').hidden = $('resetFilters').hidden = false;
    $('emptyTitle').textContent = '已到本组末尾';
    $('emptyText').textContent = '可从答题卡跳转，或交卷查看整卷成绩。';
    $('resetFilters').textContent = '回到首题';
    if ($('card').getBoundingClientRect().top < 0) $('card').scrollIntoView({ block: 'start' });
  }
}

function grade(correct) {
  if (result !== null || question.excluded || progress.mode === 'study') return;
  result = correct;
  view.draft = [];
  state.answers[question.id] = { selected: [...selected], correct };
  // 绿显期间仍展示刚做完的错题，但断点要指向缩短后的列表。
  if (state.review && correct) {
    view.id = list[index + 1]?.id ?? (index > 0 ? list[0].id : null);
  }
  save();
  renderAttempt();
  renderOverview();
  renderSheet();
  $('feedback').scrollIntoView({ block: 'nearest' });
  if (correct) timer = setTimeout(() => move(1), 520);
}

function choose(i) {
  if (result !== null || question.excluded || progress.mode === 'study') return;
  if (question.type === 'multi') {
    selected = selected.includes(i) ? selected.filter(n => n !== i) : [...selected, i];
    view.draft = selected;
    save();
    renderAttempt();
  } else {
    selected = [i];
    grade(matchesAnswer(question, selected));
  }
}

function switchReview(enabled) {
  state.review = enabled ? newView() : null;
  navigate();
}

function showSummary() {
  pauseReview();
  const { whole, byType, missing, anomalies } = summarize(paper, state.answers);
  const rate = row => row.total ? percent.format(row.correct / row.total) : '—';
  $('summaryName').textContent = paper.meta.name + ' · 共 ' + paper.questions.length + ' 题';
  $('score').textContent = rate(whole);
  $('scoreDetail').textContent = '整卷正确率 · 答对 ' + whole.correct + ' / 可计分 ' + whole.total + ' 题';
  const rows = [['整卷', whole], ...Object.entries(types).map(([type, name]) => [name, byType[type]])];
  $('summaryRows').replaceChildren(...rows.map(([name, row]) => {
    const tr = element('tr');
    tr.append(element('th', name), element('td', row.answered), element('td', row.total - row.answered),
      element('td', row.correct + ' / ' + row.total), element('td', rate(row)));
    return tr;
  }));
  const details = anomalies.map(q => '第 ' + q.number + ' 题，原标答 ' + q.answer.join('、'));
  $('excludedSummary').textContent = '原卷无答案 ' + missing + ' 题，标答异常 ' +
    anomalies.length + ' 题' + (details.length ? '（' + details.join('、') + '）' : '') + '，均不计分。';
  $('redo').disabled = whole.answered === whole.correct;
  $('summary').showModal();
}

function openImage(image) {
  pauseReview();
  const large = $('largeImage');
  large.src = image.src;
  large.alt = image.alt;
  large.classList.remove('actual-size');
  $('preview').showModal();
}

function exportProgress() {
  const file = new Blob([JSON.stringify(progress, null, 2)], { type: 'application/json' });
  const link = element('a');
  link.href = URL.createObjectURL(file);
  link.download = '刷题学习助手-v2-进度.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function importProgress(file) {
  stopAdvance();
  $('workspace').inert = true;
  $('bank').disabled = true;
  disableTransfer(true);
  notice('正在校验进度文件');
  let data;
  try {
    data = JSON.parse(await file.text());
    checkProgress(data, banks);
    for (const [key, saved] of Object.entries(data.banks)) checkBank(saved, await loadPaper(key));
    localStorage.setItem(storageKey, JSON.stringify(data));
  } catch (error) {
    const reason = error instanceof SyntaxError ? '文件不是有效的 JSON' : error.message;
    notice('导入失败，原进度已保留。' + reason + '。', true);
    return;
  } finally {
    $('workspace').inert = false;
    $('bank').disabled = false;
    disableTransfer(false);
    $('progressFile').value = '';
  }
  progress = data;
  activate(cache.get(progress.currentBank));
  notice('进度已导入，已恢复上次的试卷和位置。');
}

const searchDialog = $('searchDialog');
const searchInput = $('searchInput');
const searchIndex = new Map();
const searchPageSize = 50;
let search, searchText = '', searchBank = '', searchType = '';

function indexPaper({ meta, questions }) {
  if (searchIndex.has(meta.key)) return;
  const rows = questions.map(q => {
    const options = (q.options ?? []).map(o => o.text).join('\n');
    const answer = [...(q.answer ?? []), q.referenceAnswer].filter(Boolean).join('\n');
    const text = [q.stem, options, answer, q.section, q.group].join('\n').toLowerCase();
    return { meta, q, options, answer, text, stem: q.stem.toLowerCase() };
  });
  searchIndex.set(meta.key, rows);
}

function parseSearch(text) {
  return text.trim().toLowerCase().replace(/\s+/g, ' ').replace(/ ?\/ ?/g, '/')
    .split(' ').map(group => group.split('/').filter(Boolean)).filter(group => group.length);
}

function findQuestions(groups, terms) {
  const direct = [], other = [];
  // 始终按清单和原始题序遍历，不受试卷加载顺序和练习乱序影响。
  for (const bank of search.scope) {
    for (const row of searchIndex.get(bank.key) ?? []) {
      if (searchType && row.q.type !== searchType) continue;
      if (!groups.every(group => group.some(word => row.text.includes(word)))) continue;
      const bucket = terms.some(word => row.stem.includes(word)) ? direct : other;
      bucket.push(row);
    }
  }
  return direct.concat(other);
}

function appendSnippet(button, text, pattern, label = '') {
  const first = text.search(pattern);
  if (label && first < 0) return false;
  const line = element('span', label, label ? 'search-detail' : 'search-stem');
  let cursor = Math.max(0, first - 24);
  const end = cursor + 96;
  if (cursor) line.append('…');
  for (const match of text.matchAll(pattern)) {
    if (match.index >= end) break;
    line.append(text.slice(cursor, match.index), element('mark', match[0]));
    cursor = match.index + match[0].length;
  }
  line.append(text.slice(cursor, end));
  if (text.length > Math.max(cursor, end)) line.append('…');
  button.append(line);
  return first >= 0;
}

function searchResult({ meta, q, options, answer }, pattern) {
  const button = element('button', undefined, 'search-result');
  const info = element('span', undefined, 'search-meta');
  info.append(element('span', types[q.type], 'search-type'), element('span', meta.name),
    element('span', '原卷第 ' + q.number + ' 题'));
  button.append(info);
  const inStem = appendSnippet(button, q.stem, pattern);
  const inOptions = appendSnippet(button, options, pattern, '选项：');
  const inSection = appendSnippet(button, q.section, pattern, '章节：');
  if (progress.mode === 'study') {
    appendSnippet(button, answer, pattern, '参考答案：');
  } else if (!inStem && !inOptions && !inSection) {
    button.append(element('span', '命中：参考答案', 'search-detail'));
  }
  button.onclick = () => {
    searchDialog.close();
    switchBank(meta.key, true, q.id);
  };
  return button;
}

function appendSearchResults(count) {
  const { matches, shown, pattern } = search;
  const batch = matches.slice(shown, shown + count);
  $('searchResults').append(...batch.map(row => searchResult(row, pattern)));
  search.shown += batch.length;
  $('searchCount').textContent = '共 ' + matches.length + ' 条 · 已显示 ' + search.shown + ' 条';
  $('searchMore').hidden = search.shown === matches.length;
}

function renderSearch(reset = false) {
  const groups = parseSearch(searchText);
  const terms = [...new Set(groups.flat())].sort((a, b) => b.length - a.length);
  const count = reset ? searchPageSize : Math.max(searchPageSize, search.shown);
  search.shown = 0;
  search.matches = terms.length ? findQuestions(groups, terms) : [];
  search.pattern = new RegExp(terms.map(word => word.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&')).join('|'), 'giu');
  $('searchResults').replaceChildren();
  $('searchCount').hidden = !terms.length;
  $('searchEmpty').hidden = search.matches.length > 0;
  $('searchEmpty').textContent = !terms.length ? '输入关键词开始搜索' :
    search.loaded < search.scope.length ? '已加载的试卷中暂无匹配题目' : '当前筛选条件下未找到相关题目';
  appendSearchResults(count);
  if (reset) searchDialog.scrollTop = $('searchBody').scrollTop = 0;
}

function renderSearchStatus() {
  const failures = [];
  search.loaded = 0;
  for (const bank of search.scope) {
    if (cache.has(bank.key)) {
      indexPaper(cache.get(bank.key));
      search.loaded++;
    } else if (search.failed.has(bank)) {
      const row = element('div', bank.name + ' 加载失败');
      const retry = element('button', '重试', 'text-button');
      retry.setAttribute('aria-label', '重试加载' + bank.name);
      retry.onclick = () => loadSearchPaper(bank, search);
      row.append(retry);
      failures.push(row);
    }
  }
  $('searchFailures').replaceChildren(...failures);
  $('searchProgress').textContent = '已加载 ' + search.loaded + ' / ' + search.scope.length + ' 卷';
}

async function loadSearchPaper(bank, session) {
  session.loading.add(bank);
  if (session.failed.delete(bank)) renderSearchStatus();
  try {
    await loadPaper(bank.key);
  } catch {
    session.failed.add(bank);
  }
  session.loading.delete(bank);
  if (session !== search || !searchDialog.open || !session.scope.includes(bank)) return;
  renderSearchStatus();
  if (!session.composing && !session.timer) renderSearch();
}

function resetSearch() {
  clearTimeout(search.timer);
  search.timer = null;
  renderSearch(true);
}

function updateSearchScope() {
  search.scope = banks.filter(bank => !searchBank || bank.key === searchBank);
  renderSearchStatus();
  resetSearch();
  // 切换范围时复用本次弹窗已在等待的请求，避免同一卷回包重复刷新结果。
  for (const bank of search.scope) {
    if (!cache.has(bank.key) && !search.loading.has(bank)) loadSearchPaper(bank, search);
  }
}

function openSearch() {
  if ($('searchToggle').disabled || $('workspace').hidden || $('workspace').inert ||
      document.querySelector('dialog[open]')) return;
  pauseReview();
  search = { failed: new Set(), loading: new Set(), composing: false, timer: null };
  searchInput.value = searchText;
  $('searchClear').hidden = !searchText;
  setChoices($('searchBank'), [['', '全部题库（' + banks.length + ' 卷）'],
    ...banks.map(b => [b.key, b.name + (b.key === paper.meta.key ? '（当前）' : '')])], searchBank);
  searchDialog.showModal();
  searchInput.focus();
  updateSearchScope();
}

function queueSearch(event) {
  if (!searchDialog.open) return;
  const session = search;
  clearTimeout(session.timer);
  $('searchClear').hidden = !searchInput.value;
  if (session.composing || event.isComposing) return;
  searchText = searchInput.value;
  session.timer = setTimeout(() => {
    if (session !== search || !searchDialog.open) return;
    session.timer = null;
    renderSearch(true);
  }, 150);
}

function onBackdrop(event) {
  if (event.target !== searchDialog) return false;
  const rect = searchDialog.getBoundingClientRect();
  return event.clientX < rect.left || event.clientX > rect.right ||
    event.clientY < rect.top || event.clientY > rect.bottom;
}

$('searchToggle').onclick = openSearch;
$('searchBank').onchange = () => {
  searchBank = $('searchBank').value;
  updateSearchScope();
};
$('searchTypes').onclick = event => {
  const button = event.target.closest('button');
  if (!button) return;
  searchType = button.value;
  for (const choice of $('searchTypes').children) choice.setAttribute('aria-pressed', choice === button);
  resetSearch();
};
searchInput.addEventListener('compositionstart', () => {
  search.composing = true;
  clearTimeout(search.timer);
});
searchInput.addEventListener('compositionend', event => {
  search.composing = false;
  queueSearch(event);
});
searchInput.oninput = queueSearch;
$('searchClear').onclick = () => {
  searchText = searchInput.value = '';
  $('searchClear').hidden = true;
  searchInput.focus();
  resetSearch();
};
$('searchMore').onclick = event => {
  const first = search.shown;
  appendSearchResults(searchPageSize);
  if (event.detail === 0) $('searchResults').children[first]?.focus();
};
searchDialog.onpointerdown = event => { search.backdrop = onBackdrop(event); };
searchDialog.onclick = event => {
  if (search.backdrop && onBackdrop(event)) searchDialog.close();
};
searchDialog.onclose = () => {
  if (searchDialog.open) return;
  clearTimeout(search.timer);
  $('searchResults').replaceChildren();
};

setChoices($('type'), [['', '全部题型'], ...Object.entries(types)], '');
$('bank').onchange = () => switchBank($('bank').value);
$('retry').onclick = () => banks ? switchBank($('bank').value) : start();
for (const key of ['type', 'module', 'section']) {
  $(key).onchange = () => {
    view[key] = $(key).value;
    if (key === 'module') view.section = '';
    if (key === 'section' && paper.modules.length && view.section) view.module = view.section.split(' / ')[0];
    goTo(null);
  };
}
for (const mode of ['practice', 'study']) {
  $(mode).onclick = () => {
    if (progress.mode === mode) return;
    progress.mode = mode;
    navigate();
  };
}
$('review').onclick = () => switchReview(!state.review);
$('shuffle').onclick = () => {
  if (state.order == null) return reshuffle();
  state.order = null;
  navigate(true);
};
$('reshuffle').onclick = reshuffle;
$('resetBank').onclick = () => {
  if (!window.confirm('重置「' + paper.meta.name + '」？\n本卷的答题记录、错题、筛选和草稿将被清除，并回到第 1 题。其他试卷不受影响。')) return;
  state = progress.banks[paper.meta.key] = newBank();
  navigate();
};
$('submitPaper').onclick = showSummary;
$('redo').onclick = () => {
  $('summary').close();
  progress.mode = 'practice';
  switchReview(true);
};
$('resetFilters').onclick = () => {
  if (!list.length) Object.assign(view, newView());
  goTo(null);
};
$('sheetToggle').onclick = () => {
  pauseReview();
  const toggle = $('sheetToggle');
  toggle.setAttribute('aria-expanded', toggle.getAttribute('aria-expanded') !== 'true');
};
$('sheetPage').onchange = () => {
  const page = Number($('sheetPage').value);
  pauseReview();
  renderSheet(Math.min(page, Math.max(0, Math.ceil(list.length / pageSize) - 1)));
};
$('numbers').onclick = event => {
  const button = event.target.closest('button');
  if (button) goTo(list[Number(button.dataset.index)].id);
};
$('card').onclick = event => {
  const image = event.target.closest('img');
  if (image) {
    event.stopPropagation();
    openImage(image);
    return;
  }
  const option = event.target.closest('.choice');
  if (option) choose(Number(option.dataset.index));
};
function toggleShortcuts() {
  const panel = $('shortcutPanel');
  panel.hidden = !panel.hidden;
  $('shortcutToggle').setAttribute('aria-expanded', !panel.hidden);
}

$('shortcutToggle').onclick = toggleShortcuts;
document.addEventListener('keydown', event => {
  const { key } = event;
  const focus = document.activeElement;
  if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
  if (key === 'Escape' && !$('shortcutPanel').hidden && !event.isComposing && !event.repeat) {
    toggleShortcuts();
    return;
  }
  if ($('workspace').hidden || $('workspace').inert ||
      focus.matches('select, input, textarea') || focus.isContentEditable) return;

  const blocked = event.repeat || event.isComposing || event.keyCode === 229 ||
    event.ctrlKey || event.metaKey || event.shiftKey;
  if (key === '/' && !blocked && !event.altKey && !$('searchToggle').disabled) {
    event.preventDefault();
    openSearch();
    return;
  }
  if (!question || $('question').hidden) return;
  if (blocked || event.altKey) {
    if (key === 'Enter' && focus.matches('button')) event.preventDefault();
    if (!blocked && key === 'Enter' && focus.matches('.choice')) {
      const image = focus.querySelector('img');
      if (image) openImage(image);
    }
    return;
  }
  if ((key === 'Enter' || key === ' ') && focus.matches('#card img')) {
    event.preventDefault();
    openImage(focus);
    return;
  }
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const button = $(key === 'ArrowLeft' ? 'prev' : 'next');
    if (button.disabled) return;
    event.preventDefault();
    $('card').focus({ preventScroll: true });
    button.click();
    return;
  }
  if (key === 'Enter') {
    if (focus.matches('button:not(.choice)')) return;
    const button = question.type === 'multi' ? $('confirm') : $('reveal');
    if (!button.hidden) {
      event.preventDefault();
      button.click();
    }
    return;
  }
  if (!question.choices) {
    if ((key === '1' || key === '2') && progress.mode === 'practice' && result === null &&
        !question.excluded && !$('remembered').hidden && !$('forgot').hidden) {
      event.preventDefault();
      $(key === '1' ? 'remembered' : 'forgot').click();
    }
    return;
  }
  if (!/^[a-f1-6]$/i.test(key)) return;
  const i = /^[1-6]$/.test(key) ? Number(key) - 1
    : question.choices.findIndex(option => option.label === key.toUpperCase());
  const button = $('options').children[i];
  if (!button || button.getAttribute('aria-disabled') === 'true') return;
  event.preventDefault();
  button.focus();
  button.click();
});
$('confirm').onclick = () => {
  if (selected.length) grade(matchesAnswer(question, selected));
};
$('reveal').onclick = () => {
  revealed = true;
  renderAttempt();
  if ($('solution').getBoundingClientRect().top > window.innerHeight - 120) {
    $('solution').scrollIntoView({ block: 'start' });
  }
};
$('remembered').onclick = () => grade(true);
$('forgot').onclick = () => grade(false);
$('prev').onclick = () => move(-1);
$('next').onclick = () => move(1);
$('largeImage').onclick = () => $('largeImage').classList.toggle('actual-size');
for (const dialog of [$('preview'), $('summary')]) {
  dialog.onclick = event => {
    if (event.target === dialog) dialog.close();
  };
}
$('export').onclick = exportProgress;
$('import').onclick = () => {
  pauseReview();
  $('progressFile').click();
};
$('progressFile').onchange = () => {
  const file = $('progressFile').files[0];
  if (file) importProgress(file);
};
start();
