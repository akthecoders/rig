import {randomUUID} from 'node:crypto';
import {digest, id, stale} from '../contracts.ts';
import {createFolderGrants, type FolderScope} from '../folder-grant.ts';
import {checkCheckoutPin, checkoutBasis} from './basis.ts';
import type {CheckoutObserver} from './checkout-preview.ts';
import {checkoutPaths} from './patch.ts';

type Required = {fileId: string; name: string};
type Selection = Parameters<CheckoutObserver>[0];

// Called synchronously after the daemon consumes a one-use consent for the
// current reviewed patch. Only the daemon's selection ID survives a preview.
// It grants no access by itself. An explicit recheck starts from fresh FDs.
export function withCheckoutSelection<T>(
  scope: FolderScope,
  git: {fd: number; identity: string},
  required: readonly Required[],
  selectionId: string,
  run: (selection: Selection, observe: CheckoutObserver) => T,
): T {
  const grantId = id(selectionId);
  if (!required.length || required.length > 10) stale();
  const paths = required.map(({fileId, name}) => ({fileId: id(fileId), name}));
  if (new Set(paths.map(row => row.fileId)).size !== paths.length) stale();
  checkoutPaths(paths);
  const deadline = performance.now() + 5000;
  const folders = createFolderGrants();
  let open = true, used = false;
  function current() {
    if (!open || performance.now() >= deadline) stale();
  }
  try {
    checkCheckoutPin(scope, git);
    const live = folders.grant(scope);
    const entries = folders.exactPaths(scope, live.grantId, paths.map(row => row.name));
    const binding = digest(['delivery.checkout-selection.v1', scope, git.identity, grantId, paths]);
    function read(index: number) {
      current();
      const {entryId, ancestry} = entries[index];
      const {name, text, observation} = folders.selected(scope, {grantId: live.grantId, entryId});
      if (name !== paths[index].name) stale();
      // Bind the inode, ancestor identities, change stamp and exact text.
      // Internal preview and grant handles rotate on every invocation.
      const version = digest([binding, index, ancestry, observation]);
      return {name, text, version};
    }
    const files = paths.map(({fileId}, index) => ({fileId, previewId: randomUUID(), version: read(index).version}));
    const selection = {grantId, files};
    const expected = digest([selection, paths]);
    const basis = checkoutBasis(scope, git, {
      prepareImport(active, args) {
        current();
        if (active !== scope || args.grantId !== grantId) stale();
        const index = files.findIndex(file => file.previewId === args.previewId);
        if (index < 0 || files[index].version !== args.version) stale();
        const {name, text, version} = read(index);
        if (version !== args.version) stale();
        return {name, text};
      },
    });
    const result = run(selection, (request, requestedPaths) => {
      current();
      if (used || digest([request, requestedPaths]) !== expected) stale();
      used = true;
      const observed = basis(request, requestedPaths);
      current();
      return observed;
    });
    if (!used) stale();
    return result;
  } finally {
    open = false;
    folders.close();
  }
}
