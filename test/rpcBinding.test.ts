import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rpcBindingBeforeRest } from '../startos/versions/rpcBinding'

const conf = [
  'rpcbind=0.0.0.0:58332',
  'rpcallowip=0.0.0.0/0',
  'rest=1',
  'rpccookiefile=.cookie',
  'listen=1',
].join('\n')

test('going down restores the unpruned RPC binding and drops REST', () => {
  assert.equal(
    rpcBindingBeforeRest(conf, false),
    [
      'rpcbind=0.0.0.0:8332',
      'rpcallowip=0.0.0.0/0',
      'rpccookiefile=.cookie',
      'listen=1',
    ].join('\n'),
  )
})

test('going down puts a pruned node back behind the proxy', () => {
  assert.equal(
    rpcBindingBeforeRest(conf, true),
    [
      'rpcbind=127.0.0.1:58332',
      'rpcallowip=127.0.0.1/32',
      'rpccookiefile=.cookie',
      'listen=1',
    ].join('\n'),
  )
})
