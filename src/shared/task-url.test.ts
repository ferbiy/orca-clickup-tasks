import { assert, describe, test } from 'orca/testing'
import { findTaskUrls, parseTaskUrl, taskUrl } from './task-url'

describe('parseTaskUrl', () => {
  const cases: [string, { taskId: string; teamId: string | null } | null][] = [
    ['https://app.clickup.com/t/86c1x2a', { taskId: '86c1x2a', teamId: null }],
    ['https://app.clickup.com/9012/t/86c1x2a', { taskId: '86c1x2a', teamId: '9012' }],
    ['https://app.clickup.com/t/9012/DEV-42', { taskId: 'DEV-42', teamId: '9012' }],
    ['https://app.clickup.com/9012/t/DEV-42', { taskId: 'DEV-42', teamId: '9012' }],
    ['https://app.clickup.com/t/DEV-42', { taskId: 'DEV-42', teamId: null }],
    ['https://app.clickup.com/t/86c1x2a?comment=90/t/x#top', { taskId: '86c1x2a', teamId: null }],
    ['https://app.clickup.com/t/9012/DEV-42/?a=1#b', { taskId: 'DEV-42', teamId: '9012' }],
    ['https://app.clickup.com/t/86c1x2a/comments', { taskId: '86c1x2a', teamId: null }],
    ['', null],
    ['garbage', null],
    ['86c1x2a', null],
    ['https://app.clickup.com/t/', null],
    ['https://app.clickup.com/t/%20', null],
    ['https://app.clickup.com/t/abc%2Fdef', null],
    ['https://app.clickup.com/t/--', null],
    ['https://app.clickup.com/9012/v/l/1', null],
    ['http://app.clickup.com/t/abc', null],
    ['https://app.clickup.com.evil.test/t/abc', null],
    ['https://evil.test/https://app.clickup.com/t/abc', null]
  ]
  for (const [url, expected] of cases) {
    test(url || '(empty)', () => assert.deepEqual(parseTaskUrl(url), expected))
  }
})

test('findTaskUrls finds links inside text; taskUrl keeps the team only for a custom id', () => {
  assert.deepEqual(findTaskUrls('see (https://app.clickup.com/t/abc), app.clickup.com/t/9012/DEV-42.'), [
    { taskId: 'abc', teamId: null },
    { taskId: 'DEV-42', teamId: '9012' }
  ])
  assert.equal(taskUrl({ taskId: 'DEV-42', teamId: '9012' }), 'https://app.clickup.com/t/9012/DEV-42')
  assert.equal(taskUrl({ taskId: 'abc', teamId: '9012' }), 'https://app.clickup.com/t/abc')
})
