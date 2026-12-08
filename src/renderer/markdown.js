// 解析器只负责 Markdown 语法；显示层按允许的标签创建 DOM，不执行回答中的 HTML。
(function () {
  if (!window.markdownit) {
    // 解析器未加载时仍提供渲染入口，退回纯文本并留下诊断信息，避免静默降级。
    console.error('Markdown 解析器未加载，回答按纯文本显示。');
    window.pickglossMarkdown = Object.freeze({ render(container, source) { container.textContent = source; } });
    return;
  }
  const parser = new window.markdownit({ html: false, linkify: false, typographer: false });
  const rendered = new WeakMap();
  const tags = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'strong', 'em', 's', 'table', 'thead', 'tbody', 'tr', 'th', 'td']);
  const markdownInfo = new Set(['markdown', 'md', 'gfm', 'text']);
  // 模型有时把整篇回答包进围栏或整体缩进，解析后只剩一个代码块。内容明显是 Markdown 文档时
  // 剥离外层重新渲染；明确标注语言（如 js、json）的代码块保持原样。
  function markdownSignals(text) {
    return [/^ {0,3}#{1,6}\s+\S/m, /^ {0,3}[-*+]\s+\S/m, /^ {0,3}\d+[.)]\s+\S/m,
      /^ {0,3}>\s+\S/m, /\*\*[^*\n]+\*\*/, /^\|.+\|\s*$/m].filter(pattern => pattern.test(text)).length;
  }
  function unwrapWholeFence(tokens) {
    if (tokens.length !== 1) return null;
    const token = tokens[0];
    if (token.type !== 'fence' && token.type !== 'code_block') return null;
    const info = String(token.info || '').trim().toLowerCase().split(/\s+/)[0];
    if (info) return markdownInfo.has(info) ? token.content : null;
    return markdownSignals(token.content) >= 2 ? token.content : null;
  }
  function safeLink(value) {
    try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) ? url.href : ''; }
    catch { return ''; }
  }
  // CommonMark 要求强调结束符右侧是空白或标点。中文回答常用「**小标题：**正文」，
  // 结束符前是冒号、后面直接接汉字，整对星号会被当成普通文本。这里补回这种强调。
  const punctuation = /[\p{P}\p{S}]/u;
  const isPunct = ch => Boolean(ch) && punctuation.test(ch);
  const isBlank = ch => !ch || /\s/u.test(ch);
  function render(container, source, openLink) {
    if (rendered.get(container) === source) return;
    const doc = container.ownerDocument;
    function appendText(parent, text) {
      const pattern = /\*\*([^*\n]+?)\*\*|(?<!\*)\*(?!\*)([^*\n]+?)(?<!\*)\*(?!\*)/g;
      let last = 0, match;
      while ((match = pattern.exec(text))) {
        const content = match[1] ?? match[2];
        const before = text[match.index - 1], after = text[match.index + match[0].length];
        const first = content[0], final = content.at(-1);
        const opens = !isBlank(first) && (!isPunct(first) || isBlank(before) || isPunct(before));
        const closes = isPunct(final) && !isBlank(after) && !isPunct(after);
        if (!opens || !closes) continue;
        if (match.index > last) parent.append(doc.createTextNode(text.slice(last, match.index)));
        const node = doc.createElement(match[1] !== undefined ? 'strong' : 'em');
        node.textContent = content;
        parent.append(node);
        last = match.index + match[0].length;
      }
      if (last < text.length) parent.append(doc.createTextNode(text.slice(last)));
    }
    function tokensToDOM(tokens, parent) {
      const stack = [parent];
      for (const token of tokens) {
        const current = stack.at(-1);
        if (token.nesting === -1) { if (stack.length > 1) stack.pop(); continue; }
        if (token.type === 'inline') { tokensToDOM(token.children || [], current); continue; }
        if (token.type === 'text') { appendText(current, token.content); continue; }
        if (token.type === 'html_inline' || token.type === 'html_block') { current.append(doc.createTextNode(token.content)); continue; }
        if (token.type === 'softbreak' || token.type === 'hardbreak') { current.append(doc.createElement('br')); continue; }
        if (token.type === 'code_inline' || token.type === 'fence' || token.type === 'code_block') {
          const code = doc.createElement('code'); code.textContent = token.content;
          if (token.type === 'code_inline') current.append(code);
          else { const pre = doc.createElement('pre'); pre.append(code); current.append(pre); }
          continue;
        }
        if (token.type === 'hr') { current.append(doc.createElement('hr')); continue; }
        if (token.type === 'image' || token.type === 'link_open') {
          const href = safeLink(token.attrGet(token.type === 'image' ? 'src' : 'href'));
          const link = doc.createElement(href ? 'a' : 'span');
          if (href) {
            link.href = href;
            link.addEventListener('click', event => { event.preventDefault(); openLink?.(href); });
          }
          if (token.attrGet('title')) link.title = token.attrGet('title');
          // 远程图片不随回答自动加载；保留说明及用户主动打开的入口。
          if (token.type === 'image') link.textContent = `图片：${token.content || '查看图片'}`;
          current.append(link);
          if (token.nesting === 1) stack.push(link);
          continue;
        }
        if (token.nesting === 1) {
          const node = doc.createElement(tags.has(token.tag) ? token.tag : 'span');
          if (token.tag === 'ol' && /^\d+$/.test(token.attrGet('start') || '')) node.setAttribute('start', token.attrGet('start'));
          if (['td', 'th'].includes(token.tag)) {
            const alignment = /^text-align:(left|center|right)$/.exec(token.attrGet('style') || '');
            if (alignment) node.style.textAlign = alignment[1];
          }
          current.append(node); stack.push(node);
        } else if (token.content) current.append(doc.createTextNode(token.content));
      }
    }
    const fragment = doc.createDocumentFragment();
    let tokens = parser.parse(source, {});
    const unwrapped = unwrapWholeFence(tokens);
    if (unwrapped !== null) tokens = parser.parse(unwrapped, {});
    tokensToDOM(tokens, fragment);
    container.replaceChildren(fragment);
    rendered.set(container, source);
  }
  window.pickglossMarkdown = Object.freeze({ render });
})();
