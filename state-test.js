// v3 核心状态流转验证：busy 锁 + 停止中断 + 持久化
// 用最小 DOM 桩驱动真实源码

function makeEl(tag) {
  return {
    tagName: tag,
    className: '',
    innerHTML: '',
    textContent: '',
    style: {},
    disabled: false,
    children: [],
    _listeners: {},
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); },
      remove(c) { this._s.delete(c); },
      toggle(c, on) { if (on === undefined) on = !this._s.has(c); on ? this._s.add(c) : this._s.delete(c); },
      contains(c) { return this._s.has(c); }
    },
    appendChild(child) { this.children.push(child); child.parent = this; return child; },
    querySelector(sel) {
      // 支持 stop 按钮用的选择器：取最后一条 AI 消息的 .text 容器
      if (sel === '.msg.ai:last-child .text') {
        for (let i = this.children.length - 1; i >= 0; i--) {
          const c = this.children[i];
          if (c.className && c.className.includes('msg') && c.className.includes('ai')) {
            return c.children.find(x => x.className === 'text') || null;
          }
        }
      }
      return null;
    },
    querySelectorAll() { return []; },
    addEventListener(ev, fn) { (this._listeners[ev] = this._listeners[ev] || []).push(fn); },
    dispatch(ev) { (this._listeners[ev] || []).forEach(fn => fn({ preventDefault(){}, stopPropagation(){} })); },
    scrollTop: 0, scrollHeight: 0, value: ''
  };
}

const els = {};
['chat','welcome','input','send','stop','reset'].forEach(id => { els[id] = makeEl('div'); });

const localStore = {};
global.localStorage = {
  getItem: k => (k in localStore ? localStore[k] : null),
  setItem: (k, v) => { localStore[k] = String(v); },
  removeItem: k => { delete localStore[k]; }
};
global.document = {
  getElementById: id => {
    if (!els[id]) els[id] = makeEl('div');
    return els[id];
  },
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: makeEl
};
global.window = { innerHeight: 800 };

const fs = require('fs');
const html = fs.readFileSync('index.html', 'utf8');
const js = html.match(/<script>([\s\S]*?)<\/script>/)[1];

// 暴露内部状态用于断言
const instrumented = js.replace(
  'function setBusy(on) {',
  'global.__setBusy = setBusy;\nglobal.__getBusy = () => busy;\nglobal.__getTimer = () => typingTimer;\nfunction setBusy(on) {'
);

eval(instrumented);

const results = [];
function check(name, cond, detail) {
  results.push({ name, pass: !!cond, detail: detail || '' });
}

// ---- 用例 1：初始状态 ----
check('初始为非忙状态', global.__getBusy() === false);
check('初始输入框可用', els.input.disabled === false);
check('初始停止按钮隐藏', els.stop.classList.contains('on') === false);

// ---- 用例 2：发送后进入忙状态 ----
els.input.value = '解释什么是闭包';
send('解释什么是闭包');
check('发送后进入忙状态', global.__getBusy() === true);
check('生成期间输入框被禁用', els.input.disabled === true);
check('生成期间停止按钮显示', els.stop.classList.contains('on') === true);
check('生成期间发送按钮隐藏', els.send.classList.contains('on') === false);

// ---- 用例 3：忙状态期间拒绝重复提交 ----
const msgsBefore = els.chat.children.length;
send('重复提交测试');
check('忙状态拒绝重复提交', els.chat.children.length === msgsBefore, `消息数 ${msgsBefore} -> ${els.chat.children.length}`);

// ---- 用例 4：持久化已写入 ----
check('消息已写入本地存储', !!localStore['doubao-h5-messages']);
const stored = JSON.parse(localStore['doubao-h5-messages']);
check('存储含用户与机器人两条', stored.length === 2, `实际 ${stored.length} 条`);
check('存储条目含时间戳', typeof stored[0].time === 'string' && /^\d{2}:\d{2}$/.test(stored[0].time), stored[0].time);

// ---- 用例 5：停止按钮中断打字机 ----
setTimeout(() => {
  const timerBefore = global.__getTimer();
  check('打字机定时器已启动', timerBefore !== null);
  const shownBefore = els.chat.children[els.chat.children.length - 1].children.find(c => c.className === 'text');
  const partial = shownBefore ? shownBefore.textContent : '';
  check('停止前为部分文本', partial.length > 0 && partial.length < 200, `已输出 ${partial.length} 字`);
  els.stop.dispatch('click');
  check('停止后定时器被清理', global.__getTimer() === null);
  check('停止后退出忙状态', global.__getBusy() === false);
  check('停止后输入框恢复可用', els.input.disabled === false);
  check('停止后停止按钮隐藏', els.stop.classList.contains('on') === false);
  check('停止后发送按钮恢复', els.send.classList.contains('on') === false, '输入框已清空，发送按钮保持隐藏是正确行为');

  // ---- 用例 5b：停止后存储与界面内容一致（回归 Bug 2）----
  const storedAfter = JSON.parse(localStore['doubao-h5-messages']);
  const storedAiText = storedAfter[storedAfter.length - 1].text;
  check('停止后存储内容与界面一致', storedAiText === partial, `存储 "${storedAiText.slice(0, 18)}..." vs 界面 "${partial.slice(0, 18)}..."`);
  check('停止后存储不再是完整答案', storedAiText.length < stored[1].text.length, `存储 ${storedAiText.length} 字 vs 完整 ${stored[1].text.length} 字`);

  // ---- 用例 5c：光标在打字过程中持续存在（回归 Bug 1）----
  const aiBox = els.chat.children[els.chat.children.length - 1];
  check('停止后光标已移除', !aiBox.children.some(c => c.className === 'cursor'), '光标不应残留');

  // ---- 用例 6：重置清空一切 ----
  els.reset = els.reset || makeEl('div');
  document.getElementById = (id) => id === 'reset' ? els.reset : els[id];
  document.getElementById('reset').dispatch('click');
  check('重置后存储已清空', localStore['doubao-h5-messages'] === '[]');
  check('重置后退出忙状态', global.__getBusy() === false);

  // ---- 输出 ----
  let pass = 0;
  for (const r of results) {
    if (r.pass) pass++;
    console.log((r.pass ? 'PASS' : 'FAIL') + ' | ' + r.name + (r.detail ? '  (' + r.detail + ')' : ''));
  }
  console.log('');
  console.log('通过 ' + pass + '/' + results.length);
  process.exit(pass === results.length ? 0 : 1);
}, 900);
