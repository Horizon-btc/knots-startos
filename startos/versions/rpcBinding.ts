/**
 * Before REST moved to the bridge-only binding, bitcoind served RPC on 8332
 * itself when unpruned and hid behind the proxy on 127.0.0.1:58332 only when
 * pruned, with REST off. Going up needs no migration: every init rewrites the
 * enforced keys. Going down, the older package's shape would keep `rest=1`
 * (its file model passes unknown keys through) and coerce `0.0.0.0:58332` to
 * `0.0.0.0:8332` even on a pruned node, where its proxy also wants 8332, so
 * this puts back what that release wrote.
 */
export function rpcBindingBeforeRest(text: string, pruned: boolean): string {
  const lines = text
    .split('\n')
    .filter((l) => !/^[ \t]*(rpcbind|rpcallowip|rest)[ \t]*=/.test(l))
  const at = lines.findIndex((l) => /^[ \t]*rpccookiefile[ \t]*=/.test(l))
  const restore = pruned
    ? ['rpcbind=127.0.0.1:58332', 'rpcallowip=127.0.0.1/32']
    : ['rpcbind=0.0.0.0:8332', 'rpcallowip=0.0.0.0/0']
  if (at === -1) lines.unshift(...restore)
  else lines.splice(at, 0, ...restore)
  return lines.join('\n')
}
