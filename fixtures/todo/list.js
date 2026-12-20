globalThis.clearList = (items, list) => items.filter(item =>
  item.list !== list || !item.done || item.pinned
);
