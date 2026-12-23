/**
 * The chat of the Quant panel: the conversation, the box to type in and the welcome screen, built from
 * the AI components of Vela's own UI kit (@luxalgo/vela-ui). It only draws; quantPanel.js decides what to say.
 * An answer is shown once it is complete: streaming it would put prices on screen before they are checked.
 */
import { createAiActions } from '@luxalgo/vela-ui/ai-actions';
import { createAiConversation } from '@luxalgo/vela-ui/ai-conversation';
import { createAiMessage } from '@luxalgo/vela-ui/ai-message';
import { createAiPromptInput } from '@luxalgo/vela-ui/ai-prompt-input';
import { createAiResponse } from '@luxalgo/vela-ui/ai-response';
import { createAiShimmer } from '@luxalgo/vela-ui/ai-shimmer';
import { createAiSuggestions } from '@luxalgo/vela-ui/ai-suggestions';
import { createAiTool } from '@luxalgo/vela-ui/ai-tool';
import { createTheme, ensureUIHost } from '@luxalgo/vela-ui/theme';
import { createLogoMark } from './brand.js';

const THAI = {
  'ui.ai.actions.copied': 'คัดลอกแล้ว',
  'ui.ai.codeBlock.copied': 'คัดลอกแล้ว',
  'ui.ai.codeBlock.copy': 'คัดลอก',
  'ui.ai.conversation.scrollToEnd': 'ไปข้อความล่าสุด',
  'ui.ai.promptInput.send': 'ส่งข้อความ',
  'ui.ai.promptInput.stop': 'หยุด',
  'ui.ai.promptInput.working': 'กำลังทำงาน',
  'ui.ai.response.taskDone': 'เสร็จแล้ว',
  'ui.ai.response.taskTodo': 'ยังไม่เสร็จ',
  'ui.ai.tool.completed': 'เสร็จ',
  'ui.ai.tool.error': 'ไม่สำเร็จ',
  'ui.ai.tool.errorLabel': 'สาเหตุ',
  'ui.ai.tool.parameters': 'สิ่งที่ขอ',
  'ui.ai.tool.pending': 'รอ',
  'ui.ai.tool.result': 'ข้อมูลที่ได้',
  'ui.ai.tool.running': 'กำลังทำ',
};
const i18n = { locale: 'th', t: (message) => (typeof message === 'string' ? message : THAI[message.id] ?? message.defaultMessage) };

const CSS = `
.nbq-side [data-slot='ai-conversation']{--vela-ai-conversation-padding:12px;--vela-ai-conversation-gap:14px;background:#0d111a}
.nbq-side [data-slot='ai-response']{font-size:12.5px;line-height:1.6}
.nbq-side [data-slot='ai-message']{font-size:12.5px;overflow-wrap:anywhere}
.nbq-side [data-slot='ai-prompt-input-textarea']{font-size:13px;padding:10px 12px 2px;max-height:110px}
.nbq-side [data-slot='ai-tool']{font-size:11.5px}
.nbq-meta{margin-bottom:4px;font-size:10px;color:#64748b}
.nbq-error{padding:8px 10px;border:1px solid #7f1d1d;border-radius:8px;background:#2d1518;color:#fca5a5}
.nbq-steps{display:flex;flex-direction:column;gap:5px;margin-bottom:8px}
.nbq-steps:empty{display:none}
.nbq-side [data-slot='ai-conversation-content']:has(> .nbq-welcome){min-height:100%}
`;

const el = (tag, className, ...children) => {
  const node = Object.assign(document.createElement(tag), { className });
  node.append(...children);
  return node;
};
/** Our texts break lines with one newline, which markdown would join. */
const markdown = (text) => String(text ?? '').replace(/([^\n])\n(?!\n)/g, '$1  \n');

/**
 * @param {object} opts
 * @param {HTMLElement} opts.host the panel; the kit is themed inside it
 * @param {Node[]} opts.tools controls in the footer of the text box
 * @param {HTMLElement} opts.watching what the welcome screen says about the chart
 * @param {HTMLElement} opts.shortcut the button under the text box
 * @param {string} opts.placeholder
 * @param {(text:string)=>void|Promise<unknown>} opts.onSend a rejected promise puts the text back
 * @param {()=>void} opts.onStop
 */
export function createQuantChat({ host, tools, watching, shortcut, placeholder, onSend, onStop }) {
  document.head.append(Object.assign(document.createElement('style'), { id: 'nbq-chat-css', textContent: CSS }));
  ensureUIHost(host, createTheme({ base: 'dark', accent: '#2563eb' }));

  const conversation = createAiConversation({ label: 'บทสนทนากับ Quant', i18n });
  const prompt = createAiPromptInput({
    placeholder, files: false, tools, onStop, i18n,
    onSubmit: ({ text }) => onSend(text),
  });
  const composer = el('div', 'nbq-composer-wrap', prompt.el, shortcut);
  const dock = el('div', 'nbq-composer-dock');
  let empty = true;

  function welcome() {
    conversation.clear();
    conversation.append(el('div', 'nbq-welcome',
      el('div', 'nbq-welcome-logo', createLogoMark(38)),
      Object.assign(el('h2', 'nbq-welcome-title'), { textContent: 'วันนี้จะให้ช่วยดูกราฟอะไรดี?' }),
      el('div', 'nbq-watch-pill', el('span', 'nbq-watch-dot'), 'กำลังดู: ', watching),
      composer));
    empty = true;
  }

  function add(node) {
    if (empty) {
      dock.append(composer); // first, so clearing the welcome screen does not take the text box along
      conversation.clear();
      empty = false;
    }
    conversation.append(node);
    return node;
  }

  const metaLine = (text) => (text ? [Object.assign(el('div', 'nbq-meta'), { textContent: text })] : []);
  const answer = (text) => createAiResponse({ text: markdown(text), i18n }).el;
  const failure = (text) => Object.assign(el('div', 'nbq-error'), { role: 'alert', textContent: text });

  /** kind: 'user' | 'assistant' | 'error' */
  function say(kind, text, meta = '') {
    const body = kind === 'assistant' ? answer(text) : kind === 'error' ? failure(text) : String(text);
    const message = createAiMessage({ from: kind === 'user' ? 'user' : 'assistant' });
    message.append(...metaLine(meta), body);
    add(message.el);
  }

  /** A line that says what is going on, until `remove()`. */
  function working(label) {
    const shimmer = createAiShimmer({ text: label });
    const message = createAiMessage({ from: 'assistant', content: shimmer.el });
    add(message.el);
    return { update: (next) => shimmer.setText(next), remove: () => message.destroy() };
  }

  /** One answer of the assistant, with the steps it took above it. */
  function turn(label) {
    const steps = el('div', 'nbq-steps');
    const shimmer = createAiShimmer({ text: label });
    const message = createAiMessage({ from: 'assistant' });
    message.append(steps, shimmer.el);
    add(message.el);
    const running = new Map();
    const end = (...nodes) => {
      shimmer.destroy();
      shimmer.el.remove();
      for (const tool of running.values()) tool.setError('หยุดก่อนทำเสร็จ');
      running.clear();
      message.append(...nodes);
    };
    return {
      phase: (next) => shimmer.setText(next),
      /** See `onTool` in quantTools.js. */
      tool({ id, title, input, output, error }) {
        let tool = running.get(id);
        if (!tool) {
          tool = createAiTool({ name: title, state: 'running', input, i18n });
          running.set(id, tool);
          steps.append(tool.el);
          return;
        }
        tool.setName(title);
        if (error) tool.setError(error);
        else tool.setOutput(output);
        running.delete(id);
      },
      done(text, { warning = '', suggestions = [], onSuggestion, onAgain, againLabel = 'ถามใหม่อีกครั้ง' } = {}) {
        end(...(steps.childElementCount ? [] : metaLine('ตอบโดยไม่ได้อ่านกราฟเพิ่ม')), answer(text), ...(warning ? [failure(warning)] : []));
        message.setActions(createAiActions({
          label: 'ปุ่มของคำตอบนี้', i18n,
          items: [
            { id: 'copy', icon: 'clone', label: 'คัดลอกคำตอบ', copy: () => text },
            { id: 'again', icon: 'reset', label: againLabel, onClick: onAgain },
          ],
        }).el);
        if (suggestions.length) add(createAiSuggestions({ items: suggestions, layout: 'wrap', label: 'คำถามต่อยอด', onSelect: onSuggestion, i18n }).el);
      },
      fail: (text) => end(failure(text)),
      stopped: () => end(...metaLine('หยุดแล้ว')),
    };
  }

  welcome();
  return {
    el: conversation.el,
    dock,
    say,
    working,
    turn,
    clear: welcome,
    /** 'ready' | 'working' | 'stoppable' */
    setState: (state) => prompt.setStatus({ ready: 'ready', working: 'submitted', stoppable: 'streaming' }[state]),
    destroy() {
      conversation.destroy();
      prompt.destroy();
    },
  };
}
