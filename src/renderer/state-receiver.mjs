// 同一个窗口至多持有当前一张图片。后续快照仍携带完整的会话或翻译进度。
export function createStateReceiver({ apply, bootstrap }) {
  let latest = 0, image = null, waiting = null, request = null;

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
        else showWithoutImage();
      }
      return result;
    }, error => { request = null; throw error; });
    return request;
  }

  function receive(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    const field = snapshot.session?.imageVersion ? 'session' : snapshot.capture?.imageVersion ? 'capture' : 'translation';
    const item = snapshot[field];
    const matches = other => item?.imageVersion && item.imageVersion === other?.imageVersion && item.id === other.id;
    const stale = snapshot.snapshotId < latest;
    // 迟到的全量回执只能补图，不能撤销更新的回答或切换会话。
    if (stale && !(item?.imageData && matches(waiting?.snapshot[field]))) return;
    const { snapshotId, ...next } = stale ? waiting.snapshot : snapshot;
    if (snapshotId !== undefined) latest = snapshotId;
    if (!item?.imageVersion) image = null;
    else {
      if (item.imageData) image = { id: item.id, imageVersion: item.imageVersion, imageData: item.imageData };
      if (!matches(image)) {
        image = null;
        if (!matches(waiting?.snapshot[field])) {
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
