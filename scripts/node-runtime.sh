# Shared Node selection for Rig's POSIX launchers. Sourcing this file does not install anything.
rig_node_version=24.24.0

rig_node_target(){
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) rig_node_platform=darwin-arm64; rig_node_sha=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
    Darwin-x86_64) rig_node_platform=darwin-x64; rig_node_sha=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272 ;;
    Linux-aarch64|Linux-arm64) rig_node_platform=linux-arm64; rig_node_sha=b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8 ;;
    Linux-x86_64) rig_node_platform=linux-x64; rig_node_sha=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937 ;;
    *) return 1 ;;
  esac
  rig_node_name="node-v$rig_node_version-$rig_node_platform"
  rig_node_cache="$HOME/.cache/rig"
}

rig_node_usable(){
  command -v node >/dev/null 2>&1 &&
    { [ "${1:-}" != --with-npm ] || command -v npm >/dev/null 2>&1; } &&
    node -e 'const [major,minor]=process.versions.node.split(".").map(Number);process.exit(major>=25||(major===24&&minor>=12)?0:1)' >/dev/null 2>&1
}

rig_use_node(){
  if rig_node_usable "$@"; then return 0; fi
  rig_node_target || return 1
  [ -x "$rig_node_cache/$rig_node_name/bin/node" ] || return 1
  rig_old_path=$PATH
  export PATH="$rig_node_cache/$rig_node_name/bin:$PATH"
  if rig_node_usable "$@"; then return 0; fi
  export PATH="$rig_old_path"
  return 1
}

rig_download_node(){
  (
    rig_node_tmp="$(mktemp -d "$rig_node_cache/.bootstrap-XXXXXXXX")" || exit 1
    trap 'rm -rf "$rig_node_tmp"' EXIT
    trap 'exit 1' HUP INT TERM
    curl -q -fsSL --proto '=https' --max-time 300 -o "$rig_node_tmp/node.tar.gz" \
      "https://nodejs.org/dist/v$rig_node_version/$rig_node_name.tar.gz" || exit 1
    if command -v sha256sum >/dev/null 2>&1; then
      (cd "$rig_node_tmp" && echo "$rig_node_sha  node.tar.gz" | sha256sum -c -) || exit 1
    else
      (cd "$rig_node_tmp" && echo "$rig_node_sha  node.tar.gz" | shasum -a 256 -c -) || exit 1
    fi
    tar -xzf "$rig_node_tmp/node.tar.gz" -C "$rig_node_tmp" || exit 1
    # Rename the whole extracted tree. Unlike mv, rename cannot nest one
    # bootstrap's tree inside the cache another bootstrap just published.
    "$rig_node_tmp/$rig_node_name/bin/node" -e '
      try { require("node:fs").renameSync(process.argv[1], process.argv[2]); }
      catch (error) {
        if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error;
      }
    ' "$rig_node_tmp/$rig_node_name" "$rig_node_cache/$rig_node_name"
  )
}

rig_setup_node(){
  if rig_use_node --with-npm; then return 0; fi
  if ! rig_node_target; then
    echo 'Install Node.js 24.12 or newer and npm, then retry.' >&2
    return 1
  fi
  if [ -e "$rig_node_cache/$rig_node_name" ] || [ -L "$rig_node_cache/$rig_node_name" ]; then
    if rig_use_node --with-npm; then return 0; fi
    echo "The Node.js cache is unusable. Move ~/.cache/rig/$rig_node_name aside to try the download again." >&2
    return 1
  fi
  if ! command -v curl >/dev/null 2>&1 || ! command -v tar >/dev/null 2>&1 ||
     { ! command -v sha256sum >/dev/null 2>&1 && ! command -v shasum >/dev/null 2>&1; }; then
    echo 'Node.js setup needs curl, tar and either sha256sum or shasum. Install them or put Node.js 24.12 or newer and npm on PATH.' >&2
    return 1
  fi
  echo "Installing verified Node.js $rig_node_version locally for $rig_node_platform."
  if ! mkdir -p "$rig_node_cache" || ! rig_download_node || ! rig_use_node --with-npm; then
    echo 'Node.js setup failed. Check network access and whether ~/.cache/rig is writable, or install Node.js 24.12 or newer and npm.' >&2
    return 1
  fi
}
