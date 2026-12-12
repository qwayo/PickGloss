// 只保留当前图与最近的交付序号，面板内容始终以界面持有的状态为准。
export function createStateReceiver({ apply, bootstrap, current, unavailable }) {
  let latest = 0, base = 0, image = null, waiting = null, request = null;

  function showWithoutImage() {
    const { field, snapshot } = waiting;
    const { snapshotId, ...partial } = snapshot;
    if (field !== 'session') partial[field] = null;
    apply(partial);
  }

  function refresh(payload = {}) {
    if (request) return request;
    const target = waiting;
    request = bootstrap(payload).then(result => {
      if (result.ok && result.value) receive(result.value);
      return result;
    }).then(result => {
      request = null;
      if (waiting) {
        // 启动回执或上一张图无法补齐新图。失败本身不触发循环重试。
        if (waiting !== target) void refresh();
        else if (waiting.snapshot) showWithoutImage();
        else unavailable?.(result.error);
      }
      return result;
    }, error => { request = null; throw error; });
    return request;
  }

  function receiveAnswer({ snapshotId, answer }) {
    if (snapshotId <= latest) return;
    const { id, mode, messageId, content, updatedAt, lastActivityAt } = answer;
    const state = waiting?.snapshot || current();
    const session = state?.session;
    const thread = session?.threads?.[mode];
    const reply = thread?.messages?.at(-1);
    latest = snapshotId;
    if (waiting && !waiting.snapshot && waiting.base === answer.base) return;
    if (base !== answer.base || state?.view !== 'explain' || !session || session.id !== id || session.activeMode !== mode ||
        thread?.status !== 'streaming' || !reply || reply.id !== messageId || reply.role !== 'assistant' || reply.status !== 'streaming') {
      waiting = { base: answer.base };
      void refresh();
      return;
    }
    // 每次都是截至此刻的全文，跳过中间片段也不缺字，不改写原状态和本地草稿。
    const messages = thread.messages.slice();
    messages[messages.length - 1] = { ...reply, content };
    const next = { ...state, session: { ...session, updatedAt, lastActivityAt,
      threads: { ...session.threads, [mode]: { ...thread, messages } } } };
    if (waiting) {
      // 缺图时仍推进同一会话的正文，保留正在补取的目标。
      waiting.snapshot = { ...next, snapshotId };
      if (!request) showWithoutImage();
    } else apply(next);
  }

  function receive(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    if (snapshot.answer) return receiveAnswer(snapshot);
    const field = snapshot.session?.imageVersion ? 'session' : snapshot.capture?.imageVersion ? 'capture' : 'translation';
    const item = snapshot[field];
    const matches = other => item?.imageVersion && item.imageVersion === other?.imageVersion && item.id === other.id;
    const stale = snapshot.snapshotId < latest;
    // 迟到的全量回执只能补图，不能撤销更新的回答或切换会话。
    if (stale && !(item?.imageData && matches(waiting?.snapshot?.[field]))) return;
    const { snapshotId, ...next } = stale ? waiting.snapshot : snapshot;
    if (!stale) base = snapshotId;
    if (snapshotId !== undefined) latest = snapshotId;
    if (!item?.imageVersion) image = null;
    else {
      if (item.imageData) image = { id: item.id, imageVersion: item.imageVersion, imageData: item.imageData };
      if (!matches(image)) {
        image = null;
        if (!matches(waiting?.snapshot?.[field])) {
          waiting = { snapshot, field };
          void refresh();
        } else {
          waiting.snapshot = snapshot;
          if (!request) {
            // 主面板提供重试按钮。无按钮的辅助窗仅在下一次实际内容变化时重试。
            if (field === 'session') showWithoutImage();
            else void refresh();
          }
        }
        return;
      }
      next[field] = { ...next[field], imageData: image.imageData };
    }
    waiting = null;
    apply(next);
  }

  return { receive, refresh };
}

// IPC 传入的是普通记录和数组。相同的图片字符串可以直接复用，无需反复序列化。
export function sameContent(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left)) {
    return Array.isArray(right) && left.length === right.length && left.every((value, index) => sameContent(value, right[index]));
  }
  const keys = Object.keys(left);
  return !Array.isArray(right) && keys.length === Object.keys(right).length &&
    keys.every(key => Object.hasOwn(right, key) && sameContent(left[key], right[key]));
}
