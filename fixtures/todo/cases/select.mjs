// These are fixed project fixtures. Never load source returned by a model,
// a draft from Rig, or a caller-provided path in the test process.
switch (process.env.TODO_CASE) {
  case 'baseline':
    await import('./baseline-list.js');
    await import('./baseline-summary.js');
    break;
  case 'candidate':
    await import('./candidate-list.js');
    await import('../summary.js');
    break;
  case 'repair':
    await import('../list.js');
    await import('../summary.js');
    break;
  default: throw Error('Choose a known Todo revision.');
}
