import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkRepoUrl, isSameRepo, repoName } from '../../src/core/repoUrl.ts';

test('accepts https and ssh', () => {
  for (const url of [
    'https://example.com/shop/orders.git',
    'https://example.com:8443/shop/orders',
    'ssh://git@example.com:22/shop/orders.git',
    'git@example.com:shop/orders.git',
    'https://shop@dev.azure.com/shop/Web%20Store/_git/orders',
    'git@ssh.dev.azure.com:v3/shop/store/orders',
  ]) {
    assert.equal(checkRepoUrl(url), undefined, url);
  }
});

test('refuses credentials', () => {
  for (const url of [
    'https://user:secret@example.com/a/b',
    'https://some-token@example.com/a/b',
    'ssh://git:secret@example.com/a/b',
  ]) {
    assert.equal(checkRepoUrl(url), 'credentials', url);
  }
});

test('refuses everything else', () => {
  for (const url of [
    '',
    'http://example.com/a/b',
    'file:///tmp/repo',
    'ext::sh -c touch% /tmp/x',
    '--upload-pack=x',
    '-oProxyCommand=x:y',
    'ssh://-oProxyCommand=x/y',
    'C:/repos/orders',
    'C:\\repos\\orders',
    '/repos/orders',
    'https://example.com',
  ]) {
    assert.equal(checkRepoUrl(url), 'unsupported', url);
  }
});

test('recognises one repository behind different URLs', () => {
  const same: [string, string][] = [
    ['https://example.com/Shop/orders.git', 'git@example.com:shop/orders'],
    ['ssh://git@example.com:22/shop/orders/', 'https://EXAMPLE.com/shop/orders.git'],
    ['https://shop@dev.azure.com/shop/store/_git/orders', 'git@ssh.dev.azure.com:v3/shop/store/orders'],
    ['https://shop.visualstudio.com/DefaultCollection/store/_git/orders', 'https://dev.azure.com/shop/store/_git/orders'],
    ['https://dev.azure.com/shop/_git/store', 'git@ssh.dev.azure.com:v3/shop/store/store'],
    ['https://dev.azure.com/shop/Web%20Store/_git/orders', 'https://dev.azure.com/shop/web store/_git/orders'],
  ];
  for (const [a, b] of same) assert.ok(isSameRepo(a, b), `${a} = ${b}`);
  assert.ok(!isSameRepo('https://example.com/shop/orders', 'https://example.com/shop/orders-web'));
  assert.ok(!isSameRepo('https://example.com/shop/orders', 'https://example.org/shop/orders'));
  assert.ok(!isSameRepo('not a url', 'not a url'));
});

test('names the repository', () => {
  assert.equal(repoName('https://example.com/shop/Orders.git'), 'orders');
  assert.equal(repoName('git@example.com:shop/orders'), 'orders');
});
