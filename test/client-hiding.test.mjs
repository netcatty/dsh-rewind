import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');

function loadPlugin() {
  let definition;
  const document = { querySelectorAll: () => [] };
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load(value) { definition = value; } } },
    document,
    console,
  }, { filename: 'dsh-rewind-client.js' });
  assert.equal(definition?.id, '@netcatty/dsh-rewind');
  const react = new Proxy({ Fragment: Symbol('Fragment') }, {
    get(target, key) {
      if (key in target) return target[key];
      return key === 'createElement' ? () => null : () => {};
    },
  });
  const require = (name) => {
    if (name === 'react') return react;
    throw new Error(`unexpected client dependency: ${name}`);
  };
  const plugin = definition.factory(require);
  assert.deepEqual([...plugin.inject], ['slots']);
  return { plugin, document };
}

function row({ turn, flowKey, text, markerLeaf = false }) {
  const attributes = new Map();
  if (turn !== undefined) attributes.set('data-chat-turn', String(turn));
  if (flowKey !== undefined) attributes.set('data-chat-flow-key', String(flowKey));
  return {
    textContent: text,
    getAttribute: (name) => attributes.get(name) ?? null,
    hasAttribute: (name) => attributes.has(name),
    setAttribute: (name, value) => { attributes.set(name, String(value)); },
    removeAttribute: (name) => { attributes.delete(name); },
    // 模拟正常消息里的行内代码节点；旧实现会扫描它并把整行误藏。
    querySelectorAll: () => markerLeaf ? [{ children: [], textContent: '(dsh-rewind)' }] : [],
    hidden: () => attributes.get('data-dsh-rewind-hidden') === 'true',
  };
}

test('rowHideState hides only the whole marker row or rows of withdrawn turns', () => {
  const { plugin } = loadPlugin();
  const { rowHideState } = plugin.__test;
  const withdrawn = new Set([2, 5]);

  assert.equal(rowHideState('(dsh-rewind)', '1', withdrawn).hide, true);
  assert.equal(rowHideState('  (dsh-rewind)  ', null, withdrawn).hide, true, '无 turn 的整行标记也要识别');
  assert.equal(rowHideState('请解释 (dsh-rewind) 怎么用', '1', withdrawn).hide, false, '含标记字面量的正常消息必须保留');
  assert.equal(rowHideState('说明：(dsh-rewind) 是插件写入的标记', '1', withdrawn).hide, false);
  assert.equal(rowHideState('已撤回的回复', '2', withdrawn).hide, true);
  assert.equal(rowHideState('另一条已撤回的回复', '5', withdrawn).hide, true);
  assert.equal(rowHideState('当前回复', '3', withdrawn).hide, false);
  assert.equal(rowHideState('无回合编号的普通行', null, withdrawn).hide, false);
});

test('applyHiding keeps normal messages that mention the marker in inline code', () => {
  const { plugin, document } = loadPlugin();
  const rows = [
    row({ turn: 1, flowKey: 'user:1', text: '(dsh-rewind)' }),
    row({ turn: 1, flowKey: 'assistant:1', text: '请解释 (dsh-rewind) 怎么用', markerLeaf: true }),
    row({ turn: 2, flowKey: 'user:2', text: '被撤回的提问' }),
    row({ turn: 3, flowKey: 'assistant:3', text: '当前可见回复' }),
    row({ flowKey: 'notice:1', text: '系统提示' }),
  ];
  document.querySelectorAll = (selector) => {
    assert.equal(selector, '[data-chat-turn], [data-chat-flow-key]');
    return rows;
  };
  const { hiding, applyHiding } = plugin.__test;
  hiding.turns = new Set([2]);
  applyHiding();

  assert.deepEqual(rows.map((item) => item.hidden()), [true, false, true, false, false]);
  // 重复执行应幂等，并对后来已不需隐藏的行移除标记。
  applyHiding();
  assert.deepEqual(rows.map((item) => item.hidden()), [true, false, true, false, false]);
  hiding.turns = new Set();
  applyHiding();
  assert.deepEqual(rows.map((item) => item.hidden()), [true, false, false, false, false], '整行标记仍隐藏，已撤回回合恢复正常状态');
});
