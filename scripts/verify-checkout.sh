#!/usr/bin/env bash
# Trusted, fixed qualification only. Builds no agent code and copies only
# the named Rig sources and local lockfile dependency into the guest.
set -euo pipefail
cd "$(dirname "$0")/.."
test -f node_modules/zod/package.json
fixture="rig-qualification-$(node -p 'require("node:crypto").randomBytes(12).toString("hex")')"
cleanup_fixture(){
  docker image rm "$fixture" >/dev/null
}
docker build --pull=false --tag "$fixture" - <<'DOCKER_REVIEW'
FROM node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
RUN apt-get -qq -o Acquire::Retries=1 update && apt-get install --no-install-recommends -y -qq gcc libc6-dev git && rm -rf /var/lib/apt/lists/*
RUN install -d -m 0700 -o node -g node /rig-qualification /rig-qualification/test /rig-operator /rig-operator/package
USER node
WORKDIR /rig-qualification/test
DOCKER_REVIEW
trap cleanup_fixture EXIT
# A separate, disconnected guest stages the operator pair and verifies
# its identity only. No checkout, application, host mounts or grants.
COPYFILE_DISABLE=1 tar --format=ustar -cf - scripts/build-checkout-operator.ts src/folder-helper.c native/checkout-broker.c | \
  docker run --pull=never --rm -i --network none --ipc none --cap-drop ALL --security-opt no-new-privileges --log-driver none \
    --pids-limit 64 --memory 768m --cpus 1 --user 1000:1000 --workdir /rig-operator/package "$fixture" /bin/sh -eu -c '
  umask 077
  tar xf -
  node scripts/build-checkout-operator.ts > /rig-operator/receipt.json
  node -e "
    const fs=require(\"node:fs\"),receipt=require(\"../receipt.json\");
    const sum=name=>require(\"node:crypto\").createHash(\"sha256\").update(fs.readFileSync(\"../output/build/\"+name+\".node\")).digest(\"hex\");
    if(receipt.installed||receipt.executionAllowed||receipt.boundary!==1||
      sum(\"folder-helper\")!==receipt.native.folderHelperSha256||sum(\"checkout-broker\")!==receipt.native.checkoutBrokerSha256||
      require(\"../output/build/checkout-broker.node\").boundary()!==1||typeof require(\"../output/build/folder-helper.node\").ready!==\"function\")process.exit(1)"
  if node scripts/build-checkout-operator.ts >/dev/null 2>&1; then exit 1; fi
  echo "Staged both isolated operator libraries. Hashes and ABI checked. Existing output refused."
'
COPYFILE_DISABLE=1 tar --format=ustar -cf - package.json package-lock.json scripts/build-folder.mjs native/checkout-broker.c \
  src/folder-helper.c scripts/qualification/checkout.ts scripts/qualification/interrupt.ts \
  src/checkout.ts \
  src/contracts.ts \
  src/delivery/basis.ts \
  src/delivery/broker/history.ts \
  src/delivery/broker/journal.ts \
  src/delivery/broker/journal-recovery.ts \
  src/delivery/broker/receipt-witness.ts \
  src/delivery/broker/observation.ts \
  src/delivery/broker/plan.ts \
  src/delivery/broker/qualification.ts \
  src/delivery/broker/recovery.ts \
  src/delivery/checkout-broker.ts \
  src/delivery/checkout-operator.ts \
  src/delivery/git-index.ts \
  src/delivery/git-read.ts \
  src/delivery/git-selection.ts \
  src/delivery/git-tree.ts \
  src/delivery/manifest.ts \
  src/delivery/node-verification.ts \
  src/delivery/verification-profile.ts \
  src/delivery/operator-reference.ts \
  src/delivery/patch-rehearsal.ts \
  src/delivery/patch.ts \
  src/delivery/portable.ts \
  src/isolation-trial.ts \
  src/isolation.ts \
  src/isolation/approvals.ts \
  src/isolation/installation.ts \
  src/isolation/review-build.ts \
  src/isolation/supervisor-archive.ts \
  src/isolation/supervisor-control.ts \
  src/isolation/supervisor-journal.ts \
  src/isolation/supervisor-policy.ts \
  src/isolation/supervisor.ts \
  src/registry.ts \
  src/review-diff.ts \
  src/snapshot-evidence.ts \
  src/source-checks.ts \
  src/source-files.ts \
  src/source-merge.ts node_modules/zod | \
  docker run --pull=never --rm -i --network none --ipc none --cap-drop ALL --security-opt no-new-privileges --log-driver none \
    --pids-limit 64 --memory 768m --cpus 1 --user 1000:1000 "$fixture" /bin/sh -eu -c '
  umask 077
  mkdir /rig-qualification/private /rig-qualification/checkout /rig-qualification/witness
  tar xf -
  node scripts/build-folder.mjs --required
  cc -std=c11 -O2 -Wall -Wextra -Werror -fPIC -shared -I/usr/local/include/node -DRIG_DISPOSABLE_BROKER=2 native/checkout-broker.c -o build/checkout-qualification.node
  node scripts/qualification/checkout.ts
'
