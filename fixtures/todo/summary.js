globalThis.clearCount = (items, list) => items.filter(item =>
  item.list === list && item.done && !item.pinned
).length;
